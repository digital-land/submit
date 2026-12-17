import { beforeEach, describe, expect, it, vi } from 'vitest'
import filesApi from '../../../src/services/filesApi.js'
import { fetchTaskResourcePage, scopeTaskResource } from '../../../src/middleware/taskResource.middleware.js'
import platformApi from '../../../src/services/platformApi.js'

vi.mock('../../../src/services/filesApi.js', () => ({ default: { fetchResourceIssues: vi.fn(), fetchEntityRows: vi.fn() } }))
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

  // rows[entity] is what fetchEntityRows returns for that entity
  const withRows = rows => filesApi.fetchEntityRows.mockImplementation(async ({ entity }) => rows[entity] ?? [])

  beforeEach(() => {
    vi.resetAllMocks()
    withRows({})
  })

  it('does nothing on pages without an endpoint', async () => {
    const req = { params: {} }
    const next = await load(req)
    expect(next).toHaveBeenCalledWith()
    expect(req).toEqual({ params: {} })
    expect(filesApi.fetchResourceIssues).not.toHaveBeenCalled()
  })

  it('loads values for the current page only, in numeric entry order', async () => {
    filesApi.fetchResourceIssues.mockResolvedValue([issue('3', 10), issue('1', 1), issue('2', 2), issue('', 3)])
    withRows({ 3: [{ entry_number: 9, fields: { name: 'Other row' } }, { entry_number: 10, fields: { name: 'C' } }] })
    const req = pageRequest(2)
    const next = await load(req)
    expect(filesApi.fetchResourceIssues).toHaveBeenCalledWith({ collection: 'tree-preservation-order', dataset: 'tree', resource: 'latest', issueType: 'missing value', field: 'name' })
    expect(filesApi.fetchEntityRows).toHaveBeenCalledTimes(1)
    expect(filesApi.fetchEntityRows).toHaveBeenCalledWith({ entity: '3', dataset: 'tree', resource: 'latest' })
    expect(next).toHaveBeenCalledWith()
    expect(req).toMatchObject({ recordCount: 3, issueCount: { count: 3 }, issues: [issue('3', 10)] })
    expect(req.issueEntities).toEqual([{ entity: '3', 'entry-number': 10, name: 'C' }])
  })

  it('keeps the same entity on different rows separate, and several issues on one row together', async () => {
    filesApi.fetchResourceIssues.mockResolvedValue([issue('1', 1), issue('1', 1), issue('1', 2)])
    withRows({ 1: [{ entry_number: 1, fields: { reference: 'R1', name: 'A' } }, { entry_number: 2, fields: { reference: 'R1 duplicate' } }] })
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

  it('shows the first row for an entity whose only issues have no entry number', async () => {
    filesApi.fetchResourceIssues.mockResolvedValue([issue('1', null), issue('1', 4), issue('2', null)])
    withRows({
      1: [{ entry_number: 4, fields: { name: 'A' } }],
      2: [{ entry_number: 7, fields: { name: 'B' } }, { entry_number: 8, fields: { name: 'B later' } }]
    })
    const req = pageRequest()
    await load(req)
    expect(req.recordCount).toBe(2)
    expect(req.issues).toHaveLength(3)
    expect(req.issueEntities).toEqual([{ entity: '1', 'entry-number': 4, name: 'A' }, { entity: '2', 'entry-number': 7, name: 'B' }])
  })

  it('still shows a row when the entity has no values for the resource', async () => {
    filesApi.fetchResourceIssues.mockResolvedValue([issue('1', 1), issue('2', null)])
    const req = pageRequest()
    await load(req)
    expect(req.issueEntities).toEqual([{ entity: '1', 'entry-number': 1 }, { entity: '2', 'entry-number': undefined }])
  })

  it('loads each entity on the page once', async () => {
    filesApi.fetchResourceIssues.mockResolvedValue([issue('1', 1), issue('1', 2), issue('2', 3)])
    await load(pageRequest(), 3)
    expect(filesApi.fetchEntityRows).toHaveBeenCalledTimes(2)
  })

  it('shows a row without its values when only some entities fail to load', async () => {
    filesApi.fetchResourceIssues.mockResolvedValue([issue('1', 1), issue('2', 2)])
    filesApi.fetchEntityRows.mockImplementation(async ({ entity }) => {
      if (entity === '1') throw new Error('timed out')
      return [{ entry_number: 2, fields: { name: 'B' } }]
    })
    const req = pageRequest()
    const next = await load(req)
    expect(next).toHaveBeenCalledWith()
    expect(req.issueEntities).toEqual([{ entity: '1', 'entry-number': 1 }, { entity: '2', 'entry-number': 2, name: 'B' }])
  })

  it('does not load values for a page past the end', async () => {
    filesApi.fetchResourceIssues.mockResolvedValue([issue('1', 1)])
    const req = pageRequest(2)
    const next = await load(req)
    expect(next).toHaveBeenCalledWith()
    expect(req).toMatchObject({ recordCount: 1, issueEntities: [], issues: [issue('1', 1)] })
    expect(filesApi.fetchEntityRows).not.toHaveBeenCalled()
  })

  it('fails clearly when the dataset has no collection', async () => {
    const req = { ...pageRequest(), dataset: {} }
    const next = await load(req)
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ message: 'Dataset tree has no collection' }))
    expect(filesApi.fetchResourceIssues).not.toHaveBeenCalled()
  })

  it.each(['fetchResourceIssues', 'fetchEntityRows'])('passes on a failure from %s', async method => {
    filesApi.fetchResourceIssues.mockResolvedValue([issue('1', 1)])
    const error = new Error('resource unavailable')
    filesApi[method].mockRejectedValue(error)
    expect(await load(pageRequest())).toHaveBeenCalledWith(error)
  })
})
