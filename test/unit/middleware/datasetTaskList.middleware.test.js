import * as v from 'valibot'
import * as S from '../../../src/routes/schemas.js'
import { beforeEach, describe, it, vi, expect } from 'vitest'
import { prepareDatasetTaskListTemplateParams, prepareTasks, entityOutOfBoundsMessage, fetchTaskEntryCounts } from '../../../src/middleware/datasetTaskList.middleware.js'
import performanceDbApi from '../../../src/services/performanceDbApi.js'
import datasette from '../../../src/services/datasette.js'

vi.mock('../../../src/services/performanceDbApi.js')
vi.mock('../../../src/services/datasette.js')

describe('datasetTaskList.middleware.js', () => {
  describe('prepareDatasetTaskListTemplateParams', () => {
    it('sets the correct template params on the request object', async () => {
      const req = {
        orgInfo: { name: 'Example Organisation', organisation: 'ORG' },
        dataset: { dataset: 'example-dataset', name: 'Example Dataset', collection: 'collection 1' },
        authority: 'authoritative',
        taskList: [
          {
            title: { text: 'task message goes here' },
            href: '/foo/bar',
            status: { tag: { classes: 'some-class', text: 'Needs improving' } }
          }]
      }
      const res = { render: vi.fn() }
      const next = vi.fn()

      prepareDatasetTaskListTemplateParams(req, res, next)
      v.parse(S.OrgDatasetTaskList, req.templateParams)

      const templateParams = {
        taskList: req.taskList,
        organisation: { name: 'Example Organisation', organisation: 'ORG' },
        dataset: { dataset: 'example-dataset', name: 'Example Dataset', collection: 'collection 1' },
        authority: 'authoritative'
      }
      v.parse(S.OrgDatasetTaskList, templateParams)

      expect(req.templateParams).toEqual(templateParams)
    })
  })

  describe('fetchTaskEntryCounts', () => {
    beforeEach(() => vi.clearAllMocks())

    const task = (resource, endpoint) => ({ resource, endpoint, details: { issue_type: 'missing value', field: 'name', count: 1 } })
    const sources = [
      { endpoint: 'e1', resource: 'aa1', status: 200 },
      { endpoint: 'e2', resource: 'bb2', status: 200 },
      { endpoint: 'e3', resource: "x' OR '1'='1", status: 200 }
    ]

    it('looks up only the resources of current tasks, once each, in one query', async () => {
      datasette.runQuery.mockResolvedValue({ formattedData: [{ resource: 'aa1', entry_count: 10 }, { resource: 'bb2', entry_count: 20 }] })
      const req = {
        params: { dataset: 'tree' },
        sources,
        tasks: { tasks: [task('aa1', 'e1'), task('aa1', 'e1'), task('bb2', 'e2'), task('cc3', 'e1')] }
      }
      const next = vi.fn()

      await fetchTaskEntryCounts(req, {}, next)

      expect(datasette.runQuery).toHaveBeenCalledTimes(1)
      expect(datasette.runQuery).toHaveBeenCalledWith(
        "SELECT resource, entry_count FROM dataset_resource WHERE resource IN ('aa1', 'bb2')",
        'tree'
      )
      expect(req.taskEntryCounts).toEqual([{ resource: 'aa1', entry_count: 10 }, { resource: 'bb2', entry_count: 20 }])
      expect(next).toHaveBeenCalledWith()
    })

    it('leaves out a resource that is not a hash', async () => {
      const req = { params: { dataset: 'tree' }, sources, tasks: { tasks: [task("x' OR '1'='1", 'e3')] } }
      const next = vi.fn()

      await fetchTaskEntryCounts(req, {}, next)

      expect(datasette.runQuery).not.toHaveBeenCalled()
      expect(next).toHaveBeenCalledWith()
    })

    it('makes no query when there are no tasks', async () => {
      const req = { params: { dataset: 'tree' }, sources, tasks: { tasks: [] } }
      const next = vi.fn()

      await fetchTaskEntryCounts(req, {}, next)

      expect(datasette.runQuery).not.toHaveBeenCalled()
      expect(req.taskEntryCounts).toBeUndefined()
      expect(next).toHaveBeenCalledWith()
    })

    it('makes no query when the data is not authoritative', async () => {
      const req = { params: { dataset: 'tree' }, authority: 'some', sources, tasks: { tasks: [task('aa1', 'e1')] } }
      const next = vi.fn()

      await fetchTaskEntryCounts(req, {}, next)

      expect(datasette.runQuery).not.toHaveBeenCalled()
      expect(next).toHaveBeenCalledWith()
    })

    it('passes a failed query to the error handler', async () => {
      const error = new Error('timeout')
      datasette.runQuery.mockRejectedValue(error)
      const req = { params: { dataset: 'tree' }, sources, tasks: { tasks: [task('aa1', 'e1')] } }
      const next = vi.fn()

      await fetchTaskEntryCounts(req, {}, next)

      expect(next).toHaveBeenCalledWith(error)
    })
  })

  describe('prepareTasks', () => {
    it('groups matching issues by endpoint, newest first, with only affected endpoints shown', () => {
      const req = {
        parsedParams: { lpa: 'local-authority:TST', dataset: 'tree' },
        sources: [
          { endpoint: 'older', endpoint_url: 'https://example.com/older.csv', resource: 'r1', status: 200, endpoint_entry_date: '2025-01-01' },
          { endpoint: 'healthy', endpoint_url: 'https://example.com/healthy.csv', resource: 'r2', status: 200, endpoint_entry_date: '2026-01-01' },
          { endpoint: 'newer', endpoint_url: 'https://example.com/newer.csv', resource: 'r3', status: 200, endpoint_entry_date: '2026-02-01' },
          { endpoint: 'broken', endpoint_url: 'https://example.com/broken.csv', status: 403, endpoint_entry_date: '2026-03-01' }
        ],
        taskEntryCounts: [{ resource: 'r1', entry_count: 10 }, { resource: 'r3', entry_count: 20 }],
        tasks: {
          tasks: [
            { endpoint: 'older', resource: 'r1', details: { issue_type: 'missing value', field: 'name', count: 1 } },
            { endpoint: 'newer', resource: 'r3', details: { issue_type: 'missing value', field: 'name', count: 2 } },
            { endpoint: 'older', resource: 'superseded', details: { issue_type: 'missing value', field: 'name', count: 100 } }
          ]
        }
      }
      prepareTasks(req, {}, vi.fn())
      expect(req.taskList).toHaveLength(3)
      expect(req.endpointTaskLists.map(group => group.endpoint)).toEqual(['broken', 'newer', 'older'])
      expect(req.endpointTaskLists.map(group => group.endpointNumber)).toEqual([4, 3, 1])
      expect(req.endpointTaskLists[1].taskList[0].href).toContain('/endpoint/newer/resource/r3/missing%20value/name')
      expect(req.endpointTaskLists[0].taskList[0].href).toContain('/endpoint-error/broken')
      expect(performanceDbApi.getTaskMessage).toHaveBeenCalledWith(expect.objectContaining({ rowCount: 20, num_issues: 2 }))
    })
    it.each(['error', 'critical'])('prepares the task list with %s issues', async (severity) => {
      const req = {
        parsedParams: {
          lpa: 'some-lpa',
          dataset: 'some-dataset'
        },
        sources: [],
        entities: ['entity1', 'entity2'],
        taskEntryCounts: [{ resource: 'r1', entry_count: 2 }],
        tasks: {
          tasks: [
            { resource: 'r1', details: { field: 'field1', issue_type: 'issue-type1', count: 1 }, severity },
            { resource: 'r1', details: { field: 'field2', issue_type: 'issue-type2', count: 1 }, severity }
          ],
          count: 2
        }
      }

      const res = {
        status: vi.fn()
      }

      const next = vi.fn()

      prepareTasks(req, res, next)

      expect(performanceDbApi.getTaskMessage).toHaveBeenCalledWith({
        issue_type: 'issue-type1',
        num_issues: 1,
        rowCount: 2,
        field: 'field1',
        dataset: 'some-dataset'
      })

      expect(performanceDbApi.getTaskMessage).toHaveBeenCalledWith({
        issue_type: 'issue-type2',
        num_issues: 1,
        rowCount: 2,
        field: 'field2',
        dataset: 'some-dataset'
      })

      expect(req.taskList).toEqual([
        {
          title: {
            text: undefined
          },
          href: '/organisations/some-lpa/some-dataset/issue-type1/field1',
          status: {
            tag: {
              classes: 'govuk-tag--yellow',
              text: 'Needs improving'
            }
          }
        },
        {
          title: {
            text: undefined
          },
          href: '/organisations/some-lpa/some-dataset/issue-type2/field2',
          status: {
            tag: {
              classes: 'govuk-tag--yellow',
              text: 'Needs improving'
            }
          }
        }
      ])

      expect(next).toHaveBeenCalledTimes(1)
    })

    it('uses the entry count of the task\'s resource when no source matches it', async () => {
      const req = {
        parsedParams: {
          lpa: 'some-lpa',
          dataset: 'some-dataset'
        },
        sources: [],
        entities: [],
        taskEntryCounts: [{ resource: 'r1', entry_count: 10 }],
        tasks: {
          tasks: [{ resource: 'r1', details: { field: 'field1', issue_type: 'reference values are not unique', count: 1 }, severity: 'error' }],
          count: 1
        }
      }

      const res = {
        status: vi.fn()
      }

      const next = vi.fn()

      prepareTasks(req, res, next)

      expect(performanceDbApi.getTaskMessage).toHaveBeenCalledWith({
        issue_type: 'reference values are not unique',
        num_issues: 1,
        rowCount: 10,
        field: 'field1',
        dataset: 'some-dataset'
      })

      expect(req.taskList).toEqual([
        {
          title: {
            text: undefined
          },
          href: encodeURI('/organisations/some-lpa/some-dataset/reference values are not unique/field1'),
          status: {
            tag: {
              classes: 'govuk-tag--yellow',
              text: 'Needs improving'
            }
          }
        }
      ])

      expect(next).toHaveBeenCalledTimes(1)
    })

    it('handles empty issue counts gracefully', async () => {
      const req = {
        parsedParams: {
          lpa: 'some-lpa',
          dataset: 'some-dataset'
        },
        sources: [],
        entities: ['entity1'],
        tasks: { tasks: [], count: 0 }
      }

      const res = { status: vi.fn() }
      const next = vi.fn()

      prepareTasks(req, res, next)

      expect(req.taskList).toEqual([]) // No tasks should be created

      expect(next).toHaveBeenCalledTimes(1)
    })

    it('handles errors from performanceDbApi gracefully', async () => {
      // Simulating error in performanceDbApi.getTaskMessage
      vi.spyOn(performanceDbApi, 'getTaskMessage').mockImplementation(() => {
        throw new Error('Error generating task message')
      })

      const req = {
        parsedParams: {
          lpa: 'some-lpa',
          dataset: 'some-dataset'
        },
        entities: ['entity1'],
        sources: [],
        tasks: {
          tasks: [{ details: { field: 'field1', issue_type: 'issue-type1', count: 1 }, severity: 'error' }],
          count: 1
        }
      }

      const res = { status: vi.fn() }
      const next = vi.fn()

      prepareTasks(req, res, next)

      expect(req.taskList).toEqual([
        {
          title: { text: '1 issue of type issue-type1' }, // Or some default text if error is handled that way
          href: '/organisations/some-lpa/some-dataset/issue-type1/field1',
          status: { tag: { classes: 'govuk-tag--yellow', text: 'Needs improving' } }
        }
      ])

      expect(next).toHaveBeenCalledTimes(1)
    })

    it('handles invalid issue types', async () => {
      const req = {
        parsedParams: {
          lpa: 'some-lpa',
          dataset: 'some-dataset'
        },
        entities: ['entity1'],
        sources: [],
        tasks: {
          tasks: [{ details: { field: 'field1', issue_type: '', count: 1 }, severity: 'error' }],
          count: 1
        }
      }

      const res = { status: vi.fn() }
      const next = vi.fn()

      prepareTasks(req, res, next)

      expect(req.taskList).toEqual([])

      expect(next).toHaveBeenCalledTimes(1)
    })

    it('handles missing field param in issues', async () => {
      const req = {
        parsedParams: {
          lpa: 'some-lpa',
          dataset: 'some-dataset'
        },
        entities: ['entity1'],
        sources: [],
        tasks: {
          tasks: [{ details: { issue_type: 'issue-type1', count: 1 }, severity: 'error' }],
          count: 1
        }
      }

      const res = { status: vi.fn() }
      const next = vi.fn()

      prepareTasks(req, res, next)

      expect(req.taskList).toEqual([]) // No task created due to missing field

      expect(next).toHaveBeenCalledTimes(1)
    })

    it('adds tasks for failed "out of bounds" expectations', async () => {
      const req = {
        parsedParams: {
          lpa: 'some-lpa',
          dataset: 'some-dataset'
        },
        entities: ['entity1'],
        sources: [],
        tasks: {
          tasks: [{ details: { issue_type: 'issue-type1', count: 1 }, severity: 'error' }],
          count: 1
        },
        expectationOutOfBounds: [
          { dataset: 'some-dataset', passed: 'False', details: { actual: 3, expected: 0 } }
        ]
      }

      const res = { status: vi.fn() }
      const next = vi.fn()

      prepareTasks(req, res, next)

      expect(req.taskList.length).toBe(1)
      const { href, status: { tag: { text } } } = req.taskList[0]
      expect(href).toMatch('/organisations/some-lpa/some-dataset/expectation/out-of-bounds')
      expect(text).toBe('Needs improving')

      expect(next).toHaveBeenCalledTimes(1)
    })
  })
})

describe('entityOutOfBoundsMessage()', () => {
  it('handles not configured dataset', () => {
    expect(entityOutOfBoundsMessage('new-dataset', 1)).toBe('You have 1 entity outside of your boundary')
    expect(entityOutOfBoundsMessage('new-dataset', 9)).toBe('You have 9 entities outside of your boundary')
  })
  it('correctly displays configured dataset', () => {
    expect(entityOutOfBoundsMessage('article-4-direction', 2)).toBe('You have 2 article 4 directions outside of your boundary')
    expect(entityOutOfBoundsMessage('article-4-direction-area', 2)).toBe('You have 2 article 4 direction areas outside of your boundary')
    expect(entityOutOfBoundsMessage('brownfield-land', 2)).toBe('You have 2 brownfield land sites outside of your boundary')
    expect(entityOutOfBoundsMessage('conservation-area', 2)).toBe('You have 2 conservation areas outside of your boundary')
    expect(entityOutOfBoundsMessage('conservation-area-document', 2)).toBe('You have 2 conservation areas outside of your boundary')
    expect(entityOutOfBoundsMessage('tree-preservation-order', 2)).toBe('You have 2 tree preservation orders outside of your boundary')
    expect(entityOutOfBoundsMessage('tree-preservation-zone', 2)).toBe('You have 2 tree preservation zones outside of your boundary')
    expect(entityOutOfBoundsMessage('tree', 2)).toBe('You have 2 trees outside of your boundary')
    expect(entityOutOfBoundsMessage('listed-building-outline', 2)).toBe('You have 2 listed building outlines outside of your boundary')
  })
  it('Handles missing count', () => {
    expect(entityOutOfBoundsMessage('conservation-area', undefined)).toBe('You have conservation areas outside of your boundary')
    expect(entityOutOfBoundsMessage('new-dataset', undefined)).toBe('You have entities outside of your boundary')
  })
})
