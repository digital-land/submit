import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { Map, calculateBoundingBoxFromGeometries, organisationTileFilter, generateBoundingBox, createMapFromServerContext, getMapStyle, fallbackMapStyle, resolveOsProxyUrl } from '../../../src/assets/js/map'
import parse from 'wellknown'
import * as maplibregl from 'maplibre-gl'

// Extend the mocks
global.fetch = vi.fn()

vi.mock('maplibre-gl', () => ({
  setWorkerUrl: vi.fn(),
  Map: vi.fn().mockImplementation(function () {
    return {
      addControl: vi.fn(),
      on: vi.fn((event, callback) => {
        if (event === 'load') callback()
      }),
      addSource: vi.fn(),
      addLayer: vi.fn(),
      fitBounds: vi.fn(),
      flyTo: vi.fn(),
      getStyle: vi.fn().mockReturnValue({ layers: [{ type: 'symbol', id: 'symbol-layer' }] }),
      getCanvas: vi.fn().mockReturnValue({ style: { cursor: '' } })
    }
  }),
  ScaleControl: vi.fn(),
  NavigationControl: vi.fn(),
  FullscreenControl: vi.fn()
}))

vi.mock('wellknown', () => ({
  default: vi.fn().mockReturnValue({ type: 'Polygon', coordinates: [[0, 0], [1, 1]] }),
  parse: vi.fn().mockReturnValue({ type: 'Polygon', coordinates: [[0, 0], [1, 1]] })
}))

describe('map.js', () => {
  describe('resolveOsProxyUrl', () => {
    beforeEach(() => {
      global.window = { location: { origin: 'http://127.0.0.1:5000' } }
    })

    afterEach(() => {
      delete global.window
    })

    it('resolves OS proxy paths against the page origin', () => {
      expect(resolveOsProxyUrl('/api/os/maps/vector/v1/vts/tile/7/42/63.pbf')).toEqual({
        url: 'http://127.0.0.1:5000/api/os/maps/vector/v1/vts/tile/7/42/63.pbf'
      })
    })

    it('leaves other URLs alone', () => {
      expect(resolveOsProxyUrl('https://api.maptiler.com/maps/basic-v2/style.json')).toBeUndefined()
      expect(resolveOsProxyUrl('/public/static/other.json')).toBeUndefined()
    })
  })

  describe('getMapStyle', () => {
    it('uses the OS style when the server provides one', async () => {
      const style = { version: 8, sources: {}, layers: [] }
      global.fetch.mockResolvedValueOnce({ status: 200, json: () => Promise.resolve(style) })

      expect(await getMapStyle()).toEqual(style)
      expect(global.fetch).toHaveBeenCalledWith('/api/os/style.json')
    })

    it('uses the fallback style quietly when OS is not configured', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      global.fetch.mockResolvedValueOnce({ status: 204 })

      expect(await getMapStyle()).toBe(fallbackMapStyle)
      expect(warnSpy).not.toHaveBeenCalled()
      warnSpy.mockRestore()
    })

    it('uses the fallback style when the request fails', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      global.fetch.mockRejectedValueOnce(new Error('network down'))

      expect(await getMapStyle()).toBe(fallbackMapStyle)
      expect(warnSpy).toHaveBeenCalled()
      warnSpy.mockRestore()
    })
  })

  describe('Map class extended tests', () => {
    it('should add controls based on interactivity', () => {
      const mapInteractive = new Map({ containerId: 'map', data: [], interactive: true })
      const mapNonInteractive = new Map({ containerId: 'map', data: [], interactive: false })

      expect(mapInteractive.map.addControl).toHaveBeenCalledWith(expect.any(maplibregl.NavigationControl))
      expect(mapInteractive.map.addControl).toHaveBeenCalledWith(expect.any(maplibregl.FullscreenControl))
      expect(mapNonInteractive.map.addControl).not.toHaveBeenCalledWith(expect.any(maplibregl.NavigationControl))
    })

    it('should handle different geometry types correctly', () => {
      parse.mockReturnValueOnce({ type: 'Point', coordinates: [1, 1] })

      const map = new Map({ containerId: 'map', data: ['POINT (1 1)'], interactive: true, wktFormat: true })

      expect(map.map.addSource).toHaveBeenCalledWith('dataset', {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              geometry: { coordinates: [1, 1], type: 'Point' }
            }]
        }
      })
      expect(map.map.addLayer).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'fill', id: 'dataset-poly' }),
        'symbol-layer'
      )
    })

    it('should calculate bounding box with complex nested arrays', () => {
      const geometries = [[[[-5, -5], [0, 0]], [[10, 10], [15, 15]]]]
      const result = calculateBoundingBoxFromGeometries(geometries)

      expect(result).toEqual([[-5, -5], [15, 15]])
    })

    it('should set first map layer id on map load', () => {
      const map = new Map({ containerId: 'map', data: [], interactive: true })

      map.setFirstMapLayerId()

      expect(map.firstMapLayerId).toBe('symbol-layer')
    })
  })

  describe('falling back when OS rejects the key', () => {
    const osStyle = { version: 8, sources: { esri: { type: 'vector', url: '/api/os/maps/vector/v1/vts' } }, layers: [] }
    const tileJsonRejected = { sourceId: 'esri', error: Object.assign(new Error('Unauthorized'), { status: 401 }) }
    let handlers
    let warnSpy

    // Holds events until the test fires them, so the basemap can fail before load.
    const createMap = (style) => {
      handlers = {}
      maplibregl.Map.mockImplementationOnce(function () {
        return {
          addControl: vi.fn(),
          on: vi.fn((event, callback) => { (handlers[event] ??= []).push(callback) }),
          setStyle: vi.fn(),
          getStyle: vi.fn().mockReturnValue({ layers: [] })
        }
      })
      return new Map({ containerId: 'map', data: [], interactive: false, style })
    }
    const fire = (event, data) => handlers[event]?.forEach(callback => callback(data))

    beforeEach(() => {
      warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    })

    afterEach(() => {
      warnSpy.mockRestore()
    })

    it('switches to the fallback style once when the OS style loads but its TileJSON returns 401', () => {
      const map = createMap(osStyle)

      fire('error', tileJsonRejected)
      fire('error', tileJsonRejected)

      expect(map.map.setStyle).toHaveBeenCalledTimes(1)
      expect(map.map.setStyle).toHaveBeenCalledWith(fallbackMapStyle, { diff: false })
    })

    it('keeps the dataset on the map when it renders while the fallback style is loading', () => {
      // Models MapLibre: diffing keeps the old style until the new one arrives,
      // diff: false swaps at once, and load fires on the first loaded render.
      let currentStyle = { loaded: true, sources: {} }
      let incomingStyle = null
      let loadFired = false
      const render = () => {
        if (currentStyle.loaded && !loadFired) {
          loadFired = true
          fire('load')
        }
      }
      handlers = {}
      maplibregl.Map.mockImplementationOnce(function () {
        return {
          addControl: vi.fn(),
          on: vi.fn((event, callback) => { (handlers[event] ??= []).push(callback) }),
          setStyle: vi.fn((_, options) => {
            incomingStyle = { loaded: false, sources: {} }
            if (options?.diff === false) currentStyle = incomingStyle
          }),
          getStyle: vi.fn(() => ({ layers: [] })),
          addSource: vi.fn((id, source) => { currentStyle.sources[id] = source }),
          addLayer: vi.fn(),
          fitBounds: vi.fn()
        }
      })
      new Map({ containerId: 'map', data: ['POLYGON ((0 0, 1 1, 0 0))'], interactive: false, wktFormat: true, style: osStyle }) // eslint-disable-line no-new

      fire('error', tileJsonRejected)
      render() // the user pans while the fallback style downloads
      incomingStyle.loaded = true
      currentStyle = incomingStyle
      render()

      expect(currentStyle.sources).toHaveProperty('dataset')
    })

    it.each([
      ['loading individual tiles', { ...tileJsonRejected, tile: {} }, false],
      ['from sources that are not part of the basemap', { ...tileJsonRejected, sourceId: 'dataset' }, false],
      ['once the map has loaded', tileJsonRejected, true]
    ])('ignores errors %s', (_, error, loadFirst) => {
      const map = createMap(osStyle)

      if (loadFirst) fire('load')
      fire('error', error)

      expect(map.map.setStyle).not.toHaveBeenCalled()
    })
  })

  describe('calculateBoundingBoxFromGeometries extended tests', () => {
    it('should handle empty arrays gracefully', () => {
      const result = calculateBoundingBoxFromGeometries([])

      expect(result).toEqual([])
    })

    it('should handle complex multi-dimensional coordinates', () => {
      const geometries = [[[[5, 5], [10, 10], [-20, -20]], [[15, 15], [-25, -25]]]]
      const result = calculateBoundingBoxFromGeometries(geometries)

      expect(result).toEqual([[-25, -25], [15, 15]])
    })

    it('should return empty array if geometry is undefined', () => {
      const geometries = undefined
      const result = calculateBoundingBoxFromGeometries(geometries)

      expect(result).toEqual([])
    })
  })

  describe('organisationTileFilter', () => {
    it('matches the organisation, whether the tile stores it as a string or a number', () => {
      expect(organisationTileFilter(314, '')).toEqual([
        'all',
        ['==', ['to-string', ['get', 'organisation-entity']], '314']
      ])
    })

    it.each(['some', 'authoritative'])('also matches quality %s', (authority) => {
      expect(organisationTileFilter('314', authority)).toEqual([
        'all',
        ['==', ['to-string', ['get', 'organisation-entity']], '314'],
        ['==', ['get', 'quality'], authority]
      ])
    })
  })

  describe('addVectorTilesToMap', () => {
    it('adds a vector source and filtered layers the popup can find', () => {
      const map = new Map({ containerId: 'map', data: [], interactive: true, wktFormat: true })
      map.firstMapLayerId = 'symbol-layer'
      map.map.addSource.mockClear()
      map.map.addLayer.mockClear()
      const filter = organisationTileFilter(314, '')

      map.addVectorTilesToMap({ url: 'https://tiles.example/tree/{z}/{x}/{y}.pbf', sourceLayer: 'tree', filter })

      expect(map.map.addSource).toHaveBeenCalledWith('geometry-tiles', expect.objectContaining({
        type: 'vector',
        tiles: ['https://tiles.example/tree/{z}/{x}/{y}.pbf'],
        minzoom: 6,
        maxzoom: 15
      }))
      const layers = map.map.addLayer.mock.calls.map(([layer]) => layer)
      expect(layers.map(l => l.id)).toEqual(['geometry-tiles', 'geometry-tiles-point', 'geometry-tiles-border'])
      for (const layer of layers) {
        expect(layer['source-layer']).toBe('tree')
        expect(layer.minzoom).toBe(6)
        expect(layer.filter[2]).toEqual(filter)
      }
    })
  })

  describe('generateBoundingBox extended tests', () => {
    it('should handle empty features array gracefully', async () => {
      global.fetch.mockResolvedValueOnce({
        json: () => Promise.resolve({
          features: [
            {
              type: 'Feature',
              geometry: {
                type: 'Polygon',
                coordinates: [
                  [[0, 0], [1, 1], [0, 1], [0, 0]]
                ]
              }
            }
          ]
        })
      })

      const result = await generateBoundingBox('http://example.com/boundary.geojson')

      expect(result).toEqual([[0, 0], [1, 1]])
    })
  })

  describe('createMapFromServerContext extended tests', () => {
    beforeEach(() => {
      global.window = {} // Create a mock window object
    })

    afterEach(() => {
      delete global.window // Clean up after each test
    })

    it('should handle cases where data is in WKT format', async () => {
      global.window.serverContext = {
        containerId: 'map',
        geometries: ['POINT (1 1)', 'LINESTRING (1 1, 2 2)'],
        mapType: 'interactive',
        geoJsonUrl: undefined
      }

      const map = await createMapFromServerContext()

      expect(map).toBeInstanceOf(Map)
      expect(map.map).toBeDefined()
    })

    it('should log an error if required properties are missing', async () => {
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
      global.window.serverContext = {
        containerId: 'map',
        mapType: 'static'
      }

      const map = await createMapFromServerContext()

      expect(map).toBeNull()
      expect(consoleSpy).toHaveBeenCalledWith(
        'Missing required properties (containerId, geometries) on window.serverContext',
        expect.any(Object)
      )
    })

    it('should default to maptiler style if OS is not configured', async () => {
      global.fetch.mockResolvedValueOnce({ status: 204 })

      global.window.serverContext = {
        containerId: 'map',
        geometries: ['POINT (1 1)', 'LINESTRING (1 1, 2 2)'],
        mapType: 'interactive',
        geoJsonUrl: undefined
      }

      const map = await createMapFromServerContext()

      expect(map).toBeInstanceOf(Map)
      expect(map.map).toBeDefined()
      expect(map.opts).toEqual({
        containerId: 'map',
        data: ['POINT (1 1)', 'LINESTRING (1 1, 2 2)'],
        interactive: true,
        wktFormat: true,
        geoJsonUrl: undefined,
        boundaryGeoJsonUrl: undefined,
        style: 'https://api.maptiler.com/maps/basic-v2/style.json?key=ncAXR9XEn7JgHBLguAUw',
        limitMaxZoom: false
      })
    })
    it('should draw vector tiles filtered to the organisation when given a tile URL', async () => {
      global.window.serverContext = {
        containerId: 'map',
        mapTilesUrl: 'https://tiles.example/tree/{z}/{x}/{y}.pbf',
        dataset: 'tree',
        organisationEntity: 314,
        authority: 'authoritative'
      }

      const map = await createMapFromServerContext()

      expect(map).toBeInstanceOf(Map)
      expect(map.opts.wktFormat).toBe(false)
      expect(map.opts.vectorTiles).toEqual({
        url: 'https://tiles.example/tree/{z}/{x}/{y}.pbf',
        sourceLayer: 'tree',
        filter: organisationTileFilter(314, 'authoritative')
      })
    })

    it.each([
      ['the records', { features: [{ geometry: { coordinates: [-2, 53] } }, { geometry: { coordinates: [-1, 54] } }] }, [[-2, 53], [-1, 54]]],
      ['England when there are no records', { features: [] }, [[-6.4, 49.9], [1.8, 55.8]]]
    ])('should fit the map to %s when the boundary is missing', async (_, records, expected) => {
      global.fetch
        .mockResolvedValueOnce({ status: 204 })
        .mockResolvedValueOnce({ json: () => Promise.resolve({ error: 'no boundary' }) })
        .mockResolvedValueOnce({ json: () => Promise.resolve(records) })
      global.window.serverContext = {
        containerId: 'map',
        mapTilesUrl: 'https://tiles.example/tree/{z}/{x}/{y}.pbf',
        boundaryGeoJsonUrl: '/api/lpa-boundary/local-authority:KEN',
        dataset: 'tree',
        organisationEntity: 183
      }

      const map = await createMapFromServerContext()

      expect(map.opts.boundingBox).toEqual(expected)
    })

    it('should default limitMaxZoom to false if dataset page', async () => {
      global.window.serverContext = {
        containerId: 'map',
        geometries: ['POINT (1 1)', 'LINESTRING (1 1, 2 2)'],
        mapType: 'interactive'
      }

      const map = await createMapFromServerContext()
      expect(map.opts.limitMaxZoom).toBe(false)
    })
    it('should default limitMaxZoom to true is entity page', async () => {
      global.window.serverContext = {
        containerId: 'map',
        geometries: ['POINT (1 1)', 'LINESTRING (1 1, 2 2)']
      }

      const map = await createMapFromServerContext()
      expect(map.opts.limitMaxZoom).toBe(true)
    })
  })
})
