/**
 * @module services-os-map
 *
 * @description Serves Ordnance Survey vector tiles through this service, so the
 * OS OAuth2 token stays on the server. Needs OS_CLIENT_KEY and OS_CLIENT_SECRET.
 * Without them the map uses its fallback style.
 */

import config from '../../config/index.js'
import logger from '../utils/logger.js'
import { types } from '../utils/logging.js'

export const OS_MAPS_BASE_URL = 'https://api.os.uk/maps/'
const OS_TOKEN_URL = 'https://api.os.uk/oauth2/token/v1'
const TOKEN_EXPIRY_BUFFER_MS = 30 * 1000
const UPSTREAM_TIMEOUT_MS = 10 * 1000
// Query parameters are fixed here; anything the browser sends is dropped.
const UPSTREAM_PARAMS = new URLSearchParams({ srs: '3857', key: 'null' }).toString()

// The only OS Vector Tile API resources the map needs. Paths are matched in full
// and no pattern allows "." or "/" inside a segment, so dot-segments can never
// reach OS and the credential can't be pointed at other OS products.
const ALLOWED_PATHS = [
  /^vector\/v1\/vts$/,
  /^vector\/v1\/vts\/tile\/\d{1,2}\/\d{1,7}\/\d{1,7}\.pbf$/,
  /^vector\/v1\/vts\/resources\/sprites\/sprite(@2x)?\.(json|png)$/,
  /^vector\/v1\/vts\/resources\/fonts\/[A-Za-z0-9 ,-]{1,200}\/\d{1,5}-\d{1,5}\.pbf$/
]

let cachedToken = { accessToken: null, expiresAt: 0 }
let pendingToken = null

export const isOsMapConfigured = () => Boolean(process.env.OS_CLIENT_KEY && process.env.OS_CLIENT_SECRET)

/**
 * Logs a warning at startup when OS credentials are missing. Maps then use the
 * fallback basemap without any error in the browser, so this is the only sign.
 */
export const warnIfOsMapNotConfigured = () => {
  if (isOsMapConfigured()) return
  logger.warn({
    message: 'OS_CLIENT_KEY or OS_CLIENT_SECRET is not set, so maps will use the fallback basemap instead of Ordnance Survey',
    type: types.AppLifecycle
  })
}

/**
 * @param {string} path decoded path below the OS maps base URL
 * @returns {boolean}
 */
export const isAllowedOsMapPath = (path) => ALLOWED_PATHS.some(pattern => pattern.test(path))

const requestToken = async () => {
  const credentials = Buffer.from(`${process.env.OS_CLIENT_KEY}:${process.env.OS_CLIENT_SECRET}`).toString('base64')
  const response = await fetch(OS_TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${credentials}`,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: 'grant_type=client_credentials',
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
  })
  if (!response.ok) {
    throw new Error(`OS token request failed with status ${response.status}`)
  }
  const token = await response.json()
  const expiresIn = parseInt(token?.expires_in, 10)
  if (!token?.access_token || !Number.isFinite(expiresIn)) {
    throw new Error('OS token response was invalid')
  }
  cachedToken = { accessToken: token.access_token, expiresAt: Date.now() + expiresIn * 1000 }
  return cachedToken.accessToken
}

/**
 * Returns a cached OS OAuth2 token, requesting a new one only when the cached one
 * is close to expiry. Concurrent callers share one request.
 *
 * @returns {Promise<string>}
 */
export const getOsAccessToken = async () => {
  if (Date.now() < cachedToken.expiresAt - TOKEN_EXPIRY_BUFFER_MS) {
    return cachedToken.accessToken
  }
  if (!pendingToken) {
    pendingToken = requestToken().finally(() => { pendingToken = null })
  }
  return pendingToken
}

export const resetOsAccessTokenCache = () => {
  cachedToken = { accessToken: null, expiresAt: 0 }
  pendingToken = null
}

const encodePath = (path) => path
  .split('/')
  .map(segment => encodeURIComponent(segment).replace(/%2C/gi, ',').replace(/%40/g, '@'))
  .join('/')

/**
 * Fetches an OS maps resource with the server's token. Check the path with
 * isAllowedOsMapPath first.
 *
 * @param {string} path decoded path below the OS maps base URL
 * @returns {Promise<Response>}
 */
export const fetchOsMapResource = async (path) => {
  const token = await getOsAccessToken()
  return fetch(`${OS_MAPS_BASE_URL}${encodePath(path)}?${UPSTREAM_PARAMS}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
  })
}

/**
 * Rewrites api.os.uk maps URLs so the requests MapLibre makes for them go through
 * the proxy. They must be absolute: MapLibre fetches tiles from a Web Worker with
 * a blob: base URL, where a relative path can't be resolved.
 *
 * @param {*} value
 * @param {string} proxyBaseUrl absolute URL ending in "/"
 * @returns {*}
 */
export const rewriteOsUrls = (value, proxyBaseUrl) => {
  if (typeof value === 'string') {
    return value.startsWith(OS_MAPS_BASE_URL) ? proxyBaseUrl + value.slice(OS_MAPS_BASE_URL.length) : value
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
