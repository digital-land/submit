/**
 * @module routeParams-middleware
 *
 * @description `router.param` callbacks for the path segments of the `/organisations` routes.
 *
 * Path segments end up in upstream queries, request paths and rendered pages, so each one
 * is checked against its valibot schema in `OrganisationRouteParams`
 * ([routes/schemas.js](../routes/schemas.js)) before any data is fetched. Anything else is
 * answered with a 404, as if the page did not exist.
 *
 * Registered in [routes/organisations.js](../routes/organisations.js), so every route under
 * `/organisations` is covered without each middleware chain having to opt in.
 */

import * as v from 'valibot'
import { MiddlewareError } from '../utils/errors.js'
import logger from '../utils/logger.js'
import { types } from '../utils/logging.js'
import { OrganisationRouteParams } from '../routes/schemas.js'
import { CONSTANTS } from './common.middleware.js'

const notFound = (req, next, name) => {
  req.handlerName = `validating '${name}' route param`
  next(new MiddlewareError('Not found', 404))
}

/**
 * Builds a `router.param` callback that 404s when the segment does not match its schema.
 *
 * @param {string} name - a key of `OrganisationRouteParams`
 * @returns {Function} `router.param` callback `(req, res, next, value)`
 */
export function validateParamFormat (name) {
  const schema = OrganisationRouteParams[name]
  if (!schema) throw new Error(`No schema for route param '${name}'`)
  return (req, res, next, value) => {
    if (v.is(schema, value)) return next()
    return notFound(req, next, name)
  }
}

/**
 * `router.param` callback for `:dataset`. 404s unless the segment matches its schema and is one
 * of the available datasets.
 *
 * The list is read on each request (it is cached in Redis by the data subject loader), so a
 * dataset that becomes available after start-up is accepted once the cache refreshes. If the
 * list cannot be loaded or comes back empty, only the schema check applies.
 */
export async function validateDatasetParam (req, res, next, value) {
  if (!v.is(OrganisationRouteParams.dataset, value)) {
    return notFound(req, next, 'dataset')
  }

  let available
  try {
    available = await CONSTANTS.availableDatasets()
  } catch (error) {
    logger.warn('validateDatasetParam: could not load available datasets, applying schema check only',
      { type: types.App, errorMessage: error instanceof Error ? error.message : String(error) })
    return next()
  }

  if (!Array.isArray(available) || available.length === 0) {
    logger.warn('validateDatasetParam: available datasets list is empty, applying schema check only', { type: types.App })
    return next()
  }

  if (!available.includes(value)) return notFound(req, next, 'dataset')
  return next()
}
