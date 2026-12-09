import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  fetchOsMapResource,
  getOsAccessToken,
  isAllowedOsMapPath,
  isOsMapConfigured,
  isSameOriginRequest,
  resetOsAccessTokenCache,
  rewriteOsUrls,
  warnIfOsMapNotConfigured
} from '../../../src/services/osMapService.js'
import logger from '../../../src/utils/logger.js'
import config from '../../../config/index.js'

const tokenResponse = (token = 'token-1', expiresIn = '299') => ({
  ok: true,
  status: 200,
  json: () => Promise.resolve({ access_token: token, expires_in: expiresIn, token_type: 'Bearer' })
})

const fakeRequest = (headers) => ({
  get: (name) => headers[name.toLowerCase()]
})

describe('osMapService', () => {
  beforeEach(() => {
    global.fetch = vi.fn()
    vi.stubEnv('OS_CLIENT_KEY', 'test-key')
    vi.stubEnv('OS_CLIENT_SECRET', 'test-secret')
    resetOsAccessTokenCache()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  describe('isOsMapConfigured', () => {
    it('is true only when both credentials are set', () => {
      expect(isOsMapConfigured()).toBe(true)
      vi.stubEnv('OS_CLIENT_SECRET', '')
      expect(isOsMapConfigured()).toBe(false)
    })
  })

  describe('warnIfOsMapNotConfigured', () => {
    it('warns when credentials are missing', () => {
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})
      vi.stubEnv('OS_CLIENT_KEY', '')

      warnIfOsMapNotConfigured()

      expect(warnSpy).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('fallback basemap') }))
      warnSpy.mockRestore()
    })

    it('stays quiet when credentials are set', () => {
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

  describe('getOsAccessToken', () => {
    it('requests a token with the client credentials', async () => {
      global.fetch.mockResolvedValueOnce(tokenResponse())

      expect(await getOsAccessToken()).toBe('token-1')

      const [url, options] = global.fetch.mock.calls[0]
      expect(url).toBe('https://api.os.uk/oauth2/token/v1')
      expect(options.method).toBe('POST')
      expect(options.body).toBe('grant_type=client_credentials')
      expect(options.headers.Authorization).toBe(`Basic ${Buffer.from('test-key:test-secret').toString('base64')}`)
    })

    it('reuses the token until it is close to expiry', async () => {
      vi.useFakeTimers()
      global.fetch.mockResolvedValueOnce(tokenResponse('token-1', '300')).mockResolvedValueOnce(tokenResponse('token-2', '300'))

      expect(await getOsAccessToken()).toBe('token-1')
      vi.advanceTimersByTime(260 * 1000)
      expect(await getOsAccessToken()).toBe('token-1')
      vi.advanceTimersByTime(20 * 1000)
      expect(await getOsAccessToken()).toBe('token-2')
      expect(global.fetch).toHaveBeenCalledTimes(2)
    })

    it('shares one request between concurrent callers', async () => {
      global.fetch.mockResolvedValueOnce(tokenResponse())

      const tokens = await Promise.all([getOsAccessToken(), getOsAccessToken(), getOsAccessToken()])

      expect(tokens).toEqual(['token-1', 'token-1', 'token-1'])
      expect(global.fetch).toHaveBeenCalledTimes(1)
    })

    it('throws when OS rejects the request, and tries again next time', async () => {
      global.fetch.mockResolvedValueOnce({ ok: false, status: 401 }).mockResolvedValueOnce(tokenResponse())

      await expect(getOsAccessToken()).rejects.toThrow('OS token request failed with status 401')
      expect(await getOsAccessToken()).toBe('token-1')
    })

    it('throws when the token response is invalid', async () => {
      global.fetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ access_token: 'x' }) })

      await expect(getOsAccessToken()).rejects.toThrow('OS token response was invalid')
    })
  })

  describe('fetchOsMapResource', () => {
    it('requests the OS resource with the token and fixed parameters', async () => {
      const upstream = { ok: true }
      global.fetch.mockResolvedValueOnce(tokenResponse()).mockResolvedValueOnce(upstream)

      expect(await fetchOsMapResource('vector/v1/vts/resources/fonts/Arial Bold,Arial Unicode/0-255.pbf')).toBe(upstream)

      const [url, options] = global.fetch.mock.calls[1]
      expect(url).toBe('https://api.os.uk/maps/vector/v1/vts/resources/fonts/Arial%20Bold,Arial%20Unicode/0-255.pbf?srs=3857&key=null')
      expect(options.headers.Authorization).toBe('Bearer token-1')
    })
  })

  describe('rewriteOsUrls', () => {
    it('points OS maps URLs at the proxy and leaves others alone', () => {
      const style = {
        sprite: 'https://raw.githubusercontent.com/sprite',
        glyphs: 'https://api.os.uk/maps/vector/v1/vts/resources/fonts/{fontstack}/{range}.pbf',
        sources: { esri: { url: 'https://api.os.uk/maps/vector/v1/vts' } },
        tiles: ['https://api.os.uk/maps/vector/v1/vts/tile/{z}/{y}/{x}.pbf?srs=3857'],
        minzoom: 0
      }

      expect(rewriteOsUrls(style, 'https://provide.example/api/os/maps/')).toEqual({
        sprite: 'https://raw.githubusercontent.com/sprite',
        glyphs: 'https://provide.example/api/os/maps/vector/v1/vts/resources/fonts/{fontstack}/{range}.pbf',
        sources: { esri: { url: 'https://provide.example/api/os/maps/vector/v1/vts' } },
        tiles: ['https://provide.example/api/os/maps/vector/v1/vts/tile/{z}/{y}/{x}.pbf?srs=3857'],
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
