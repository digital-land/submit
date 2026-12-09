/**
 * @module services-os-map
 *
 * @description Serves Ordnance Survey vector tiles through this service, so the
 * OS API key stays on the server. Needs OS_API_KEY, for an OS Data Hub project
 * with the OS Vector Tile API. Without it the map uses its fallback style.
 */

import config from '../../config/index.js'
import logger from '../utils/logger.js'
import { types } from '../utils/logging.js'

export const OS_MAPS_BASE_URL = 'https://api.os.uk/maps/'
const UPSTREAM_TIMEOUT_MS = 10 * 1000

// The only OS Vector Tile API resources the map needs. Paths are matched in full
// and no pattern allows "." or "/" inside a segment, so dot-segments can never
// reach OS and the key can't be pointed at other OS products.
const ALLOWED_PATHS = [
  /^vector\/v1\/vts$/,
  /^vector\/v1\/vts\/tile\/\d{1,2}\/\d{1,7}\/\d{1,7}\.pbf$/,
  /^vector\/v1\/vts\/resources\/sprites\/sprite(@2x)?\.(json|png)$/,
  /^vector\/v1\/vts\/resources\/fonts\/[A-Za-z0-9 ,-]{1,200}\/\d{1,5}-\d{1,5}\.pbf$/
]

export const isOsMapConfigured = () => Boolean(process.env.OS_API_KEY)

/**
 * Logs a warning at startup when the OS API key is missing. Maps then use the
 * fallback basemap without any error in the browser, so this is the only sign.
 */
export const warnIfOsMapNotConfigured = () => {
  if (isOsMapConfigured()) return
  logger.warn({
    message: 'OS_API_KEY is not set, so maps will use the fallback basemap instead of Ordnance Survey',
    type: types.AppLifecycle
  })
}

/**
 * @param {string} path decoded path below the OS maps base URL
 * @returns {boolean}
 */
export const isAllowedOsMapPath = (path) => ALLOWED_PATHS.some(pattern => pattern.test(path))

const encodePath = (path) => path
  .split('/')
  .map(segment => encodeURIComponent(segment).replace(/%2C/gi, ',').replace(/%40/g, '@'))
  .join('/')

/**
 * Fetches an OS maps resource with the server's API key. Check the path with
 * isAllowedOsMapPath first. Query parameters are fixed here; anything the
 * browser sends is dropped. The URL contains the key, so never log it.
 *
 * @param {string} path decoded path below the OS maps base URL
 * @returns {Promise<Response>}
 */
export const fetchOsMapResource = async (path) => {
  const params = new URLSearchParams({ srs: '3857', key: process.env.OS_API_KEY })
  return fetch(`${OS_MAPS_BASE_URL}${encodePath(path)}?${params}`, {
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
  })
}

/**
 * Rewrites api.os.uk maps URLs so the requests MapLibre makes for them go through
 * the proxy. Query strings are dropped, so a key OS echoes back never reaches the
 * browser; the proxy sets the query parameters itself.
 *
 * @param {*} value
 * @param {string} proxyBaseUrl proxy URL or root-relative path ending in "/"
 * @returns {*}
 */
export const rewriteOsUrls = (value, proxyBaseUrl) => {
  if (typeof value === 'string') {
    if (!value.startsWith(OS_MAPS_BASE_URL)) return value
    return proxyBaseUrl + value.slice(OS_MAPS_BASE_URL.length).split('?')[0]
  }
  if (Array.isArray(value)) return value.map(item => rewriteOsUrls(item, proxyBaseUrl))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rewriteOsUrls(item, proxyBaseUrl)]))
  }
  return value
}

/**
 * Only our own map pages should be able to use the proxy. Browsers set
 * Sec-Fetch-Site and page JavaScript can't change it. For browsers that don't
 * send it, compare the Origin or Referer origin with the configured public
 * origin, not the request's Host, which a CDN or load balancer may have changed.
 *
 * @param {import('express').Request} req
 * @returns {boolean}
 */
export const isSameOriginRequest = (req) => {
  const secFetchSite = req.get('sec-fetch-site')
  if (secFetchSite !== undefined) return secFetchSite === 'same-origin'

  const appOrigin = new URL(process.env.INTERNAL_ACCESS_CALLBACK_URL || config.url).origin
  for (const header of ['origin', 'referer']) {
    const value = req.get(header)
    if (value) {
      try {
        return new URL(value).origin === appOrigin
      } catch {
        return false
      }
    }
  }
  return false
}
