/**
 * @module middleware-issue-table
 *
 * @description
 * This middleware should get all entities for the organisation, with all of the most recent issues
 * then filter out any of the issues that have been fixed
 * the construct the table params
 * then construct the template params
 * then render the template
 */

import config from '../../config/index.js'
import { createPaginationTemplateParams, fetchDatasetInfo, fetchOrgInfo, fetchResources, fetchSources, filterOutEntitiesWithoutIssues, getErrorSummaryItems, getIssueSpecification, getSetBaseSubPath, getSetDataRange, logPageError, processEntitiesMiddlewares, processRelevantIssuesMiddlewares, processSpecificationMiddlewares, show404IfPageNumberNotInRange, validateQueryParams } from './common.middleware.js'
import { onlyIf, renderTemplate } from './middleware.builders.js'
import * as v from 'valibot'
import { entryIssueGroups } from '../utils/utils.js'
import { splitByLeading } from '../utils/table.js'
import { fetchTaskResourcePage, isDatasetPage, scopeTaskResource, issueMatchesEntry } from './taskResource.middleware.js'
import { taskPath } from '../utils/datasetTasks.js'
import nunjucks from 'nunjucks'

export const IssueTableQueryParams = v.object({
  lpa: v.string(),
  dataset: v.string(),
  issue_type: v.string(),
  issue_field: v.string(),
  pageNumber: v.optional(v.pipe(v.string(), v.transform(s => parseInt(s, 10)), v.number(), v.integer(), v.minValue(1)), '1'),
  resourceId: v.optional(v.string())
})

const validateIssueTableQueryParams = validateQueryParams({
  schema: IssueTableQueryParams
})

export const setRecordCount = (req, res, next) => {
  req.recordCount = req?.issueEntities?.length ?? req?.issues?.length ?? 0
  next()
}

const rowErrorReducer = (hasError, column) => {
  return column.error !== undefined || hasError
}

const rowHasError = (row) => {
  return Object.values(row.columns).reduce(rowErrorReducer, false)
}

/**
 *
 * @param {Object} req request object
 * @param {Object[]} [req.issues] issues
 * @param {function(any): boolean} [req.rowFilter] predicate taking a single row
 * @param {Object[]} req.issueEntities entities
 * @param {string[]} req.uniqueDatasetFields
 * @param {Object} [req.taskSource] set on endpoint task pages, where `issueEntities` is already a single page
 * @param {Object} req.dataRange conforming to `src/routes/schemasjs:dataRangeParams`.
 * @param {string} req.baseSubpath URL path prefix
 * @param {Object} req.tableParams OUT value
 * @param {*} res response object
 * @param {*} next
 */
export const prepareTableParams = (req, res, next) => {
  const { issueEntities, issues = [], uniqueDatasetFields, dataRange, baseSubpath, rowFilter = rowHasError } = req
  const { leading, trailing } = splitByLeading({ fields: uniqueDatasetFields })
  const orderedFields = leading.concat(trailing)

  // An issue can be on a field that isn't displayed in the table, e.g. 'organisation', which is filtered out of
  // the specification as a system field. Without a column for it no cell gets flagged and the row is filtered out
  // below, leaving an empty table. Add such fields as extra columns so the row is shown with the invalid value.
  for (const issue of issues) {
    const isDisplayed = orderedFields.includes(issue.field) || orderedFields.includes(issue.replacement_field)
    if (issue.field && !isDisplayed) orderedFields.push(issue.field)
  }

  const firstRow = req.taskSource ? dataRange.minRow : 0
  const allRows = issueEntities.map((entity, index) => ({
    columns: Object.fromEntries(orderedFields.map((field) => {
      const issue = issues.find(issue => issueMatchesEntry(issue, entity) && (issue.field === field || issue.replacement_field === field))
      const errorMessage = issue?.issue_type
      const value = issue?.value === undefined ? entity[field] : issue.value
      const isGeometry = field === 'point' || field === 'geometry'
      if (field === 'reference') {
        return [field, {
          html: `<a href="${nunjucks.lib.escape(`${baseSubpath}/entity/${firstRow + index + 1}`)}">${nunjucks.lib.escape(String(value ?? ''))}</a>`,
          // plain-text reference for the map data (the link above is for the table only)
          referenceText: value == null ? undefined : String(value),
          error: errorMessage
            ? {
                message: errorMessage
              }
            : undefined
        }]
      } else {
        return [field, {
          value: isGeometry ? entity[field] : value,
          // Keep processed geometry for the map while displaying the reported issue value.
          ...(isGeometry && issue?.value !== undefined ? { html: `<span>${nunjucks.lib.escape(String(value ?? ''))}</span>` } : {}),
          error: errorMessage
            ? {
                message: errorMessage
              }
            : undefined
        }]
      }
    }))
  }))

  const rowsWithErrors = allRows.filter(rowFilter)
  const rowsPaginated = req.taskSource ? rowsWithErrors : rowsWithErrors.slice(dataRange.minRow, dataRange.maxRow)

  req.tableParams = {
    columns: orderedFields,
    fields: orderedFields,
    rows: rowsPaginated
  }

  next()
}

/**
 *
 * @param {Object[]} rows issue rows
 * @param {Object} rows.columns
 * @returns {Object[]}
 */
function geometryProps (rows) {
  const geometries = []
  for (const { columns } of rows) {
    if ('point' in columns && columns.point.value) {
      geometries.push({ geo: columns.point.value, reference: columns.reference?.referenceText, type: 'point' })
    }
    if ('geometry' in columns && columns.geometry.value) {
      geometries.push({ geo: columns.geometry.value, reference: columns.reference?.referenceText, type: 'geometry' })
    }
  }
  return geometries
}

export const prepareTemplateParams = (req, res, next) => {
  const { tableParams, orgInfo, dataset, errorSummary, pagination, dataRange, issueSpecification } = req
  const { issue_type: issueType } = req.params

  const geometries = geometryProps(tableParams.rows)

  req.templateParams = {
    tableParams,
    organisation: orgInfo,
    dataset,
    errorSummary,
    issueType,
    pagination,
    dataRange,
    issueSpecification,
    geometries
  }
  if (req.taskSource) {
    req.templateParams.endpointUrl = req.taskSource.endpoint_url
    req.templateParams.taskEntryDate = req.taskEntryDate
  }
  next()
}

export const notIssueHasEntity = (req, res, next) => req.issues.length <= 0

export const issueTypeAndFieldShouldRedirect = (req, res, next) =>
  entryIssueGroups.findIndex(({ type, field }) => (type === req.params.issue_type && field === req.params.issue_field)) >= 0

export const redirectToEntityView = (req, res, next) => {
  return res.redirect(`${taskPath(req.params)}/entry`)
  // don't call next here to avoid rest of middleware chain running
}

export const getIssueTable = renderTemplate({
  templateParams: (req) => req.templateParams,
  template: 'organisations/issueTable.html',
  handlerName: 'getIssueTable'
})

/*
 * This chain serves two kinds of route:
 * - endpoint task pages (`.../endpoint/:endpoint/resource/:resourceId/:issue_type/:issue_field`), which the task list
 *   links to. `req.taskSource` is set and `fetchTaskResourcePage` loads everything they need.
 * - dataset-wide pages (`.../:issue_type/:issue_field`), the older routes. Every step wrapped in `isDatasetPage`, and
 *   the Datasette issue query in `processRelevantIssuesMiddlewares`, is only for these.
 *
 * The dataset-wide pages shouldn't really be needed any more. They are only linked to when the task list can't match a
 * task to one active endpoint (see `sourceForTask`), and from old bookmarks. Once that case is handled, the
 * `isDatasetPage` steps can go.
 */
export default [
  onlyIf(issueTypeAndFieldShouldRedirect, redirectToEntityView),
  validateIssueTableQueryParams,
  fetchOrgInfo,
  fetchDatasetInfo,
  fetchResources,
  onlyIf(req => !!req.params.endpoint, fetchSources),
  scopeTaskResource,
  fetchTaskResourcePage(config.tablePageLength),
  ...processEntitiesMiddlewares.map(middleware => onlyIf(isDatasetPage, middleware)),
  ...processRelevantIssuesMiddlewares,
  ...processSpecificationMiddlewares,
  onlyIf(notIssueHasEntity, redirectToEntityView),
  onlyIf(isDatasetPage, filterOutEntitiesWithoutIssues),
  onlyIf(isDatasetPage, setRecordCount),
  getSetDataRange(config.tablePageLength),
  show404IfPageNumberNotInRange,
  getSetBaseSubPath(),
  getErrorSummaryItems,
  getIssueSpecification,
  createPaginationTemplateParams,
  prepareTableParams,
  prepareTemplateParams,
  getIssueTable,
  logPageError
]
