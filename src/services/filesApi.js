import axios from 'axios'
import csv from 'csv-parser'
import { pipeline } from 'node:stream/promises'
import * as Sentry from '@sentry/node'
import config from '../../config/index.js'
import { getCachedJson, setCachedJson } from '../utils/redisLoader.js'
import logger from '../utils/logger.js'
import { types } from '../utils/logging.js'

const DOWNLOAD_TIMEOUT = 10000 // milliseconds, for the whole file
// milliseconds, for one entity's provenance. Files can be about 1 MB (geometry for an area with many resources), and a
// page loads up to 50 at once: Dover's article-4-direction-area page is 51 MB and took about 11s from a laptop.
const ENTITY_TIMEOUT = 20000
const CACHE_TTL = 60 * 60 // 1 hour
const LARGE_FILE = 5 * 1024 * 1024 // bytes; CSVs over this are logged, as they are slow to download

const PATH_SEGMENT = /^[A-Za-z0-9-]+$/

const toNumber = value => /^\d+$/.test(value ?? '') ? Number(value) : null

/**
 * Service for the files the data pipeline publishes: CSVs for each resource, and JSON provenance for each entity.
 *
 * The CSVs can be large, so they are streamed and only the rows a page needs are kept.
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

    await setCachedJson(cacheKey, issues, 'fetchResourceIssues', CACHE_TTL)
    return issues
  },

  /**
   * Fetches the rows one entity is on in a resource, with the values that resource gave it, from the entity's
   * provenance file. The file is small however large the resource is.
   *
   * @param {Object} params
   * @param {string} params.entity
   * @param {string} params.dataset
   * @param {string} params.resource
   * @returns {Promise<Array<{ entry_number: number, fields: Object<string, string> }>>} in entry order; empty if
   * the entity has no provenance file
   */
  fetchEntityRows: async ({ entity, dataset, resource }) => {
    const path = ['entity-provenance', String(entity)]
    checkPath(path)
    const cacheKey = `entity-rows:${JSON.stringify([entity, resource])}`
    const cached = await getCachedJson(cacheKey, 'fetchEntityRows')
    if (cached) return cached

    const url = `${config.filesUrl}/${path.join('/')}.json`
    const signal = AbortSignal.timeout(ENTITY_TIMEOUT)
    let provenance
    try {
      provenance = (await axios.get(url, { responseType: 'json', signal })).data
    } catch (error) {
      if (![403, 404].includes(error.response?.status)) {
        const message = signal.aborted ? `timed out after ${ENTITY_TIMEOUT}ms` : error.message
        throw failure({ kind: path[0], url, message, error })
      }
      logger.info({ message: 'filesApi: no file', type: types.DataFetch, url })
    }
    if (!provenance) return []
    if (provenance.dataset !== dataset) {
      throw new Error(`Entity ${entity} is in ${provenance.dataset}, not ${dataset}`)
    }

    const facts = new Map((provenance.facts ?? []).map(fact => [fact.fact, fact]))
    const rows = new Map()
    for (const statement of provenance.statements ?? []) {
      const fact = facts.get(statement.fact)
      const entryNumber = toNumber(String(statement['entry-number'] ?? ''))
      if (statement.resource !== resource || !fact || entryNumber === null) continue
      if (!rows.has(entryNumber)) rows.set(entryNumber, { entry_number: entryNumber, fields: {} })
      const { fields } = rows.get(entryNumber)
      fields[fact.field] = fact.value ?? ''
      // Provenance files leave out the entry-date fact, but each statement has the row's entry date.
      if (statement['entry-date'] && fields['entry-date'] === undefined) fields['entry-date'] = statement['entry-date']
    }

    const result = [...rows.values()].sort((a, b) => a.entry_number - b.entry_number)
    await setCachedJson(cacheKey, result, 'fetchEntityRows', CACHE_TTL)
    return result
  },

  /**
   * Fetches the facts in a resource, from its transformed CSV.
   *
   * WARNING: this downloads the resource's whole transformed file on every call, whatever `rows` is. Those files can
   * be tens of megabytes (one is 46 MB), which can take longer than `DOWNLOAD_TIMEOUT`, and a warning is logged for
   * any file over `LARGE_FILE`. Don't call it on a page request: to show some rows, use `fetchEntityRows`.
   *
   * @param {Object} params
   * @param {string} params.collection
   * @param {string} params.dataset
   * @param {string} params.resource
   * @param {Array<{ entity: string, entry_number: (number|null) }>} [params.rows] - rows to keep; all rows if left
   * out. A null `entry_number` keeps every row for the entity
   * @returns {Promise<{ facts: Object[], entryCount: number }>} the facts, and how many rows the whole resource has
   */
  fetchResourceFacts: async ({ collection, dataset, resource, rows }) => {
    const rowKey = (entity, entryNumber) => `${entity}:${entryNumber ?? ''}`
    const wanted = rows && new Set(rows.map(row => rowKey(row.entity, row.entry_number)))
    const entries = new Set()
    const facts = []

    await streamCsv([`${collection}-collection`, 'transformed', dataset, resource], row => {
      const entryNumber = toNumber(row['entry-number'])
      const key = rowKey(row.entity, entryNumber)
      entries.add(key)
      if (!wanted || wanted.has(key) || wanted.has(rowKey(row.entity, null))) {
        facts.push({ entity: row.entity, entry_number: entryNumber, field: row.field, value: row.value })
      }
    })

    return { facts, entryCount: entries.size }
  }
}

/**
 * Throws if any part of a path could reach a different path on the files server.
 * Checked here as well as on the route, so no caller can get round it.
 *
 * @param {string[]} path
 */
function checkPath (path) {
  const invalid = path.find(segment => !PATH_SEGMENT.test(segment))
  if (invalid !== undefined) throw new Error(`Invalid file path segment: ${JSON.stringify(invalid)}`)
}

/**
 * Logs a failed request and counts it in Sentry, then returns the error to throw.
 *
 * @param {Object} params
 * @param {string} params.kind - which kind of file, used to group the metric
 * @param {string} params.url
 * @param {string} params.message
 * @param {Error} params.error
 * @param {string} [params.size]
 * @returns {Error}
 */
function failure ({ kind, url, message, error, size }) {
  const status = error.response?.status
  Sentry.metrics.count('files_api_errors', 1, { attributes: { kind, status: String(status ?? 'none') } })
  logger.warn({ message: `filesApi: ${message}`, type: types.DataFetch, url, status, size })
  return new Error(`Failed to load ${url}: ${message}`, { cause: error })
}

/**
 * Downloads a CSV, passing each row to `onRow` as it arrives. Rejects if the download fails partway.
 *
 * @param {string[]} path - path segments, without the file extension
 * @param {function(Object): void} onRow
 */
async function streamCsv (path, onRow) {
  checkPath(path)

  const url = `${config.filesUrl}/${path.join('/')}.csv`
  const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT)
  let size

  try {
    const response = await axios.get(url, { responseType: 'stream', signal })
    size = response.headers?.['content-length']
    if (Number(size) > LARGE_FILE) {
      logger.warn({ message: `filesApi: downloading a large file (${size} bytes)`, type: types.DataFetch, url, size })
    }
    await pipeline(response.data, csv(), async rows => {
      for await (const row of rows) onRow(row)
    }, { signal })
  } catch (error) {
    // an error response is also a stream, so close it to release the connection
    error.response?.data?.destroy?.()
    const message = signal.aborted ? `timed out after ${DOWNLOAD_TIMEOUT}ms` : error.message
    throw failure({ kind: path[1], url, message, error, size })
  }
}
