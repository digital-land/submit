import express from 'express'
import { getRequestData } from '../services/asyncRequestApi.js'
import { shouldShowColumnMapping } from '../services/columnMappingDecider.js'
import { getBoundaryForLpa } from '../services/boundaryService.js'
import { readFileSync } from 'node:fs'
import {
  fetchOsMapResource,
  isAllowedOsMapPath,
  isOsMapConfigured,
  isSameOriginRequest,
  rewriteOsUrls
} from '../services/osMapService.js'
import logger from '../utils/logger.js'
import { types } from '../utils/logging.js'

const OS_MAP_STYLE = JSON.parse(readFileSync(new URL('../assets/static/map-layers/OS_VTS_3857_Light.json', import.meta.url), 'utf8'))
// Root-relative, so it matches whatever origin the page was loaded from.
const OS_MAP_PROXY_PATH = '/api/os/maps/'
// private: shared caches would skip the same-origin check.
const OS_MAP_CACHE_CONTROL = 'private, max-age=86400'

const router = express.Router()

/**
 * Retrieves the status of a request by result ID.
 *
 * @route GET /status/:result_id
 * @param {express.Request} req - The Express request object, with the `result_id` parameter specifying the ID of the request to retrieve.
 * @param {express.Response} res - The Express response object.
 * @returns {Promise<object>} Returns a JSON object with the request data if successful.
 * If an error occurs, returns a JSON object with an error message and sets the HTTP status code to 500.
 */
export async function getStatus (req, res) {
  res.set('Cache-Control', 'no-store')
  try {
    const resultData = await getRequestData(req.params.result_id)
    // serialize the result data (plain properties)
    const payload = { ...resultData }
    // compute whether we should show column mapping when the request finished
    if (typeof resultData.isComplete === 'function' && resultData.isComplete() && !resultData.isFailed?.()) {
      try {
        const uniqueDatasetFields = getUniqueDatasetFieldsFromQuery(req.query)
        const show = await shouldShowColumnMapping(resultData, uniqueDatasetFields)
        payload.showColumnMapping = show
        if (show) payload.columnMappingUrl = `/check/column-mapping/${resultData.id}`
      } catch (e) {
        // swallow and continue without the flag
      }
    }
    return res.json(payload)
  } catch (error) {
    return res.status(500).json({ error })
  }
}

router.get('/status/:result_id', getStatus)

export function getUniqueDatasetFieldsFromQuery (query = {}) {
  if (!query.field) return []

  return Array.isArray(query.field)
    ? query.field
    : [query.field]
}

/**
 * Retrieves the boundary data for a local planning authority (LPA) by boundary ID.
 *
 * @route GET /lpa-boundary/:boundaryId
 * @param {express.Request} req - The Express request object, with the `boundaryId` parameter specifying the boundary ID in the format `datasetId:lpaId`.
 * @param {express.Response} res - The Express response object.
 * @returns {Promise<object>} A JSON response with the boundary data and a 200 status code if successful.
 * If an error occurs, it returns a JSON response with an error message and a 500 status code.
 */
router.get('/lpa-boundary/:boundaryId', async (req, res) => {
  const response = await getBoundaryForLpa(req.params.boundaryId)

  return res
    .status(response?.error ? 500 : 200)
    .json(response)
})

/**
 * The OS map style, pointing at the proxy. 204 when OS isn't configured, so the
 * map falls back without logging an error.
 *
 * @route GET /os/style.json
 */
export function getOsMapStyle (req, res) {
  res.set('Cache-Control', 'no-store')
  if (!isOsMapConfigured()) return res.status(204).end()
  if (!isSameOriginRequest(req)) return res.status(403).json({ error: 'Forbidden' })
  return res.json(rewriteOsUrls(OS_MAP_STYLE, OS_MAP_PROXY_PATH))
}

const upstreamFailed = (res, error) => {
  logger.warn({ message: `OS maps proxy request failed: ${error.message}`, type: types.External })
  return res.status(error.name === 'TimeoutError' ? 504 : 502).json({ error: 'Upstream request failed' })
}

/**
 * Proxies OS vector tile requests, adding the server's API key.
 *
 * @route GET /os/maps/*
 */
export async function getOsMapResource (req, res) {
  const path = req.params[0]
  res.set('Cache-Control', 'no-store')
  if (!isOsMapConfigured()) return res.status(404).json({ error: 'Not Found' })
  if (!isSameOriginRequest(req)) return res.status(403).json({ error: 'Forbidden' })
  if (!isAllowedOsMapPath(path)) return res.status(404).json({ error: 'Not Found' })

  let upstream
  try {
    upstream = await fetchOsMapResource(path)
  } catch (error) {
    return upstreamFailed(res, error)
  }

  // OS error bodies can echo the request URL, key included.
  if (!upstream.ok) {
    upstream.body?.cancel().catch(() => {})
    logger.warn({ message: `OS maps proxy got status ${upstream.status} for ${path}`, type: types.External })
    return res.status(upstream.status).json({ error: 'Upstream request failed' })
  }

  const contentType = upstream.headers.get('content-type') || 'application/octet-stream'

  if (contentType.includes('json')) {
    let body
    try {
      body = await upstream.json()
    } catch (error) {
      logger.warn({ message: `OS maps proxy returned invalid JSON: ${error.message}`, type: types.External })
      return res.status(502).json({ error: 'Upstream returned invalid response' })
    }
    return res.json(rewriteOsUrls(body, OS_MAP_PROXY_PATH))
  }

  // The request timeout also covers reading the body.
  let body
  try {
    body = Buffer.from(await upstream.arrayBuffer())
  } catch (error) {
    return upstreamFailed(res, error)
  }
  res.set('Cache-Control', OS_MAP_CACHE_CONTROL)
  return res.status(upstream.status).type(contentType).send(body)
}

router.get('/os/style.json', getOsMapStyle)
router.get('/os/maps/*', getOsMapResource)

export default router
