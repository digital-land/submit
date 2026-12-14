import filesApi from '../services/filesApi.js'
import { MiddlewareError } from '../utils/errors.js'
import platformApi from '../services/platformApi.js'
import logger from '../utils/logger.js'

/** Endpoint task pages cover one resource; the other issue pages cover the organisation's whole dataset. */
export const isDatasetPage = req => !req.taskSource

// Validate endpoint/resource ownership before loading the matching task date.
export async function scopeTaskResource (req, res, next) {
  if (!req.params.endpoint) return next()
  const source = req.sources.find(source => source.endpoint === req.params.endpoint &&
    source.resource && source.resource === req.params.resourceId)
  if (!source) return next(new MiddlewareError('Endpoint resource not found', 404))
  req.taskSource = source
  req.resources = [{ ...req.resources.find(resource => resource.resource === source.resource), ...source }]
  try {
    const { formattedData } = await platformApi.fetchTasks({
      organisation: req.params.lpa,
      dataset: req.params.dataset,
      severity: ['error', 'critical'],
      task_source: 'issue',
      limit: 100
    })
    const task = formattedData.tasks.find(task =>
      task.organisation === req.params.lpa && task.dataset === req.params.dataset &&
      task.endpoint === req.params.endpoint && task.resource === req.params.resourceId &&
      task.details?.issue_type === req.params.issue_type && task.details?.field === req.params.issue_field)
    const date = task?.['entry-date']
    if (date && !Number.isNaN(Date.parse(date))) req.taskEntryDate = date.slice(0, 10)
  } catch (err) {
    logger.warn('scopeTaskResource: failed to fetch task date', { err })
  }
  next()
}

/**
 * Groups issues by the row of the resource they are on, in row order. The same entity can be on several rows.
 *
 * @param {Object[]} issues
 * @returns {Array<{ entity: string, entry_number: (number|null), issues: Object[] }>}
 */
function rowsWithIssues (issues) {
  const rows = new Map()
  const rowsByEntity = new Map()
  const addRow = ({ entity, entry_number: entryNumber }) => {
    const key = JSON.stringify([entity, entryNumber])
    if (rows.has(key)) return
    const row = { entity, entry_number: entryNumber, issues: [] }
    rows.set(key, row)
    if (!rowsByEntity.has(entity)) rowsByEntity.set(entity, [])
    rowsByEntity.get(entity).push(row)
  }

  issues.filter(issue => issue.entry_number !== null)
    .sort((a, b) => a.entry_number - b.entry_number)
    .forEach(addRow)
  // An issue with no entry number applies to every row for its entity, so only needs a row if there isn't one.
  issues.filter(issue => issue.entry_number === null && !rowsByEntity.has(issue.entity)).forEach(addRow)

  for (const issue of issues) {
    for (const row of rowsByEntity.get(issue.entity)) {
      if (issue.entry_number === null || issue.entry_number === row.entry_number) row.issues.push(issue)
    }
  }
  return [...rows.values()]
}

/**
 * Middleware. For endpoint task pages, loads the issues and facts for the current page only. A resource can have
 * too many facts to load them all, so the rows to show are worked out from the issues first.
 *
 * Sets `issues`, `entities` and `issueEntities` (current page), `recordCount` and `issueCount` (all pages),
 * and `taskEntryCount` (all rows in the resource, with or without issues).
 *
 * @param {number} pageLength
 */
export const fetchTaskResourcePage = (pageLength) => async (req, res, next) => {
  if (!req.taskSource) return next()
  const { dataset, issue_type: issueType, issue_field: field } = req.params
  const file = { collection: req.dataset.collection, dataset, resource: req.taskSource.resource }

  try {
    const issues = (await filesApi.fetchResourceIssues({ ...file, issueType, field })).filter(issue => issue.entity)
    const rows = rowsWithIssues(issues)
    const start = (req.parsedParams.pageNumber - 1) * pageLength
    const pageRows = rows.slice(start, start + pageLength)

    req.recordCount = rows.length
    req.issueCount = { count: issues.length }
    req.issues = issues
    req.entities = req.issueEntities = []
    // Nothing to show: later middleware redirects or returns a 404.
    if (pageRows.length === 0) return next()

    const { facts, entryCount } = await filesApi.fetchResourceFacts({ ...file, rows: pageRows })
    const entities = pageRows.map(({ entity, entry_number: entryNumber }) => ({ entity, 'entry-number': entryNumber ?? undefined }))
    for (const fact of facts) {
      const entry = entities.find(entry => issueMatchesEntry(fact, entry))
      if (entry) entry[fact.field] = fact.value
    }

    req.issues = pageRows.flatMap(row => row.issues)
    req.entities = req.issueEntities = entities
    req.taskEntryCount = entryCount
    next()
  } catch (error) {
    next(error)
  }
}

export function issueMatchesEntry (issue, entry) {
  return String(issue.entity) === String(entry.entity) &&
    (entry['entry-number'] === undefined || issue.entry_number == null ||
      String(issue.entry_number) === String(entry['entry-number']))
}
