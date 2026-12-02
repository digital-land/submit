import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import request from 'supertest'
import { CONSTANTS } from '../../src/middleware/common.middleware.js'
import * as v from 'valibot'
import { validateDatasetParam } from '../../src/middleware/routeParams.middleware.js'
import { OrganisationRouteParams } from '../../src/routes/schemas.js'
import { taskPath } from '../../src/utils/datasetTasks.js'

// Every page handler answers with the route it matched, so these tests exercise only the
// router-level checks in routes/organisations.js.
vi.mock('../../src/controllers/OrganisationsController.js', () => {
  const handler = (name) => (req, res) => res.status(200).json({ handler: name, params: req.params })
  return {
    default: Object.fromEntries([
      'organisationsMiddleware', 'datasetTaskListMiddleware', 'datasetOverviewMiddleware',
      'entityIssueDetailsMiddleware', 'entryIssueDetailsMiddleware', 'issueTableMiddleware',
      'getStartedMiddleware', 'overviewMiddleware', 'datasetDataviewMiddleware',
      'datasetEndpointIssueMiddleware', 'datasetFailedExpectationIssueMiddleware',
      'datasetFailedExpectationEntryMiddleware'
    ].map(name => [name, handler(name)]))
  }
})

vi.mock('../../src/utils/redisLoader.js', () => ({
  getOrganisationList: vi.fn().mockResolvedValue(null),
  getRedisClient: vi.fn().mockResolvedValue(null)
}))

const { default: organisations } = await import('../../src/routes/organisations.js')

const LPA = 'local-authority:TST'
const ENDPOINT = 'a'.repeat(64)
const RESOURCE = '1'.repeat(64)
const DATASETS = ['brownfield-land', 'conservation-area', 'tree']

function makeApp () {
  const app = express()
  app.use('/organisations', organisations)
  app.use((err, req, res, next) => res.status(err.statusCode || 500).json({ error: err.message }))
  return app
}

const encode = (value) => encodeURIComponent(value)

beforeEach(() => {
  vi.spyOn(CONSTANTS, 'availableDatasets').mockResolvedValue(DATASETS)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('organisations route params', () => {
  describe('generated task links reach their handler', () => {
    const tasks = [
      { dataset: 'brownfield-land', issue_type: 'invalid URI', issue_field: 'SiteplanURL' },
      { dataset: 'brownfield-land', issue_type: 'OSGB out of bounds of England', issue_field: 'GeoX,GeoY' },
      { dataset: 'conservation-area', issue_type: 'missing value', issue_field: 'name' },
      { dataset: 'conservation-area', issue_type: 'invalid geometry - not fixable', issue_field: 'geometry' },
      { dataset: 'tree', issue_type: 'unknown entity - missing reference', issue_field: 'entity' },
      { dataset: 'tree', issue_type: 'Unexpected geom type within GeometryCollection', issue_field: 'point' }
    ]

    it.each(tasks)('$dataset / $issue_type / $issue_field', async (task) => {
      const app = makeApp()
      const datasetLevel = taskPath({ lpa: LPA, ...task })
      const endpointLevel = taskPath({ lpa: LPA, endpoint: ENDPOINT, resourceId: RESOURCE, ...task })

      for (const [path, handler] of [
        [datasetLevel, 'issueTableMiddleware'],
        [`${datasetLevel}/entry`, 'entryIssueDetailsMiddleware'],
        [`${datasetLevel}/entity/1`, 'entityIssueDetailsMiddleware'],
        [endpointLevel, 'issueTableMiddleware'],
        [`${endpointLevel}/entry/1`, 'entryIssueDetailsMiddleware']
      ]) {
        const response = await request(app).get(path)
        expect(response.status, path).toBe(200)
        expect(response.body.handler).toBe(handler)
        expect(response.body.params.issue_type).toBe(task.issue_type)
        expect(response.body.params.issue_field).toBe(task.issue_field)
      }
    })

    it.each([
      `/organisations/${encode(LPA)}`,
      `/organisations/${encode(LPA)}/tree`,
      `/organisations/${encode(LPA)}/tree/overview`,
      `/organisations/${encode(LPA)}/tree/get-started`,
      `/organisations/${encode(LPA)}/tree/data/2`,
      `/organisations/${encode(LPA)}/tree/endpoint-error/${ENDPOINT}`,
      `/organisations/${encode(LPA)}/tree/expectation/out-of-bounds/entry`,
      '/organisations/national-park-authority%3AQ72617988/tree'
    ])('%s', async (path) => {
      expect((await request(makeApp()).get(path)).status).toBe(200)
    })
  })

  describe('malformed segments are rejected with 404', () => {
    const issuePage = (overrides = {}) => {
      const p = { lpa: LPA, dataset: 'tree', issue_type: 'missing value', issue_field: 'name', ...overrides }
      return `/organisations/${encode(p.lpa)}/${encode(p.dataset)}/${encode(p.issue_type)}/${encode(p.issue_field)}`
    }

    const payloads = [
      "x' OR '1'='1",
      'x<img src=x onerror=alert(1)>',
      'x</script><script>alert(1)</script>',
      'tree.json?sql=select 1#',
      'a/b',
      'a"b',
      'a;b'
    ]

    it.each(payloads)('issue_type %s', async (payload) => {
      expect((await request(makeApp()).get(issuePage({ issue_type: payload }))).status).toBe(404)
      expect((await request(makeApp()).get(`${issuePage({ issue_type: payload })}/entry`)).status).toBe(404)
      expect((await request(makeApp()).get(`${issuePage({ issue_type: payload })}/entity/1`)).status).toBe(404)
    })

    it.each(payloads)('issue_field %s', async (payload) => {
      expect((await request(makeApp()).get(issuePage({ issue_field: payload }))).status).toBe(404)
    })

    it.each([...payloads, 'Tree', 'not-a-dataset'])('dataset %s', async (payload) => {
      const app = makeApp()
      expect((await request(app).get(issuePage({ dataset: payload }))).status).toBe(404)
      expect((await request(app).get(`/organisations/${encode(LPA)}/${encode(payload)}`)).status).toBe(404)
      expect((await request(app).get(`/organisations/${encode(LPA)}/${encode(payload)}/overview`)).status).toBe(404)
      expect((await request(app).get(`/organisations/${encode(LPA)}/${encode(payload)}/expectation/out-of-bounds/entry`)).status).toBe(404)
    })

    it.each([...payloads, 'deadbeef', 'A'.repeat(64), 'a'.repeat(63)])('endpoint and resource %s', async (payload) => {
      const app = makeApp()
      const base = `/organisations/${encode(LPA)}/tree`
      expect((await request(app).get(`${base}/endpoint-error/${encode(payload)}`)).status).toBe(404)
      expect((await request(app).get(`${base}/endpoint/${encode(payload)}/resource/${RESOURCE}/missing%20value/name`)).status).toBe(404)
      expect((await request(app).get(`${base}/endpoint/${ENDPOINT}/resource/${encode(payload)}/missing%20value/name`)).status).toBe(404)
    })

    it.each([...payloads, 'local-authority', 'local-authority:'])('lpa %s', async (payload) => {
      const app = makeApp()
      expect((await request(app).get(`/organisations/${encode(payload)}`)).status).toBe(404)
      expect((await request(app).get(`/organisations/${encode(payload)}/tree`)).status).toBe(404)
    })
  })
})

describe('validateDatasetParam', () => {
  const run = async (value) => {
    const next = vi.fn()
    await validateDatasetParam({}, {}, next, value)
    return next
  }

  it('accepts a dataset that becomes available after start-up', async () => {
    CONSTANTS.availableDatasets.mockResolvedValueOnce(DATASETS)
    expect((await run('new-dataset')).mock.calls[0][0]?.statusCode).toBe(404)

    CONSTANTS.availableDatasets.mockResolvedValueOnce([...DATASETS, 'new-dataset'])
    expect((await run('new-dataset')).mock.calls[0]).toEqual([])
  })

  it('applies only the format check when the list cannot be loaded', async () => {
    CONSTANTS.availableDatasets.mockRejectedValueOnce(new Error('redis down'))
    expect((await run('tree')).mock.calls[0]).toEqual([])

    CONSTANTS.availableDatasets.mockRejectedValueOnce(new Error('redis down'))
    expect((await run("tree'--")).mock.calls[0][0]?.statusCode).toBe(404)
  })

  it('applies only the format check when the list is empty', async () => {
    CONSTANTS.availableDatasets.mockResolvedValueOnce([])
    expect((await run('tree')).mock.calls[0]).toEqual([])
  })
})

describe('OrganisationRouteParams', () => {
  it('match real values', () => {
    expect(v.is(OrganisationRouteParams.lpa, 'development-corporation:Q6670544')).toBe(true)
    expect(v.is(OrganisationRouteParams.lpa, 'government-organisation:D1342')).toBe(true)
    expect(v.is(OrganisationRouteParams.issue_field, 'SiteplanURL')).toBe(true)
    expect(v.is(OrganisationRouteParams.issue_field, 'GeoX,GeoY')).toBe(true)
    expect(v.is(OrganisationRouteParams.issue_type, 'invalid geometry - fixed')).toBe(true)
  })
})
