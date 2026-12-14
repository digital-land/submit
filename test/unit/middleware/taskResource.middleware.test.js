import { beforeEach, describe, expect, it, vi } from 'vitest'
import filesApi from '../../../src/services/filesApi.js'
import { fetchTaskResourcePage, scopeTaskResource } from '../../../src/middleware/taskResource.middleware.js'
import platformApi from '../../../src/services/platformApi.js'

vi.mock('../../../src/services/filesApi.js', () => ({ default: { fetchResourceIssues: vi.fn(), fetchResourceFacts: vi.fn() } }))
vi.mock('../../../src/services/platformApi.js', () => ({ default: { fetchTasks: vi.fn() } }))

const request = () => ({
  params: { endpoint: 'a', resourceId: 'latest', dataset: 'tree', issue_type: 'missing value', issue_field: 'name' },
  sources: [{ endpoint: 'a', resource: 'latest', endpoint_url: 'https://example.com/a.csv' }],
  resources: [{ resource: 'other' }, { resource: 'latest', entry_count: 10 }]
})

describe('endpoint task resources', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    platformApi.fetchTasks.mockResolvedValue({ formattedData: { tasks: [] } })
  })

  it.each(['2026-10-07', '', undefined, 'invalid'])('uses only the matching task date: %s', async date => {
    const req = request()
    req.params.lpa = 'local-authority:TST'
    const task = { organisation: req.params.lpa, dataset: 'tree', endpoint: 'a', resource: 'latest', details: { issue_type: 'missing value', field: 'name' }, 'entry-date': date }
    platformApi.fetchTasks.mockResolvedValue({
      formattedData: {
        tasks: [
          ...[{ endpoint: 'other' }, { resource: 'old' }, { dataset: 'other' }, { organisation: 'other' }, { details: { issue_type: 'invalid date', field: 'name' } }, { details: { issue_type: 'missing value', field: 'reference' } }].map(overrides => ({ ...task, ...overrides, 'entry-date': '2026-01-01' })),
          task
        ]
      }
    })
    const next = vi.fn()
    await scopeTaskResource(req, {}, next)
    expect(req.taskEntryDate).toBe(date === '2026-10-07' ? date : undefined)
    expect(next).toHaveBeenCalledWith()
  })

  it('keeps the page available when the task API fails and skips unscoped pages', async () => {
    const req = request()
    platformApi.fetchTasks.mockRejectedValue(new Error('Unavailable'))
    const next = vi.fn()
    await scopeTaskResource(req, {}, next)
    expect(req.taskEntryDate).toBeUndefined()
    expect(next).toHaveBeenCalledWith()
    await scopeTaskResource({ params: {} }, {}, next)
    expect(platformApi.fetchTasks).toHaveBeenCalledTimes(1)
  })

  it('leaves existing unscoped links working', () => {
    const req = { params: {} }
    const next = vi.fn()
    scopeTaskResource(req, {}, next)
    expect(next).toHaveBeenCalledWith()
    expect(req.resources).toBeUndefined()
  })
})

describe('fetchTaskResourcePage', () => {
  const pageRequest = (pageNumber = 1) => ({
    ...request(),
    dataset: { collection: 'tree-preservation-order' },
    taskSource: { resource: 'latest' },
    parsedParams: { pageNumber }
  })
  const issue = (entity, entryNumber) => ({ entity, entry_number: entryNumber, issue_type: 'missing value', field: 'name' })
  const load = async (req, pageLength = 2) => {
    const next = vi.fn()
    await fetchTaskResourcePage(pageLength)(req, {}, next)
    return next
  }

  beforeEach(() => {
    vi.resetAllMocks()
    filesApi.fetchResourceFacts.mockResolvedValue({ facts: [], entryCount: 9 })
  })

  it('does nothing on pages without an endpoint', async () => {
    const req = { params: {} }
    const next = await load(req)
    expect(next).toHaveBeenCalledWith()
    expect(req).toEqual({ params: {} })
    expect(filesApi.fetchResourceIssues).not.toHaveBeenCalled()
  })

  it('loads facts for the current page only, in numeric entry order', async () => {
    filesApi.fetchResourceIssues.mockResolvedValue([issue('c', 10), issue('a', 1), issue('b', 2), issue('', 3)])
    const req = pageRequest(2)
    const next = await load(req)
    const file = { collection: 'tree-preservation-order', dataset: 'tree', resource: 'latest' }
    expect(filesApi.fetchResourceIssues).toHaveBeenCalledWith({ ...file, issueType: 'missing value', field: 'name' })
    expect(filesApi.fetchResourceFacts).toHaveBeenCalledWith({ ...file, rows: [expect.objectContaining({ entity: 'c', entry_number: 10 })] })
    expect(next).toHaveBeenCalledWith()
    expect(req).toMatchObject({ recordCount: 3, issueCount: { count: 3 }, taskEntryCount: 9, issues: [issue('c', 10)] })
    expect(req.issueEntities).toEqual([{ entity: 'c', 'entry-number': 10 }])
  })

  it('keeps the same entity on different rows separate, and several issues on one row together', async () => {
    filesApi.fetchResourceIssues.mockResolvedValue([issue('1', 1), issue('1', 1), issue('1', 2)])
    filesApi.fetchResourceFacts.mockResolvedValue({
      facts: [
        { entity: '1', entry_number: 1, field: 'reference', value: 'R1' },
        { entity: '1', entry_number: 1, field: 'name', value: 'A' },
        { entity: '1', entry_number: 2, field: 'reference', value: 'R1 duplicate' }
      ],
      entryCount: 2
    })
    const req = pageRequest()
    await load(req)
    expect(req.recordCount).toBe(2)
    expect(req.issueCount.count).toBe(3)
    expect(req.issues).toHaveLength(3)
    expect(req.issueEntities).toEqual([
      { entity: '1', 'entry-number': 1, reference: 'R1', name: 'A' },
      { entity: '1', 'entry-number': 2, reference: 'R1 duplicate' }
    ])
  })

  it('matches an issue with no entry number by entity', async () => {
    filesApi.fetchResourceIssues.mockResolvedValue([issue('1', null), issue('1', 4), issue('2', null)])
    filesApi.fetchResourceFacts.mockResolvedValue({ facts: [{ entity: '2', entry_number: 7, field: 'name', value: 'B' }], entryCount: 2 })
    const req = pageRequest()
    await load(req)
    expect(req.recordCount).toBe(2)
    expect(req.issues).toHaveLength(3)
    expect(req.issueEntities).toEqual([{ entity: '1', 'entry-number': 4 }, { entity: '2', 'entry-number': undefined, name: 'B' }])
  })

  it('does not load facts for a page past the end', async () => {
    filesApi.fetchResourceIssues.mockResolvedValue([issue('1', 1)])
    const req = pageRequest(2)
    const next = await load(req)
    expect(next).toHaveBeenCalledWith()
    expect(req).toMatchObject({ recordCount: 1, issueEntities: [], issues: [issue('1', 1)] })
    expect(filesApi.fetchResourceFacts).not.toHaveBeenCalled()
  })

  it.each(['fetchResourceIssues', 'fetchResourceFacts'])('passes on a failure from %s', async method => {
    filesApi.fetchResourceIssues.mockResolvedValue([issue('1', 1)])
    const error = new Error('resource unavailable')
    filesApi[method].mockRejectedValue(error)
    expect(await load(pageRequest())).toHaveBeenCalledWith(error)
  })
})
