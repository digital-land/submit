import { createServer } from 'node:http'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Sentry from '@sentry/node'
import config from '../../../config/index.js'
import filesApi from '../../../src/services/filesApi.js'
import { getCachedJson, setCachedJson } from '../../../src/utils/redisLoader.js'
import logger from '../../../src/utils/logger.js'

vi.mock('@sentry/node', () => ({ metrics: { count: vi.fn() } }))
vi.mock('../../../src/utils/redisLoader.js', () => ({ getCachedJson: vi.fn(), setCachedJson: vi.fn() }))
vi.mock('../../../src/utils/logger.js', () => ({ default: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }))

const file = { collection: 'tree-preservation-order', dataset: 'tree', resource: 'abc' }
const issueParams = { ...file, issueType: 'missing value', field: 'name' }
const issuesCsv = `dataset,resource,line-number,entry-number,field,entity,issue-type,value,message
tree,abc,3,2,name,10,missing value,"a, ""quoted""
value",Enter a name
tree,abc,4,3,name,,missing value,,
tree,abc,5,,name,11,missing value,,
tree,abc,6,5,name,12,invalid date,,
tree,abc,7,6,reference,13,missing value,,
`
const factsCsv = `end-date,entity,entry-date,entry-number,fact,field,priority,reference-entity,resource,start-date,value
,10,,1,f1,name,2,,abc,,First
,10,,2,f2,name,2,,abc,,Second
,10,,2,f3,reference,2,,abc,,R2
,11,,3,f4,name,2,,abc,,Third
`

const provenance = {
  entity: 10,
  dataset: 'tree',
  facts: [
    { fact: 'f1', field: 'name', value: 'First' },
    { fact: 'f2', field: 'name', value: 'Second' },
    { fact: 'f3', field: 'reference', value: 'R2' },
    { fact: 'f4', field: 'geometry' },
    { fact: 'f5', field: 'name', value: 'Other resource' }
  ],
  statements: [
    { fact: 'f2', resource: 'abc', 'entry-number': 2 },
    { fact: 'f3', resource: 'abc', 'entry-number': 2 },
    { fact: 'f4', resource: 'abc', 'entry-number': 2 },
    { fact: 'f1', resource: 'abc', 'entry-number': 1 },
    { fact: 'f5', resource: 'old', 'entry-number': 1 },
    { fact: 'missing', resource: 'abc', 'entry-number': 3 }
  ]
}
const entityParams = { entity: '10', dataset: 'tree', resource: 'abc' }

describe('filesApi', () => {
  const originalUrl = config.filesUrl
  let server
  let respond
  let requestedUrl

  beforeAll(async () => {
    server = createServer((req, res) => {
      requestedUrl = req.url
      respond(res)
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    config.filesUrl = `http://127.0.0.1:${server.address().port}`
  })

  afterAll(async () => {
    config.filesUrl = originalUrl
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })

  beforeEach(() => vi.clearAllMocks())
  afterEach(() => vi.restoreAllMocks())

  it('keeps issues of the requested type and field, including those with no entity', async () => {
    respond = res => res.end(issuesCsv)
    const issues = await filesApi.fetchResourceIssues(issueParams)
    expect(requestedUrl).toBe('/tree-preservation-order-collection/issue/tree/abc.csv')
    const shared = { issue_type: 'missing value', field: 'name' }
    expect(issues).toEqual([
      { ...shared, entity: '10', entry_number: 2, line_number: 3, value: 'a, "quoted"\nvalue', message: 'Enter a name' },
      { ...shared, entity: '', entry_number: 3, line_number: 4, value: '', message: '' },
      { ...shared, entity: '11', entry_number: null, line_number: 5, value: '', message: '' }
    ])
    expect(setCachedJson).toHaveBeenCalledWith(expect.stringContaining('"abc","missing value","name"'), issues, expect.any(String), 3600)
  })

  it('uses cached issues without downloading the file', async () => {
    const cached = [{ entity: '1' }]
    getCachedJson.mockResolvedValueOnce(cached)
    respond = vi.fn()
    expect(await filesApi.fetchResourceIssues(issueParams)).toBe(cached)
    expect(respond).not.toHaveBeenCalled()
  })

  it('keeps facts for the requested rows and counts every row', async () => {
    respond = res => res.end(factsCsv)
    const result = await filesApi.fetchResourceFacts({ ...file, rows: [{ entity: '10', entry_number: 2 }] })
    expect(requestedUrl).toBe('/tree-preservation-order-collection/transformed/tree/abc.csv')
    expect(result).toEqual({
      facts: [
        { entity: '10', entry_number: 2, field: 'name', value: 'Second' },
        { entity: '10', entry_number: 2, field: 'reference', value: 'R2' }
      ],
      entryCount: 3
    })
  })

  it('keeps every row for an entity when there is no entry number', async () => {
    respond = res => res.end(factsCsv)
    const { facts } = await filesApi.fetchResourceFacts({ ...file, rows: [{ entity: '10', entry_number: null }] })
    expect(facts.map(fact => fact.value)).toEqual(['First', 'Second', 'R2'])
  })

  it('keeps every fact when no rows are given', async () => {
    respond = res => res.end(factsCsv)
    const { facts, entryCount } = await filesApi.fetchResourceFacts(file)
    expect(facts.map(fact => fact.value)).toEqual(['First', 'Second', 'R2', 'Third'])
    expect(entryCount).toBe(3)
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('warns when downloading a large file', async () => {
    const size = 6 * 1024 * 1024
    // only the header matters, so don't send the whole body
    respond = res => {
      res.writeHead(200, { 'content-length': size })
      res.write(factsCsv, () => res.destroy())
    }
    await expect(filesApi.fetchResourceFacts(file)).rejects.toThrow()
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('large file'), size: String(size) }))
  })

  it('keeps the rows an entity is on in the resource, in entry order', async () => {
    respond = res => res.end(JSON.stringify(provenance))
    const rows = await filesApi.fetchEntityRows(entityParams)
    expect(requestedUrl).toBe('/entity-provenance/10.json')
    expect(rows).toEqual([
      { entry_number: 1, fields: { name: 'First' } },
      { entry_number: 2, fields: { name: 'Second', reference: 'R2', geometry: '' } }
    ])
    expect(setCachedJson).toHaveBeenCalledWith(expect.stringContaining('"10","abc"'), rows, expect.any(String), 3600)
  })

  it('takes the entry date from the statements, as provenance has no entry-date fact', async () => {
    const statements = provenance.statements.map(s => ({ ...s, 'entry-date': `2026-01-0${s['entry-number']}` }))
    respond = res => res.end(JSON.stringify({ ...provenance, statements }))
    const rows = await filesApi.fetchEntityRows(entityParams)
    expect(rows.map(row => row.fields['entry-date'])).toEqual(['2026-01-01', '2026-01-02'])
  })

  it('uses cached entity rows without downloading the file', async () => {
    const cached = [{ entry_number: 1, fields: {} }]
    getCachedJson.mockResolvedValueOnce(cached)
    respond = vi.fn()
    expect(await filesApi.fetchEntityRows(entityParams)).toBe(cached)
    expect(respond).not.toHaveBeenCalled()
  })

  it('returns no rows when the entity has no provenance file', async () => {
    respond = res => res.writeHead(403).end('denied')
    expect(await filesApi.fetchEntityRows(entityParams)).toEqual([])
    expect(logger.warn).not.toHaveBeenCalled()
    expect(setCachedJson).not.toHaveBeenCalled()
  })

  it('rejects provenance for an entity in another dataset', async () => {
    respond = res => res.end(JSON.stringify({ ...provenance, dataset: 'conservation-area' }))
    await expect(filesApi.fetchEntityRows(entityParams)).rejects.toThrow('Entity 10 is in conservation-area, not tree')
  })

  it.each(['', '../1', '1/2', '1?x', '1.json'])('makes no request for entity %j', async entity => {
    respond = vi.fn(res => res.end('{}'))
    await expect(filesApi.fetchEntityRows({ ...entityParams, entity })).rejects.toThrow('Invalid file path segment')
    expect(respond).not.toHaveBeenCalled()
  })

  it.each([
    ['fails', res => res.writeHead(500).end('error'), '500'],
    ['never responds', () => {}, 'timed out']
  ])('rejects when the provenance request %s', async (_, response, message) => {
    const timeout = AbortSignal.timeout.bind(AbortSignal)
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => timeout(100))
    respond = response
    await expect(filesApi.fetchEntityRows(entityParams)).rejects.toThrow(message)
    expect(setCachedJson).not.toHaveBeenCalled()
    expect(Sentry.metrics.count).toHaveBeenCalledWith('files_api_errors', 1, { attributes: { kind: 'entity-provenance', status: expect.any(String) } })
  })

  it('reads a non-numeric entry number as no entry number', async () => {
    respond = res => res.end('dataset,resource,line-number,entry-number,field,entity,issue-type,value,message\ntree,abc,x,2a,name,10,missing value,,\n')
    const [issue] = await filesApi.fetchResourceIssues(issueParams)
    expect(issue).toMatchObject({ entry_number: null, line_number: null })
  })

  it.each(['..', '../other', 'a/b', 'a?b', 'a#b', 'a%2Fb', 'a\\b', '//example.com', 'a\n', ''])('makes no request when part of the path is %j', async value => {
    respond = vi.fn(res => res.end(factsCsv))
    for (const part of ['collection', 'dataset', 'resource']) {
      // an empty collection still leaves a harmless '-collection' folder name
      if (part === 'collection' && value === '') continue
      await expect(filesApi.fetchResourceFacts({ ...file, [part]: value, rows: [] })).rejects.toThrow('Invalid file path segment')
      await expect(filesApi.fetchResourceIssues({ ...issueParams, [part]: value })).rejects.toThrow('Invalid file path segment')
    }
    expect(respond).not.toHaveBeenCalled()
  })

  it.each([
    ['the file is missing', res => res.writeHead(403).end('denied'), '403'],
    ['the connection drops partway', res => {
      res.writeHead(200, { 'content-length': 10000 })
      res.write(issuesCsv, () => res.destroy())
    }, 'aborted']
  ])('rejects and caches nothing when %s', async (_, response, message) => {
    respond = response
    await expect(filesApi.fetchResourceIssues(issueParams)).rejects.toThrow(message)
    expect(setCachedJson).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledTimes(1)
    expect(Sentry.metrics.count).toHaveBeenCalledWith('files_api_errors', 1, { attributes: { kind: 'issue', status: expect.any(String) } })
  })

  it.each([
    ['never starts', () => {}],
    ['stalls partway', res => res.write(issuesCsv)]
  ])('times out when the download %s', async (_, response) => {
    const timeout = AbortSignal.timeout.bind(AbortSignal)
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => timeout(100))
    respond = response
    await expect(filesApi.fetchResourceIssues(issueParams)).rejects.toThrow('timed out')
    expect(setCachedJson).not.toHaveBeenCalled()
  })
})
