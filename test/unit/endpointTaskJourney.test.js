import { beforeEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import request from 'supertest'
import { JSDOM } from 'jsdom'
import organisations from '../../src/routes/organisations.js'
import { setupNunjucks } from '../../src/serverSetup/nunjucks.js'
import datasette from '../../src/services/datasette.js'
import platformApi from '../../src/services/platformApi.js'
import filesApi from '../../src/services/filesApi.js'
import config from '../../config/index.js'

vi.mock('../../src/services/datasette.js', () => ({ default: { runQuery: vi.fn().mockResolvedValue({ formattedData: [] }) } }))
vi.mock('../../src/services/platformApi.js', () => ({ default: { fetchTasks: vi.fn(), fetchEntities: vi.fn(), fetchAllEntities: vi.fn() } }))
vi.mock('../../src/services/filesApi.js', () => ({ default: { fetchResourceIssues: vi.fn(), fetchResourceFacts: vi.fn() } }))
vi.mock('../../src/utils/redisLoader.js', () => ({
  getOrganisationList: vi.fn().mockResolvedValue([{ organisation: 'local-authority:TST' }]),
  getRedisClient: vi.fn().mockResolvedValue(null)
}))

const root = '/organisations/local-authority%3ATST/tree'
// endpoint and resource ids are sha256 hex digests
const [EA, EB, EH] = ['a', 'b', 'c'].map(c => c.repeat(64))
const [RA, RB, RC] = ['1', '2', '3'].map(c => c.repeat(64))
const scoped = `${root}/endpoint/${EA}/resource/${RA}/missing%20value/name`
const sources = [
  { endpoint: EB, resource: RB, endpoint_url: 'https://example.com/b.csv', endpoint_entry_date: '2026-03-01', status: 200 },
  { endpoint: EA, resource: RA, endpoint_url: 'https://example.com/a.csv', endpoint_entry_date: '2026-01-01', status: 200 },
  { endpoint: EH, resource: RC, endpoint_url: 'https://example.com/healthy.csv', endpoint_entry_date: '2026-02-01', status: 200 }
]

const entryNumbers = Array.from({ length: config.tablePageLength + 1 }, (_, i) => i + 1)

function app () {
  const app = express()
  setupNunjucks({ app, datasetNameMapping: new Map() })
  app.use('/organisations', organisations)
  app.use((err, req, res, next) => res.status(err.statusCode || 500).send(err.message))
  return app
}

beforeEach(() => {
  vi.clearAllMocks()
  platformApi.fetchEntities.mockResolvedValue({ formattedData: [{ entity: 1 }], data: { count: 2 } })
  platformApi.fetchAllEntities.mockResolvedValue({ formattedData: [] })
  platformApi.fetchTasks.mockResolvedValue({
    formattedData: {
      tasks: sources.slice(0, 2).map(source => ({
        organisation: 'local-authority:TST',
        'entry-date': source.endpoint === EA ? '2026-10-07' : '2026-10-01',
        dataset: 'tree',
        endpoint: source.endpoint,
        resource: source.resource,
        details: { issue_type: 'missing value', field: 'name', count: 2 }
      })),
      count: 2
    }
  })
  datasette.runQuery.mockImplementation(async sql => {
    let rows = []
    if (sql.includes('FROM organisation') || sql.includes('from organisation WHERE')) {
      rows = [{ name: 'Test Council', organisation: 'local-authority:TST', entity: 100, statistical_geography: 'E12345678' }]
    } else if (sql.includes('FROM dataset WHERE')) {
      rows = [{ dataset: 'tree', name: 'Tree', collection: 'tree' }]
    } else if (sql.includes('SELECT DISTINCT')) {
      rows = sources.map(source => ({ ...source, dataset: 'tree', entry_count: 2 }))
    } else if (sql.includes('WITH RankedEndpoints')) {
      rows = sources
    } else if (sql.includes('FROM dataset_resource') || sql.includes('SELECT entry_count FROM dataset_resource')) {
      rows = [{ resource: RA, entry_count: 2 }]
    } else if (sql.includes('count(*) AS count') || sql.includes('COUNT(*) as count')) {
      rows = [{ count: 2 }]
    } else if (sql.includes('from issue i')) {
      rows = [{ entity: '', entry_number: 1, line_number: 2, field: 'reference', issue_type: 'missing value', message: 'Enter a reference', value: '' }]
    } else if (sql.includes('from dataset_field')) {
      rows = ['reference', 'name', 'description', 'point'].map(field => ({ field }))
    }
    return { formattedData: rows }
  })
  filesApi.fetchResourceIssues.mockResolvedValue(entryNumbers.map(i => ({ entity: `${i}`, entry_number: i, field: 'name', issue_type: 'missing value', message: 'Enter a name', value: '' })))
  filesApi.fetchResourceFacts.mockImplementation(async ({ resource, rows }) => {
    // The same entity exists in both endpoints, with different supplied values.
    const label = resource === RA ? 'Endpoint A' : 'Endpoint B'
    const facts = rows.flatMap(row => [
      { ...row, field: 'reference', value: `${label} reference ${row.entity}` },
      { ...row, field: 'name', value: 'Processed name' },
      { ...row, field: 'description', value: `${label} description ${row.entity}` },
      { ...row, field: 'point', value: resource === RA ? 'POINT (-1 52)' : 'POINT (-2 53)' }
    ])
    return { facts, entryCount: entryNumbers.length }
  })
})

describe('endpoint task journey', () => {
  it('renders distinct task lists and unique accessible task IDs for affected endpoints only', async () => {
    const response = await request(app()).get(root)
    expect(response.status, response.text).toBe(200)
    const document = new JSDOM(response.text).window.document
    const lists = document.querySelectorAll('.govuk-task-list')
    expect(lists).toHaveLength(2)
    expect(lists[0].querySelector('a').getAttribute('href')).toContain(`/endpoint/${EB}/resource/${RB}/`)
    expect(lists[1].querySelector('a').getAttribute('href')).toBe(scoped)
    expect(response.text).not.toContain('healthy.csv')
    const endpointHeadings = [...document.querySelectorAll('h2[id^="endpoint-heading-"]')]
    expect(endpointHeadings.map(heading => heading.textContent.trim())).toEqual(['Endpoint 3', 'Endpoint 1'])
    const ids = [...document.querySelectorAll('.govuk-task-list [id]')].map(element => element.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(document.querySelector('.app-c-dataset-navigation__notification-badge').textContent).toContain('2')
  })

  it('keeps the resource in table pagination, record links and the detail back link', async () => {
    const agent = request(app())
    const response = await agent.get(scoped)
    expect(response.status, response.text).toBe(200)
    expect(response.text).toContain('Endpoint A description 1')
    expect(response.text).toContain('These issues were present when data was collected from this endpoint on 7 October 2026.')
    expect(response.text).not.toContain('Endpoint B')
    expect(response.text).toContain('POINT (-1 52)')
    expect(response.text).not.toContain('POINT (-2 53)')
    const document = new JSDOM(response.text).window.document
    const next = document.querySelector('.govuk-pagination__next a').getAttribute('href')
    expect(document.querySelector('.app-inset-text__value').textContent).toBe('')
    expect(document.querySelector('table').textContent).not.toContain('Processed name')
    expect(next).toBe(`${scoped}/2`)
    const second = await agent.get(next)
    expect(second.status, second.text).toBe(200)
    const last = config.tablePageLength + 1
    expect(second.text).toContain(`Endpoint A description ${last}`)
    // links carry on from the previous page, and open the record they were on
    const recordLink = new JSDOM(second.text).window.document.querySelector('table a').getAttribute('href')
    expect(recordLink).toBe(`${scoped}/entity/${last}`)
    const lastDetail = await agent.get(recordLink)
    expect(lastDetail.status, lastDetail.text).toBe(200)
    expect(lastDetail.text).toContain(`Endpoint A description ${last}`)
    expect((await agent.get(`${scoped}/3`)).status).toBe(404)
    expect((await agent.get(`${scoped}/entity/${last + 1}`)).status).toBe(404)
    const detail = await agent.get(`${scoped}/entity/2`)
    expect(detail.status, detail.text).toBe(200)
    expect(detail.text).toContain('Endpoint A description 2')
    expect(detail.text).toContain('on 7 October 2026.')
    expect(detail.text).toContain(`href="${scoped}"`)
    expect(detail.text).toContain('https://example.com/a.csv')
  })

  it.each([false, true])('uses full-width issue context only when a map is displayed: %s', async hasMap => {
    const fetchFacts = filesApi.fetchResourceFacts.getMockImplementation()
    filesApi.fetchResourceFacts.mockImplementation(async (...args) => {
      const result = await fetchFacts(...args)
      if (!hasMap) result.facts = result.facts.filter(fact => fact.field !== 'point')
      return result
    })
    const response = await request(app()).get(scoped)
    expect(response.status, response.text).toBe(200)
    const document = new JSDOM(response.text).window.document
    const context = document.querySelector('.govuk-error-summary').parentElement
    expect(context.className).toBe(hasMap ? 'govuk-grid-column-full' : 'govuk-grid-column-two-thirds')
    expect(context.querySelector('a[href="https://example.com/a.csv"]')).not.toBeNull()
    expect(!!document.querySelector('#map')).toBe(hasMap)
  })

  it('shows an error page when the resource files cannot be loaded', async () => {
    filesApi.fetchResourceFacts.mockRejectedValue(new Error('timed out'))
    expect((await request(app()).get(scoped)).status).toBe(500)
    filesApi.fetchResourceIssues.mockRejectedValue(new Error('403'))
    expect((await request(app()).get(`${scoped}/entity/1`)).status).toBe(500)
  })

  it('redirects to the entry page when no issue has an entity', async () => {
    filesApi.fetchResourceIssues.mockResolvedValue([{ entity: '', entry_number: 1, field: 'name', issue_type: 'missing value' }])
    const response = await request(app()).get(scoped)
    expect(response.status).toBe(302)
    expect(response.headers.location).toBe(`${scoped}/entry`)
    expect(filesApi.fetchResourceFacts).not.toHaveBeenCalled()
  })

  it('retains endpoint context when redirecting to an entry-level issue', async () => {
    const url = `${root}/endpoint/${EA}/resource/${RA}/missing%20value/reference`
    const agent = request(app())
    const redirect = await agent.get(url)
    expect(redirect.status).toBe(302)
    expect(redirect.headers.location).toBe(`${url}/entry`)
    const response = await agent.get(redirect.headers.location)
    expect(response.status, response.text).toBe(200)
    expect(response.text).toContain('https://example.com/a.csv')
    expect(response.text).not.toContain('https://example.com/b.csv')
    expect(response.text).toContain(`${url}/entry/2`)
  })

  it('does not link a non-http(s) endpoint URL on the entry page', async () => {
    const endpointA = sources.find(source => source.endpoint === EA)
    const originalUrl = endpointA.endpoint_url
    endpointA.endpoint_url = 'javascript:alert(1)'
    try {
      const response = await request(app()).get(`${root}/endpoint/${EA}/resource/${RA}/missing%20value/reference/entry`)
      expect(response.status, response.text).toBe(200)
      const document = new JSDOM(response.text).window.document
      expect(document.querySelector('a[href^="javascript:"]')).toBeNull()
      expect(document.body.textContent).toContain('javascript:alert(1)')
    } finally {
      endpointA.endpoint_url = originalUrl
    }
  })

  it('returns 404 for an unknown endpoint, mismatched resource or superseded resource', async () => {
    const agent = request(app())
    expect((await agent.get(scoped.replace(`/endpoint/${EA}/`, `/endpoint/${'f'.repeat(64)}/`))).status).toBe(404)
    expect((await agent.get(scoped.replace(`/resource/${RA}/`, `/resource/${RB}/`))).status).toBe(404)
    expect((await agent.get(scoped.replace(`/resource/${RA}/`, `/resource/${'9'.repeat(64)}/`))).status).toBe(404)
  })
})
