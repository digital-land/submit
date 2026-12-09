import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import request from 'supertest'
import apiRouter from '../../src/routes/api.js'

const app = express()
app.use('/api', apiRouter)

const proxyBaseUrl = '/api/os/maps/'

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
    vi.stubEnv('OS_API_KEY', 'test-key')
  })

  afterEach(() => {
    global.fetch = realFetch
    vi.unstubAllEnvs()
  })

  describe('GET /api/os/style.json', () => {
    it('returns 204 when the OS API key is not configured', async () => {
      vi.stubEnv('OS_API_KEY', '')

      const response = await request(app).get('/api/os/style.json').set('Sec-Fetch-Site', 'same-origin')

      expect(response.status).toBe(204)
    })

    it('returns the OS style with OS URLs pointing at the proxy', async () => {
      const response = await request(app).get('/api/os/style.json').set('Sec-Fetch-Site', 'same-origin')

      expect(response.status).toBe(200)
      expect(response.headers['cache-control']).toBe('no-store')
      expect(response.body.sources.esri.url).toBe(`${proxyBaseUrl}vector/v1/vts`)
      expect(response.body.glyphs).toBe(`${proxyBaseUrl}vector/v1/vts/resources/fonts/{fontstack}/{range}.pbf`)
      expect(JSON.stringify(response.body)).not.toContain('api.os.uk')
    })

    it('points OS URLs at the proxy by root-relative path, whatever the request host', async () => {
      const response = await request(app)
        .get('/api/os/style.json')
        .set('Sec-Fetch-Site', 'same-origin')
        .set('Host', 'internal-alb.example')

      expect(response.body.sources.esri.url).toBe(`${proxyBaseUrl}vector/v1/vts`)
    })

    it('rejects cross-site requests', async () => {
      const response = await request(app).get('/api/os/style.json').set('Sec-Fetch-Site', 'cross-site')

      expect(response.status).toBe(403)
      expect(global.fetch).not.toHaveBeenCalled()
    })
  })

  describe('GET /api/os/maps/*', () => {
    it('proxies a tile with the server key and caches it privately', async () => {
      global.fetch.mockResolvedValueOnce(upstreamResponse('tile-bytes', 'application/x-protobuf'))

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
      const [url] = global.fetch.mock.calls[0]
      expect(url).toBe('https://api.os.uk/maps/vector/v1/vts/tile/12/1365/2045.pbf?srs=3857&key=test-key')
    })

    it('rewrites OS URLs in JSON responses without passing on the key', async () => {
      global.fetch.mockResolvedValueOnce(upstreamResponse(JSON.stringify({ tiles: ['https://api.os.uk/maps/vector/v1/vts/tile/{z}/{y}/{x}.pbf?srs=3857&key=test-key'] }), 'application/json'))

      const response = await request(app).get('/api/os/maps/vector/v1/vts').set('Sec-Fetch-Site', 'same-origin')

      expect(response.status).toBe(200)
      expect(response.headers['cache-control']).toBe('no-store')
      expect(response.body.tiles).toEqual([`${proxyBaseUrl}vector/v1/vts/tile/{z}/{y}/{x}.pbf`])
      expect(response.text).not.toContain('test-key')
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

    it('returns 404 when the OS API key is not configured', async () => {
      vi.stubEnv('OS_API_KEY', '')

      const response = await request(app).get('/api/os/maps/vector/v1/vts').set('Sec-Fetch-Site', 'same-origin')

      expect(response.status).toBe(404)
      expect(global.fetch).not.toHaveBeenCalled()
    })

    it('passes OS errors through without caching them', async () => {
      global.fetch.mockResolvedValueOnce(upstreamResponse('{"error":"not found"}', 'application/json', 404))

      const response = await request(app).get('/api/os/maps/vector/v1/vts/tile/1/1/1.pbf').set('Sec-Fetch-Site', 'same-origin')

      expect(response.status).toBe(404)
      expect(response.headers['cache-control']).toBe('no-store')
    })

    it('passes non-JSON OS errors through without caching them', async () => {
      global.fetch.mockResolvedValueOnce(upstreamResponse('denied', 'text/plain', 401))

      const response = await request(app).get('/api/os/maps/vector/v1/vts/tile/1/1/1.pbf').set('Sec-Fetch-Site', 'same-origin')

      expect(response.status).toBe(401)
      expect(response.headers['cache-control']).toBe('no-store')
      expect(response.text).toBe('denied')
    })

    it.each([
      ['times out', Object.assign(new Error('timed out'), { name: 'TimeoutError' }), 504],
      ['fails', new Error('socket hang up'), 502]
    ])('responds when reading the upstream body %s', async (_, error, status) => {
      global.fetch.mockResolvedValueOnce({ ...upstreamResponse('', 'application/x-protobuf'), arrayBuffer: () => Promise.reject(error) })

      const response = await request(app).get('/api/os/maps/vector/v1/vts/tile/1/1/1.pbf').set('Sec-Fetch-Site', 'same-origin')

      expect(response.status).toBe(status)
      expect(response.headers['cache-control']).toBe('no-store')
    })
  })
})
