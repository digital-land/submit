import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import request from 'supertest'
import apiRouter from '../../src/routes/api.js'
import config from '../../config/index.js'
import { resetOsAccessTokenCache } from '../../src/services/osMapService.js'

const app = express()
app.use('/api', apiRouter)

const proxyBaseUrl = new URL('/api/os/maps/', process.env.INTERNAL_ACCESS_CALLBACK_URL || config.url).href

const tokenResponse = () => ({
  ok: true,
  status: 200,
  json: () => Promise.resolve({ access_token: 'token-1', expires_in: '299' })
})

const upstreamResponse = (body, contentType, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: new Headers({ 'content-type': contentType }),
  json: () => Promise.resolve(JSON.parse(body)),
  arrayBuffer: () => Promise.resolve(new TextEncoder().encode(body).buffer)
})

describe('OS map routes', () => {
  const realFetch = global.fetch

  beforeEach(() => {
    global.fetch = vi.fn()
    vi.stubEnv('OS_CLIENT_KEY', 'test-key')
    vi.stubEnv('OS_CLIENT_SECRET', 'test-secret')
    resetOsAccessTokenCache()
  })

  afterEach(() => {
    global.fetch = realFetch
    vi.unstubAllEnvs()
  })

  describe('GET /api/os/style.json', () => {
    it('returns 204 when OS credentials are not configured', async () => {
      vi.stubEnv('OS_CLIENT_KEY', '')

      const response = await request(app).get('/api/os/style.json').set('Sec-Fetch-Site', 'same-origin')

      expect(response.status).toBe(204)
    })

    it('returns the OS style with OS URLs pointing at the proxy', async () => {
      global.fetch.mockResolvedValueOnce(tokenResponse())

      const response = await request(app).get('/api/os/style.json').set('Sec-Fetch-Site', 'same-origin')

      expect(response.status).toBe(200)
      expect(response.headers['cache-control']).toBe('no-store')
      expect(response.body.sources.esri.url).toBe(`${proxyBaseUrl}vector/v1/vts`)
      expect(response.body.glyphs).toBe(`${proxyBaseUrl}vector/v1/vts/resources/fonts/{fontstack}/{range}.pbf`)
      expect(JSON.stringify(response.body)).not.toContain('api.os.uk')
    })

    it('builds proxy URLs from the configured URL, not the request host', async () => {
      global.fetch.mockResolvedValueOnce(tokenResponse())

      const response = await request(app)
        .get('/api/os/style.json')
        .set('Sec-Fetch-Site', 'same-origin')
        .set('Host', 'internal-alb.example')

      expect(response.body.sources.esri.url).toBe(`${proxyBaseUrl}vector/v1/vts`)
    })

    it('returns 503 when no OS token can be obtained, so the map falls back', async () => {
      global.fetch.mockResolvedValueOnce({ ok: false, status: 401 })

      const response = await request(app).get('/api/os/style.json').set('Sec-Fetch-Site', 'same-origin')

      expect(response.status).toBe(503)
      expect(response.headers['cache-control']).toBe('no-store')
    })

    it('rejects cross-site requests', async () => {
      const response = await request(app).get('/api/os/style.json').set('Sec-Fetch-Site', 'cross-site')

      expect(response.status).toBe(403)
      expect(global.fetch).not.toHaveBeenCalled()
    })
  })

  describe('GET /api/os/maps/*', () => {
    it('proxies a tile with the server token and caches it privately', async () => {
      global.fetch
        .mockResolvedValueOnce(tokenResponse())
        .mockResolvedValueOnce(upstreamResponse('tile-bytes', 'application/x-protobuf'))

      const response = await request(app)
        .get('/api/os/maps/vector/v1/vts/tile/12/1365/2045.pbf?srs=3857&key=attacker')
        .set('Sec-Fetch-Site', 'same-origin')
        .buffer(true)
        .parse((res, done) => {
          const chunks = []
          res.on('data', chunk => chunks.push(chunk))
          res.on('end', () => done(null, Buffer.concat(chunks)))
        })

      expect(response.status).toBe(200)
      expect(response.headers['cache-control']).toBe('private, max-age=86400')
      expect(response.body.toString()).toBe('tile-bytes')
      const [url, options] = global.fetch.mock.calls[1]
      expect(url).toBe('https://api.os.uk/maps/vector/v1/vts/tile/12/1365/2045.pbf?srs=3857&key=null')
      expect(options.headers.Authorization).toBe('Bearer token-1')
    })

    it('rewrites OS URLs in JSON responses', async () => {
      global.fetch
        .mockResolvedValueOnce(tokenResponse())
        .mockResolvedValueOnce(upstreamResponse(JSON.stringify({ tiles: ['https://api.os.uk/maps/vector/v1/vts/tile/{z}/{y}/{x}.pbf'] }), 'application/json'))

      const response = await request(app).get('/api/os/maps/vector/v1/vts').set('Sec-Fetch-Site', 'same-origin')

      expect(response.status).toBe(200)
      expect(response.headers['cache-control']).toBe('no-store')
      expect(response.body.tiles).toEqual([`${proxyBaseUrl}vector/v1/vts/tile/{z}/{y}/{x}.pbf`])
    })

    it('rejects paths outside the allowed list without calling OS', async () => {
      const response = await request(app).get('/api/os/maps/features/v1/wfs').set('Sec-Fetch-Site', 'same-origin')

      expect(response.status).toBe(404)
      expect(global.fetch).not.toHaveBeenCalled()
    })

    it('rejects cross-site requests without calling OS', async () => {
      const response = await request(app).get('/api/os/maps/vector/v1/vts').set('Sec-Fetch-Site', 'cross-site')

      expect(response.status).toBe(403)
      expect(response.headers['cache-control']).toBe('no-store')
      expect(global.fetch).not.toHaveBeenCalled()
    })

    it('returns 404 when OS credentials are not configured', async () => {
      vi.stubEnv('OS_CLIENT_SECRET', '')

      const response = await request(app).get('/api/os/maps/vector/v1/vts').set('Sec-Fetch-Site', 'same-origin')

      expect(response.status).toBe(404)
      expect(global.fetch).not.toHaveBeenCalled()
    })

    it('returns 502 when the token request fails', async () => {
      global.fetch.mockResolvedValueOnce({ ok: false, status: 401 })

      const response = await request(app).get('/api/os/maps/vector/v1/vts').set('Sec-Fetch-Site', 'same-origin')

      expect(response.status).toBe(502)
    })

    it('passes OS errors through without caching them', async () => {
      global.fetch
        .mockResolvedValueOnce(tokenResponse())
        .mockResolvedValueOnce(upstreamResponse('{"error":"not found"}', 'application/json', 404))

      const response = await request(app).get('/api/os/maps/vector/v1/vts/tile/1/1/1.pbf').set('Sec-Fetch-Site', 'same-origin')

      expect(response.status).toBe(404)
      expect(response.headers['cache-control']).toBe('no-store')
    })

    it('passes non-JSON OS errors through without caching them', async () => {
      global.fetch
        .mockResolvedValueOnce(tokenResponse())
        .mockResolvedValueOnce(upstreamResponse('denied', 'text/plain', 401))

      const response = await request(app).get('/api/os/maps/vector/v1/vts/tile/1/1/1.pbf').set('Sec-Fetch-Site', 'same-origin')

      expect(response.status).toBe(401)
      expect(response.headers['cache-control']).toBe('no-store')
      expect(response.text).toBe('denied')
    })

    it.each([
      ['times out', Object.assign(new Error('timed out'), { name: 'TimeoutError' }), 504],
      ['fails', new Error('socket hang up'), 502]
    ])('responds when reading the upstream body %s', async (_, error, status) => {
      global.fetch
        .mockResolvedValueOnce(tokenResponse())
        .mockResolvedValueOnce({ ...upstreamResponse('', 'application/x-protobuf'), arrayBuffer: () => Promise.reject(error) })

      const response = await request(app).get('/api/os/maps/vector/v1/vts/tile/1/1/1.pbf').set('Sec-Fetch-Site', 'same-origin')

      expect(response.status).toBe(status)
      expect(response.headers['cache-control']).toBe('no-store')
    })
  })
})
