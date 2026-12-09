import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  fetchOsMapResource,
  isAllowedOsMapPath,
  isOsMapConfigured,
  isSameOriginRequest,
  rewriteOsUrls,
  warnIfOsMapNotConfigured
} from '../../../src/services/osMapService.js'
import logger from '../../../src/utils/logger.js'
import config from '../../../config/index.js'

const fakeRequest = (headers) => ({
  get: (name) => headers[name.toLowerCase()]
})

describe('osMapService', () => {
  beforeEach(() => {
    global.fetch = vi.fn()
    vi.stubEnv('OS_API_KEY', 'test-key')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  describe('isOsMapConfigured', () => {
    it('is true only when the API key is set', () => {
      expect(isOsMapConfigured()).toBe(true)
      vi.stubEnv('OS_API_KEY', '')
      expect(isOsMapConfigured()).toBe(false)
    })
  })

  describe('warnIfOsMapNotConfigured', () => {
    it('warns when the API key is missing', () => {
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})
      vi.stubEnv('OS_API_KEY', '')

      warnIfOsMapNotConfigured()

      expect(warnSpy).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('fallback basemap') }))
      warnSpy.mockRestore()
    })

    it('stays quiet when the API key is set', () => {
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})

      warnIfOsMapNotConfigured()

      expect(warnSpy).not.toHaveBeenCalled()
      warnSpy.mockRestore()
    })
  })

  describe('isAllowedOsMapPath', () => {
    it.each([
      'vector/v1/vts',
      'vector/v1/vts/tile/12/1365/2045.pbf',
      'vector/v1/vts/resources/sprites/sprite.json',
      'vector/v1/vts/resources/sprites/sprite@2x.png',
      'vector/v1/vts/resources/fonts/Arial Bold/0-255.pbf',
      'vector/v1/vts/resources/fonts/Source Sans Pro Regular,Arial Unicode MS Regular/256-511.pbf'
    ])('allows %s', (path) => {
      expect(isAllowedOsMapPath(path)).toBe(true)
    })

    it.each([
      '',
      'vector/v1/vts/',
      'vector/v1/vts/tile/../../../features/v1/wfs',
      'vector/v1/vts/resources/fonts/../../x/0-255.pbf',
      'vector/v1/vts/tile/12/1365/2045.pbf/extra',
      'features/v1/wfs',
      'raster/v1/zxy/Light_3857/12/1365/2045.png'
    ])('rejects %s', (path) => {
      expect(isAllowedOsMapPath(path)).toBe(false)
    })
  })

  describe('fetchOsMapResource', () => {
    it('requests the OS resource with the API key and fixed parameters', async () => {
      const upstream = { ok: true }
      global.fetch.mockResolvedValueOnce(upstream)

      expect(await fetchOsMapResource('vector/v1/vts/resources/fonts/Arial Bold,Arial Unicode/0-255.pbf')).toBe(upstream)

      const [url, options] = global.fetch.mock.calls[0]
      expect(url).toBe('https://api.os.uk/maps/vector/v1/vts/resources/fonts/Arial%20Bold,Arial%20Unicode/0-255.pbf?srs=3857&key=test-key')
      expect(options.headers).toBeUndefined()
    })
  })

  describe('rewriteOsUrls', () => {
    it('points OS maps URLs at the proxy without their query strings, and leaves others alone', () => {
      const style = {
        sprite: 'https://raw.githubusercontent.com/sprite',
        glyphs: 'https://api.os.uk/maps/vector/v1/vts/resources/fonts/{fontstack}/{range}.pbf',
        sources: { esri: { url: 'https://api.os.uk/maps/vector/v1/vts' } },
        tiles: ['https://api.os.uk/maps/vector/v1/vts/tile/{z}/{y}/{x}.pbf?srs=3857&key=secret'],
        minzoom: 0
      }

      expect(rewriteOsUrls(style, 'https://provide.example/api/os/maps/')).toEqual({
        sprite: 'https://raw.githubusercontent.com/sprite',
        glyphs: 'https://provide.example/api/os/maps/vector/v1/vts/resources/fonts/{fontstack}/{range}.pbf',
        sources: { esri: { url: 'https://provide.example/api/os/maps/vector/v1/vts' } },
        tiles: ['https://provide.example/api/os/maps/vector/v1/vts/tile/{z}/{y}/{x}.pbf'],
        minzoom: 0
      })
    })
  })

  describe('isSameOriginRequest', () => {
    const appOrigin = new URL(process.env.INTERNAL_ACCESS_CALLBACK_URL || config.url).origin

    it('trusts Sec-Fetch-Site when the browser sends it', () => {
      expect(isSameOriginRequest(fakeRequest({ 'sec-fetch-site': 'same-origin', host: 'a.example' }))).toBe(true)
      expect(isSameOriginRequest(fakeRequest({ 'sec-fetch-site': 'cross-site', host: 'a.example', origin: 'https://a.example' }))).toBe(false)
    })

    it('falls back to comparing Origin or Referer with the configured origin', () => {
      expect(isSameOriginRequest(fakeRequest({ origin: appOrigin }))).toBe(true)
      expect(isSameOriginRequest(fakeRequest({ referer: `${appOrigin}/page` }))).toBe(true)
      expect(isSameOriginRequest(fakeRequest({ origin: 'https://evil.example' }))).toBe(false)
      expect(isSameOriginRequest(fakeRequest({ origin: 'not a url' }))).toBe(false)
    })

    it('ignores the request Host, which a CDN or load balancer may have changed', () => {
      expect(isSameOriginRequest(fakeRequest({ host: 'internal-alb.example', origin: appOrigin }))).toBe(true)
      expect(isSameOriginRequest(fakeRequest({ host: 'evil.example', origin: 'https://evil.example' }))).toBe(false)
    })

    it('rejects requests with no origin information', () => {
      expect(isSameOriginRequest(fakeRequest({ host: 'a.example' }))).toBe(false)
    })
  })
})
