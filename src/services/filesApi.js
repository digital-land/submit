import axios from 'axios'
import csv from 'csv-parser'
import { pipeline } from 'node:stream/promises'
import * as Sentry from '@sentry/node'
import config from '../../config/index.js'
import { getCachedJson, setCachedJson } from '../utils/redisLoader.js'
import logger from '../utils/logger.js'
import { types } from '../utils/logging.js'

const DOWNLOAD_TIMEOUT = 10000 // milliseconds, for the whole file
const ISSUES_CACHE_TTL = 60 * 60 // 1 hour

const PATH_SEGMENT = /^[A-Za-z0-9-]+$/

const toNumber = value => value === '' || value === undefined ? null : Number(value)

/**
 * Service for the CSV files the data pipeline publishes for each resource.
 *
 * The files can be large, so they are streamed and only the rows a page needs are kept.
 * The server responds with a 403, not a 404, when a file doesn't exist.
 */
export default {
  /**
   * Fetches the issues of one type on one field of a resource, including any that have no entity.
   *
   * @param {Object} params
   * @param {string} params.collection
   * @param {string} params.dataset
   * @param {string} params.resource
   * @param {string} params.issueType
   * @param {string} params.field
   * @returns {Promise<Object[]>} issues, with the same property names as Datasette's `issue` table
   */
  fetchResourceIssues: async ({ collection, dataset, resource, issueType, field }) => {
    const cacheKey = `resource-issues:${JSON.stringify([collection, dataset, resource, issueType, field])}`
    const cached = await getCachedJson(cacheKey, 'fetchResourceIssues')
    if (cached) return cached

    const issues = []
    await streamCsv([`${collection}-collection`, 'issue', dataset, resource], row => {
      if (row['issue-type'] !== issueType || row.field !== field) return
      issues.push({
        issue_type: row['issue-type'],
        field: row.field,
        entity: row.entity,
        message: row.message,
        value: row.value,
        entry_number: toNumber(row['entry-number']),
        line_number: toNumber(row['line-number'])
      })
    })

    await setCachedJson(cacheKey, issues, 'fetchResourceIssues', ISSUES_CACHE_TTL)
    return issues
  },

  /**
   * Fetches the facts for some of the rows in a resource.
   *
   * @param {Object} params
   * @param {string} params.collection
   * @param {string} params.dataset
   * @param {string} params.resource
   * @param {Array<{ entity: string, entry_number: (number|null) }>} params.rows - rows to keep. A null `entry_number` keeps every row for the entity
   * @returns {Promise<{ facts: Object[], entryCount: number }>} the facts, and how many rows the whole resource has
   */
  fetchResourceFacts: async ({ collection, dataset, resource, rows }) => {
    const rowKey = (entity, entryNumber) => `${entity}:${entryNumber ?? ''}`
    const wanted = new Set(rows.map(row => rowKey(row.entity, row.entry_number)))
    const entries = new Set()
    const facts = []

    await streamCsv([`${collection}-collection`, 'transformed', dataset, resource], row => {
      const entryNumber = toNumber(row['entry-number'])
      const key = rowKey(row.entity, entryNumber)
      entries.add(key)
      if (wanted.has(key) || wanted.has(rowKey(row.entity, null))) {
        facts.push({ entity: row.entity, entry_number: entryNumber, field: row.field, value: row.value })
      }
    })

    return { facts, entryCount: entries.size }
  }
}

/**
 * Downloads a CSV, passing each row to `onRow` as it arrives. Rejects if the download fails partway.
 *
 * @param {string[]} path - path segments, without the file extension
 * @param {function(Object): void} onRow
 */
async function streamCsv (path, onRow) {
  // Checked here as well as on the route, so no caller can reach a different path on the files server.
  const invalid = path.find(segment => !PATH_SEGMENT.test(segment))
  if (invalid !== undefined) throw new Error(`Invalid file path segment: ${JSON.stringify(invalid)}`)

  const url = `${config.filesUrl}/${path.join('/')}.csv`
  const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT)
  let size

  try {
    const response = await axios.get(url, { responseType: 'stream', signal })
    size = response.headers?.['content-length']
    await pipeline(response.data, csv(), async rows => {
      for await (const row of rows) onRow(row)
    }, { signal })
  } catch (error) {
    // an error response is also a stream, so close it to release the connection
    error.response?.data?.destroy?.()
    const status = error.response?.status
    const message = signal.aborted ? `timed out after ${DOWNLOAD_TIMEOUT}ms` : error.message
    Sentry.metrics.count('files_api_errors', 1, { attributes: { url } })
    logger.warn({ message: `filesApi: ${message}`, type: types.DataFetch, url, status, size })
    throw new Error(`Failed to load ${url}: ${message}`, { cause: error })
  }
}
