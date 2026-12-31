import parse from 'wellknown'
import * as maplibregl from 'maplibre-gl'
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import 'maplibre-gl/dist/maplibre-gl-shared.mjs?url'
import { capitalize, startCase } from 'lodash'

// Serve the module worker and its shared chunk from the built public assets.
maplibregl.setWorkerUrl(maplibreWorkerUrl)

const lineColor = '#000000'
const fillColor = '#008'
const fillOpacity = 0.4
const boundaryLineColor = '#f00'
const boundaryLineOpacity = 1
const pointOpacity = 0.8
const pointRadius = 5
const pointColor = '#008'
const popupMaxListLength = 10
// Low enough for the largest planning authorities, which open at about zoom 6 on a phone.
const vectorTileMinZoom = 6
const vectorTileMaxZoom = 15
const englandBoundingBox = [[-6.4, 49.9], [1.8, 55.8]]
const osMapStyleUrl = '/api/os/style.json'
const osMapProxyPath = '/api/os/maps/'
export const fallbackMapStyle = 'https://api.maptiler.com/maps/basic-v2/style.json?key=ncAXR9XEn7JgHBLguAUw'

/**
 * @typedef {Object} MapGeometry
 * @property {string} geo
 * @property {string} [reference]
 * @property {string} [name]
 */

/**
 * Creates a Map instance.
 * @param {MapOptions} opts - The options for creating the map.
 * @constructor
 */
/**
 * Options for creating a Map instance.
 * @typedef {Object} MapOptions
 * @property {string} containerId - Required - The ID of the HTML container element for the map.
 * @property {string[] | MapGeometry[]} data - Required - An array of URLs or WKT geometries to be added to the map.
 * @property {string} [boundaryGeoJsonUrl] - Optional - The URL of the boundary GeoJSON to be added to the map.
 * @property {boolean} [interactive] - Optional - Indicates whether the map should be interactive. Default is true.
 * @property {boolean} [wktFormat] - Optional - Indicates whether the data is in WKT format. Default is false.
 * @property {boolean} [limitMaxZoom] - Optional - Indicates whether to limit the maximum zoom level when fitting bounds. Default is false.
 * @property {number[]} [boundingBox] - Optional - The bounding box coordinates [minX, minY, maxX, maxY] to set the initial view of the map.
 * @property {VectorTilesOptions} [vectorTiles] - Optional - Draw a dataset's vector tiles instead of `data`.
 */
/**
 * @typedef {Object} VectorTilesOptions
 * @property {string} url - Tile URL template with {z}, {x} and {y}.
 * @property {string} sourceLayer - The layer in the tiles, which is the dataset name.
 * @property {Array} filter - MapLibre expression for the features to show.
 */
export class Map {
  constructor (opts) {
    this.opts = opts
    this.limitMaxZoom = opts.limitMaxZoom ?? false
    this.bbox = this.opts.boundingBox ?? null
    this.authority = opts.authority ?? null
    this.map = new maplibregl.Map({
      container: this.opts.containerId,
      style: this.opts.style ?? fallbackMapStyle,
      zoom: 11,
      center: [-0.1298779, 51.4959698],
      interactive: this.opts.interactive ?? true,
      transformRequest: resolveOsProxyUrl
    })

    this.fallBackIfBasemapSourceFails()

    // Add map controls
    this.addControls(this.opts.interactive)

    this.map.on('load', async () => {
      this.setFirstMapLayerId()

      if (this.opts.boundaryGeoJsonUrl) this.addBoundaryGeoJsonToMap(this.opts.boundaryGeoJsonUrl)
      if (opts.vectorTiles) this.addVectorTilesToMap(opts.vectorTiles)
      else if (opts.wktFormat) this.addWktDataToMap(this.opts.data)
      else await this.addGeoJsonUrlsToMap(this.opts.data)

      // Move the map to the bounding box
      if (this.bbox && this.bbox.length === 2) {
        try {
          this.setMapViewToBoundingBox(this.bbox)
        } catch (error) {
          console.warn('Could not set map to bounding box', error?.message, this.bbox)
        }
      }

      if (opts.interactive) this.addPopupToMap()
    })
  }

  /**
   * If OS rejects the server's key, the basemap's TileJSON request fails before
   * the map loads. Switch to the fallback style once when that happens.
   *
   * `diff: false` detaches the OS style at once; otherwise the map can fire its
   * one load event on the OS style, and lose the dataset layers when the
   * fallback arrives.
   */
  fallBackIfBasemapSourceFails () {
    const style = this.opts.style
    if (!style || typeof style !== 'object') return

    const basemapSourceIds = new Set(Object.keys(style.sources ?? {}))
    let loaded = false
    let fellBack = false
    this.map.on('load', () => { loaded = true })
    this.map.on('error', (event) => {
      if (loaded || fellBack || event.tile || !basemapSourceIds.has(event.sourceId)) return
      fellBack = true
      console.warn('Could not load the OS basemap, using the fallback', event.error?.message)
      this.map.setStyle(fallbackMapStyle, { diff: false })
    })
  }

  addControls (interactive = true) {
    this.map.addControl(new maplibregl.ScaleControl(), 'bottom-left')

    if (interactive) {
      this.map.addControl(new maplibregl.NavigationControl())
      this.map.addControl(new maplibregl.FullscreenControl())
    }
  }

  setFirstMapLayerId () {
    const layers = this.map.getStyle().layers

    // Find the index of the first symbol layer in the map style
    for (let i = 0; i < layers.length; i++) {
      if (layers[i].type === 'symbol') {
        this.firstMapLayerId = layers[i].id
        break
      }
    }
  }

  addWktDataToMap (geometriesWkt) {
    const geometries = []
    const features = []
    for (let index = 0; index < geometriesWkt.length; ++index) {
      const item = geometriesWkt[index]
      const geometryWkt = (typeof item === 'string') ? { geo: item } : item
      const geometry = geometryWkt.geo ? parse(geometryWkt.geo) : null

      if (!geometry) {
        console.error('Invalid WKT geometry format', geometryWkt)
        return
      }
      geometries.push(geometry)

      if (geometry.type === 'Polygon' || geometry.type === 'MultiPolygon' || geometry.type === 'Point' || geometry.type === 'MultiPoint') {
        features.push({
          type: 'Feature',
          geometry
        })
      }
    }

    const sourceName = 'dataset'
    const source = {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features
      }
    }
    this.map.addSource(sourceName, source)

    this.map.addLayer({
      id: 'dataset-poly',
      type: 'fill',
      source: sourceName,
      layout: {},
      paint: {
        'fill-color': fillColor,
        'fill-opacity': fillOpacity
      },
      filter: ['==', '$type', 'Polygon']
    }, this.firstMapLayerId)

    this.map.addLayer({
      id: 'dataset-poly-border',
      type: 'line',
      source: sourceName,
      layout: {},
      paint: {
        'line-color': lineColor,
        'line-width': 1
      },
      filter: ['==', '$type', 'Polygon']
    })

    this.map.addLayer({
      id: 'dataset-poly-point',
      type: 'circle',
      source: sourceName,
      paint: {
        'circle-radius': pointRadius,
        'circle-color': pointColor,
        'circle-opacity': pointOpacity
      },
      filter: ['==', '$type', 'Point']
    })

    if (!this.bbox || this.bbox.length === 0) {
      this.bbox = calculateBoundingBoxFromGeometries(geometries.map(g => g.coordinates))
    }
  }

  /**
   * Adds a dataset's vector tiles, showing only the features that match the filter.
   * Layer ids start with "geometry-" so the popup picks them up.
   *
   * @param {VectorTilesOptions} vectorTiles
   */
  addVectorTilesToMap ({ url, sourceLayer, filter }) {
    const name = 'geometry-tiles'
    this.map.addSource(name, {
      type: 'vector',
      tiles: [url],
      minzoom: vectorTileMinZoom,
      maxzoom: vectorTileMaxZoom
    })

    const withType = (types) => ['all', ['match', ['geometry-type'], types, true, false], filter]
    const common = { source: name, 'source-layer': sourceLayer, minzoom: vectorTileMinZoom }

    this.map.addLayer({
      ...common,
      id: name,
      type: 'fill',
      paint: { 'fill-color': fillColor, 'fill-opacity': fillOpacity },
      filter: withType(['Polygon', 'MultiPolygon'])
    }, this.firstMapLayerId)

    this.map.addLayer({
      ...common,
      id: `${name}-point`,
      type: 'circle',
      paint: { 'circle-radius': pointRadius, 'circle-color': pointColor, 'circle-opacity': pointOpacity },
      filter: withType(['Point', 'MultiPoint'])
    }, this.firstMapLayerId)

    this.map.addLayer({
      ...common,
      id: `${name}-border`,
      type: 'line',
      paint: { 'line-color': lineColor, 'line-width': 1 },
      filter: withType(['Polygon', 'MultiPolygon'])
    }, this.firstMapLayerId)
  }

  async addGeoJsonUrlsToMap (geoJsonUrls) {
    geoJsonUrls.forEach(async (url, index) => {
      const name = `geometry-${index}`
      this.map.addSource(name, {
        type: 'geojson',
        data: url
      })

      this.map.addLayer({
        id: name,
        type: 'fill',
        source: name,
        layout: {},
        paint: {
          'fill-color': fillColor,
          'fill-opacity': fillOpacity
        }
      }, this.firstMapLayerId)

      this.map.addLayer({
        id: `${name}-point`,
        type: 'circle',
        source: name,
        paint: {
          'circle-radius': pointRadius,
          'circle-color': pointColor,
          'circle-opacity': pointOpacity
        },
        filter: ['==', '$type', 'Point']
      }, this.firstMapLayerId)

      this.map.addLayer({
        id: `${name}-border`,
        type: 'line',
        source: name,
        layout: {},
        paint: {
          'line-color': lineColor,
          'line-width': 1
        }
      }, this.firstMapLayerId)
    })

    if (!this.bbox || this.bbox.length === 0) {
      this.bbox = await generateBoundingBox(geoJsonUrls?.[0])
    }
  }

  addBoundaryGeoJsonToMap (geoJsonUrl) {
    this.map.addSource('boundary', {
      type: 'geojson',
      data: geoJsonUrl
    })

    this.map.addLayer({
      id: 'boundary',
      type: 'line',
      source: 'boundary',
      layout: {},
      paint: {
        'line-color': boundaryLineColor,
        'line-width': 2,
        'line-opacity': boundaryLineOpacity
      }
    }, this.firstMapLayerId)
  }

  setMapViewToBoundingBox (bbox) {
    const fitOptions = { padding: 20, duration: 0 }
    if (this.limitMaxZoom) {
      fitOptions.maxZoom = 11
    } else {
      fitOptions.maxZoom = 18
    }
    this.map.fitBounds(bbox, fitOptions)
  }

  addPopupToMap () {
    // The onclick callback relies on `properties` of a feature that we've set up using `.addSource()`
    this.map.on('click', (e) => {
      const features = this.map.queryRenderedFeatures(e.point).filter(f => f.layer.id.startsWith('geometry-'))
      if (!features.length) return

      const popupContent = document.createElement('div')
      popupContent.classList.add('govuk-!-padding-2')

      if (features.length > popupMaxListLength) {
        const tooMany = document.createElement('p')
        tooMany.classList.add('govuk-body-s')
        tooMany.textContent = `
          You clicked on ${features.length} features. <br/>
          Zoom in or turn off layers to narrow down your choice.`
        popupContent.appendChild(tooMany)
      } else {
        const list = document.createElement('ul')
        list.classList.add('app-c-map__popup-list', 'govuk-list')

        // add heading
        const heading = document.createElement('h4')
        heading.classList.add('govuk-heading-s')
        heading.textContent = `${features.length} ${features.length > 1 ? 'features' : 'feature'} selected`
        list.appendChild(heading)
        features.forEach(feature => {
          // create inset
          const inset = document.createElement('li')

          if (this.authority === 'some') {
            const insetAlternate = document.createElement('li')
            insetAlternate.classList.add('app-c-map__popup-list-item')
            const textContent = document.createElement('p')
            textContent.classList.add('govuk-body-s', 'govuk-!-margin-top-0', 'govuk-!-margin-bottom-0')
            textContent.style.color = '#1d70b8' // GOV.UK blue colour
            textContent.textContent = `This ${startCase(feature.properties.dataset).toLowerCase() || ''} is from an alternative source`

            insetAlternate.appendChild(textContent)
            list.appendChild(insetAlternate)
          } else {
            // Design to have blue tab on left only if not alternative source
            inset.classList.add('app-c-map__popup-list-item')
          }

          // feature text content
          const textContent = document.createElement('p')
          textContent.classList.add('govuk-body-s', 'govuk-!-margin-top-0', 'govuk-!-margin-bottom-0')
          textContent.appendChild(referencePopup(feature.properties))

          inset.appendChild(textContent)
          list.appendChild(inset)
        })
        popupContent.appendChild(list)
      }

      const popup = new maplibregl.Popup({
        maxWidth: '300px'
      })
        .setLngLat(e.lngLat)
        .setDOMContent(popupContent)
        .addTo(this.map)

      popup.getElement().onwheel = preventScroll(['.app-c-map__popup-list'])
    })

    this.map.getCanvas().style.cursor = 'pointer'

    this.map.on('mouseleave', () => {
      this.map.getCanvas().style.cursor = ''
    })
  }
}

export const calculateBoundingBoxFromGeometries = (geometries) => {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  if (!geometries) return []

  const pullOutCoordinates = (geometry) => {
    if (Array.isArray(geometry[0])) {
      geometry.forEach(pullOutCoordinates)
    } else {
      const [x, y] = geometry

      // if x or y isn't a valid number log an error and continue
      if (isNaN(x) || isNaN(y)) {
        console.error('Invalid coordinates', x, y)
        return
      }

      minX = Math.min(minX, x)
      minY = Math.min(minY, y)
      maxX = Math.max(maxX, x)
      maxY = Math.max(maxY, y)
    }
  }

  pullOutCoordinates(geometries)

  // Return the bounding box
  if (minX === Infinity || maxX === -Infinity) return []
  return [[minX, minY], [maxX, maxY]]
}

// Prevents scrolling of the page when the user triggers the wheel event on a div
// while still allowing scrolling of any specified scrollable child elements.
// Params:
//  scrollableChildElements: an array of class names of potential scrollable elements
const preventScroll = (scrollableChildElements = []) => {
  return (e) => {
    const closestClassName = scrollableChildElements.find((c) => {
      return e.target.closest(c) != null
    })

    if (!closestClassName) {
      e.preventDefault()
      return false
    }

    const list = e.target.closest(closestClassName)

    if (!list) {
      e.preventDefault()
      return false
    }

    const verticalScroll = list.scrollHeight > list.clientHeight
    if (!verticalScroll) { e.preventDefault() }

    return false
  }
}

/**
 * Contents of a popup element shows when user clicks on a geometry (point or polygon).
 *
 * Values come from feature properties (published data), so they are added as text nodes,
 * never parsed as HTML.
 *
 * @param {Object} options
 * @param {string} [options.dataset] dataset
 * @param {string} [options.reference] reference (plain text)
 * @param {string} [options.name] name
 * @returns {DocumentFragment}
 */
export function referencePopup ({ dataset, reference, name }) {
  const fragment = document.createDocumentFragment()
  const text = (value) => document.createTextNode(value == null ? '' : String(value))

  fragment.appendChild(text(capitalize(startCase(dataset)) || ''))
  fragment.appendChild(document.createElement('br'))
  const label = document.createElement('strong')
  label.textContent = 'Ref:'
  fragment.appendChild(label)
  fragment.appendChild(text(` ${reference || ''}`))
  fragment.appendChild(document.createElement('br'))
  fragment.appendChild(text(name ?? ''))
  return fragment
}

/**
 * A MapLibre filter for one organisation's features in a dataset's vector tiles,
 * and for the quality the page shows when it is 'some' or 'authoritative'.
 *
 * @param {string|number} organisationEntity
 * @param {string} [authority] '', 'some' or 'authoritative'
 * @returns {Array} MapLibre expression
 */
export const organisationTileFilter = (organisationEntity, authority) => {
  const filter = ['all', ['==', ['to-string', ['get', 'organisation-entity']], String(organisationEntity)]]
  if (authority === 'some' || authority === 'authoritative') {
    filter.push(['==', ['get', 'quality'], authority])
  }
  return filter
}

export const generateBoundingBox = async (boundaryGeoJsonUrl) => {
  if (!boundaryGeoJsonUrl) return []

  const res = await fetch(boundaryGeoJsonUrl)
  const boundaryGeoJson = await res.json()
  const coordinates = boundaryGeoJson?.features?.map(f => f.geometry?.coordinates).filter(Boolean)

  return calculateBoundingBoxFromGeometries(coordinates)
}

/**
 * @returns {Promise<Object|string>} the OS style, or the fallback style URL when
 * OS isn't configured (204) or the style can't be loaded
 */
export const getMapStyle = async () => {
  try {
    const response = await fetch(osMapStyleUrl)
    if (response.status === 200) return await response.json()
    if (response.status !== 204) console.warn('Could not load the OS map style, using the fallback', response.status)
  } catch (error) {
    console.warn('Could not load the OS map style, using the fallback', error.message)
  }
  return fallbackMapStyle
}

/**
 * MapLibre transformRequest: resolves root-relative OS proxy URLs against the
 * page's own origin, so they're same-origin whatever host the page is on.
 *
 * @param {string} url
 * @returns {{url: string}|undefined}
 */
export const resolveOsProxyUrl = (url) => {
  if (url.startsWith(osMapProxyPath)) return { url: new URL(url, window.location.origin).href }
}

export const createMapFromServerContext = async () => {
  const { containerId, geometries, mapType, mapTilesUrl, dataset, organisationEntity, boundaryGeoJsonUrl, authority } = window.serverContext
  const options = {
    containerId,
    data: geometries,
    boundaryGeoJsonUrl,
    interactive: mapType !== 'static',
    wktFormat: !mapTilesUrl,
    limitMaxZoom: mapType !== 'interactive',
    authority
  }

  if (mapTilesUrl) {
    options.vectorTiles = {
      url: mapTilesUrl,
      sourceLayer: dataset,
      filter: organisationTileFilter(organisationEntity, authority)
    }
  }

  options.style = await getMapStyle()

  if (options.boundaryGeoJsonUrl) {
    options.boundingBox = await generateBoundingBox(boundaryGeoJsonUrl).catch(() => [])
  }

  // Without a boundary, fit the map to the organisation's records, or to England
  if (mapTilesUrl && !options.boundingBox?.length) {
    const recordsUrl = `https://www.planning.data.gov.uk/entity.geojson?dataset=${dataset}&organisation_entity=${organisationEntity}&limit=500`
    const recordsBox = await generateBoundingBox(recordsUrl).catch(() => [])
    options.boundingBox = recordsBox.length ? recordsBox : englandBoundingBox
  }

  // if any of the required properties are missing, return null
  if (!options.containerId || (!options.data && !options.vectorTiles)) {
    console.log('Missing required properties (containerId, geometries) on window.serverContext', window.serverContext)
    return null
  }

  return new Map(options)
}

try {
  window.map = await createMapFromServerContext()
  window.map.map.on('error', err => {
    console.warn('map error', err)
  })
} catch (error) {
  console.error('Error creating map', error)
}
