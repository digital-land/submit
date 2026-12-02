import { getkeys, getContext } from './debuggingFilters.js'
import xGovFilters from '@x-govuk/govuk-prototype-filters'
import validationMessageLookup from './validationMessageLookup.js'
import toErrorList from './toErrorList.js'
import prettifyColumnName from './prettifyColumnName.js'
import getFullServiceName from './getFullServiceName.js'
import { checkToolDeepLink } from './checkToolDeepLink.js'
import pluralize from 'pluralize'
import { datasetSlugToReadableName } from '../utils/datasetSlugToReadableName.js'
import { orgIdToName } from '../utils/orgIdToName.js'
import { getDatasetGuidanceUrl } from './getDatasetConfig.js'
import { schemaIssues } from './schemaIssues.js'
import { endpointSubmissionFormToolDeepLink } from './endpointSubmissionFormDeepLink.js'
import { isFeatureEnabled } from '../utils/features.js'
import { getNavigationLinks } from './getNavigationLinks.js'
import { aOrAn } from './aOrAn.js'
import { jsonScript } from './jsonScript.js'
import { httpUrlOrNull } from '../utils/html.js'
/** maps dataset status (as returned by `fetchLpaOverview` middleware to a
 * CSS class used by the govuk-tag component
 */
const statusToTagClassMapping = {
  Error: 'govuk-tag--red',
  'Not submitted': 'govuk-tag--grey',
  'Needs improving': 'govuk-tag--yellow',
  Warning: 'govuk-tag--blue',
  Issue: 'govuk-tag--blue', // deprecated
  Live: 'govuk-tag--green'
}

export function statusToTagClass (status) {
  console.assert(status in statusToTagClassMapping, `statusToTagClass: unknown status ${status}`)
  return statusToTagClassMapping[status]
}

const { govukMarkdown, govukDateTime } = xGovFilters

const addFilters = (nunjucksEnv) => {
  // Wrapper function for datasetSlugToReadableName filter to allow working with async loading of the mapping data
  nunjucksEnv.addFilter('datasetSlugToReadableName', (...args) => datasetSlugToReadableName(...args))
  nunjucksEnv.addFilter('orgIdToName', (...args) => orgIdToName(...args))

  nunjucksEnv.addFilter('govukMarkdown', govukMarkdown)
  nunjucksEnv.addFilter('govukDateTime', govukDateTime)
  nunjucksEnv.addFilter('getkeys', getkeys)
  nunjucksEnv.addFilter('getContext', getContext)
  nunjucksEnv.addFilter('validationMessageLookup', validationMessageLookup)
  nunjucksEnv.addFilter('toErrorList', toErrorList)
  nunjucksEnv.addFilter('prettifyColumnName', prettifyColumnName)
  nunjucksEnv.addFilter('getFullServiceName', getFullServiceName)
  nunjucksEnv.addFilter('statusToTagClass', statusToTagClass)
  nunjucksEnv.addFilter('pluralise', pluralize)
  nunjucksEnv.addFilter('aOrAn', aOrAn)
  nunjucksEnv.addFilter('checkToolDeepLink', checkToolDeepLink)
  nunjucksEnv.addFilter('endpointSubmissionFormToolDeepLink', endpointSubmissionFormToolDeepLink)
  nunjucksEnv.addFilter('getDatasetGuidanceUrl', getDatasetGuidanceUrl)
  nunjucksEnv.addFilter('schemaIssues', schemaIssues)
  nunjucksEnv.addFilter('isFeatureEnabled', isFeatureEnabled)
  nunjucksEnv.addFilter('getNavigationLinks', getNavigationLinks)
  nunjucksEnv.addFilter('jsonScript', jsonScript)
  // Returns the value only if it is an absolute http(s) URL, otherwise null. Use before putting data in an href.
  nunjucksEnv.addFilter('httpUrl', httpUrlOrNull)
}

export default addFilters
