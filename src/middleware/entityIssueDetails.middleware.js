import { MiddlewareError } from '../utils/errors.js'
import { issueErrorMessageHtml } from '../utils/utils.js'
import {
  fetchDatasetInfo,
  fetchOrgInfo,
  logPageError,
  validateQueryParams,
  createPaginationTemplateParams,
  show404IfPageNumberNotInRange,
  fetchResources,
  fetchSources,
  processRelevantIssuesMiddlewares,
  processEntitiesMiddlewares,
  processSpecificationMiddlewares,
  getSetBaseSubPath,
  getSetDataRange,
  getErrorSummaryItems,
  prepareIssueDetailsTemplateParams,
  filterOutEntitiesWithoutIssues,
  getIssueSpecification
} from './common.middleware.js'
import { onlyIf, renderTemplate } from './middleware.builders.js'
import { fetchTaskResourcePage, isDatasetPage, scopeTaskResource, issueMatchesEntry } from './taskResource.middleware.js'
import * as v from 'valibot'
import { escapeHtml } from '../utils/html.js'

export const IssueDetailsQueryParams = v.object({
  lpa: v.string(),
  dataset: v.string(),
  issue_type: v.string(),
  issue_field: v.string(),
  pageNumber: v.optional(
    v.pipe(
      v.string(),
      v.regex(/^\d+$/),
      v.transform(s => Number(s)),
      v.number(),
      v.integer(),
      v.minValue(1)
    ),
    '1'
  ),
  resourceId: v.optional(v.string())
})

const validateIssueDetailsQueryParams = validateQueryParams({
  schema: IssueDetailsQueryParams
})

/**
 * @typedef {Object} SummaryItem
 * @property {Object} key
 * @property {string} key.text
 * @property {Object} value
 * @property {string} value.html
 * @property {string|undefined} value.originalValue
 * @property {string} classes
 */

/**
 * Returns a data in a format used by the `govukSummaryList` component.
 *
 * @param {*} text field name (key)
 * @param {*} value field value as text; it is escaped for the `html` slot and kept unescaped in `originalValue`
 * @param {*} classes
 * @returns {SummaryItem}
 */
export const getIssueField = (text, value, classes) => {
  classes = classes || ''
  return {
    key: {
      text
    },
    value: {
      html: value ? escapeHtml(value) : '',
      originalValue: value != null ? value.toString() : undefined
    },
    classes
  }
}

export const setRecordCount = (req, res, next) => {
  req.recordCount = req?.issueEntities?.length || 0
  next()
}

/**
 *  Updates `req` with `entry` object.
 *
 * - takes an issueEntity (based on current `pageNumber`)
 * - selects `issues` for that entity
 * - creates a map of field names to objects (in shape required by govuk component)
 * - decorates (with some HTML markup) data in those objects if the field has issues
 * - potentially extracts geometry from the entity
 *
 * @param {Object} req request object
 * @param {Object} res response object
 * @param {Function} next next function
 */
export function prepareEntity (req, res, next) {
  const { issueEntities, issues, specification } = req
  const { pageNumber, issue_type: issueType } = req.parsedParams

  if (!issueEntities || issueEntities.length === 0) {
    return next(new MiddlewareError('No issues for entity', 404))
  }

  // endpoint task pages only load the current record
  const entityData = issueEntities[req.taskSource ? 0 : pageNumber - 1]
  const entityIssues = issues.filter(issue => issueMatchesEntry(issue, entityData))

  /** @type {Map<string, SummaryItem>} */
  const specFields = new Map()
  for (const { field, datasetField } of specification.fields) {
    const value = entityData[field] || entityData[datasetField]
    specFields.set(field, getIssueField(field, value))
  }

  entityIssues.forEach(issue => {
    const field = specFields.get(issue.field)
    if (field) {
      const message = issue.message || issue.issue_type
      const valueHtml = issue.value === undefined ? field.value.html : escapeHtml(issue.value)
      field.value.html = issueErrorMessageHtml(message) + valueHtml
      field.classes += 'dl-summary-card-list__row--error govuk-form-group--error'
    } else {
      const errorMessage = issue.message || issueType
      // TODO: pull the html out of here and into the template
      const classes = 'dl-summary-card-list__row--error govuk-form-group--error'
      const newField = getIssueField(issue.field, issue.value, classes)
      newField.value.html = issueErrorMessageHtml(errorMessage, issue.value)
      specFields.set(issue.field, newField)
    }
  })

  const reference = specFields.get('reference')
  const geometries = []
  const pushGeometry = (key) => {
    const val = specFields.get(key)
    if (val) {
      geometries.push({
        type: key,
        geo: val.value.originalValue,
        reference: reference?.value?.originalValue
      })
    }
  }
  pushGeometry('geometry')
  pushGeometry('point')

  req.entry = {
    title: entityData.name || `entity: ${entityData.entity}`,
    fields: [...specFields.values()],
    geometries
  }

  next()
}

/**
 *
 * @param {Object} req request
 * @param {number} req.recordCount
 * @param {Object} res response
 * @param {Function} next next function
 * @returns {undefined}
 */
export const show404ifNoIssues = (req, res, next) => {
  const { recordCount } = req
  if (recordCount === 0) {
    // possibly accessing an outdated URL
    return next(new MiddlewareError('no issues found', 404))
  }

  next()
}

/**
 * Middleware. Renders the issue details page with the list of issues, entry data,
 * and organisation and dataset details.
 */
export const getIssueDetails = renderTemplate({
  templateParams: (req) => req.templateParams,
  template: 'organisations/issueDetails.html',
  handlerName: 'getIssueDetails'
})

export default [
  validateIssueDetailsQueryParams,
  fetchOrgInfo,
  fetchDatasetInfo,
  fetchResources,
  onlyIf(req => !!req.params.endpoint, fetchSources),
  scopeTaskResource,
  fetchTaskResourcePage(1),
  ...processEntitiesMiddlewares.map(middleware => onlyIf(isDatasetPage, middleware)),
  ...processRelevantIssuesMiddlewares,
  ...processSpecificationMiddlewares,
  getIssueSpecification,
  onlyIf(isDatasetPage, filterOutEntitiesWithoutIssues),
  onlyIf(isDatasetPage, setRecordCount),
  show404ifNoIssues,
  getSetDataRange(1),
  show404IfPageNumberNotInRange,
  getSetBaseSubPath(['entity']),
  createPaginationTemplateParams,
  getErrorSummaryItems,
  prepareEntity,
  prepareIssueDetailsTemplateParams,
  getIssueDetails,
  logPageError
]
