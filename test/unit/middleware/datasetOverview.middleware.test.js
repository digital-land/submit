/* eslint no-import-assign: 0 */
import { describe, it, expect, vi } from 'vitest'
import { fetchEntityCount, fetchExactEntityCount, prepareDatasetOverviewTemplateParams, setNoticesFromSourceKey } from '../../../src/middleware/datasetOverview.middleware.js'
import * as utils from '../../../src/utils/utils.js'
import datasette from '../../../src/services/datasette.js'

vi.mock('../../../src/services/platformApi.js', () => ({
  default: {
    fetchEntities: vi.fn()
  }
}))

describe('Dataset Overview Middleware', () => {
  const req = {
    params: {
      lpa: 'mock-lpa',
      dataset: 'mock-dataset'
    },
    dataset: {
      name: 'mock dataset',
      dataset: 'mock-dataset',
      collection: 'mock-collection'
    }
  }
  const res = {}

  describe('prepareDatasetOverviewTemplateParams', () => {
    it('should prepare template params for dataset overview', async () => {
      const reqWithResults = {
        ...req,
        orgInfo: { name: 'mock-org', entity: 'mock-entity' },
        datasetSpecification: { fields: [{ field: 'field1' }, { field: 'field2' }] },
        columnSummary: [{ mapping_field: 'field1', non_mapping_field: 'field3' }],
        entityCount: { entity_count: 10 },
        expectationOutOfBounds: [{ dataset: req.params.dataset, passed: 'False' }],
        sources: [
          { endpoint: 'endpoint1', endpoint_url: 'endpoint1', documentation_url: 'doc-url1', status: 200, endpoint_entry_date: '2024-02-01', latest_log_entry_date: 'LA1', resource_start_date: '2023-01-01' },
          { endpoint: 'endpoint2', endpoint_url: 'endpoint2', documentation_url: 'doc-url2', status: 404, exception: 'exception', endpoint_entry_date: '2023-01-01', latest_log_entry_date: 'LA2', resource_start_date: '2023-01-02' }
        ],
        tasks: { tasks: [{ reference: 'task-1', severity: 'error', details: { issue_type: 'missing value', field: 'name', count: 1 } }], count: 1 },
        notice: undefined,
        authority: ''
      }
      prepareDatasetOverviewTemplateParams(reqWithResults, res, () => {})
      expect(reqWithResults.templateParams).toEqual({
        downloadUrl: 'https://download.planning.data.gov.uk/mock-dataset.csv?organisation-entity=mock-entity&quality=',
        authority: '',
        showMap: false,
        organisation: { name: 'mock-org', entity: 'mock-entity' },
        dataset: reqWithResults.dataset,
        taskCount: 3, // 1 issue + 1 endpoint error + 1 failed 'out of bound' expectation
        stats: {
          numberOfRecords: 10,
          numberOfRecordsIsCapped: false,
          endpoints: [
            { name: 'Endpoint URL 0', endpoint: 'endpoint1', endpoint_url: 'endpoint1', documentation_url: 'doc-url1', error: undefined, lastAccessed: 'LA1', lastUpdated: '2023-01-01', entryDate: '2024-02-01' },
            { name: 'Endpoint URL 1', endpoint: 'endpoint2', endpoint_url: 'endpoint2', documentation_url: 'doc-url2', error: { code: 404, exception: 'exception' }, lastAccessed: 'LA2', lastUpdated: '2023-01-02', entryDate: '2023-01-01' }
          ]
        },
        notice: undefined
      })
    })

    it('should add a vector tile URL for geography datasets', () => {
      const reqWithResults = {
        ...req,
        dataset: { ...req.dataset, typology: 'geography' },
        orgInfo: { name: 'mock-org', entity: 'mock-entity' },
        entityCount: { entity_count: 10 },
        sources: [],
        authority: ''
      }
      prepareDatasetOverviewTemplateParams(reqWithResults, res, () => {})
      expect(reqWithResults.templateParams.showMap).toBe(true)
      expect(reqWithResults.templateParams.mapTilesUrl).toBe('https://tiles.planning.data.gov.uk/mock-dataset/{z}/{x}/{y}.pbf')
    })

    it('should flag a record count that hit the platform API cap', () => {
      const reqWithResults = {
        ...req,
        orgInfo: { name: 'mock-org', entity: 'mock-entity' },
        entityCount: { entity_count: 10000, count_is_capped: true },
        sources: [],
        authority: 'authoritative'
      }
      prepareDatasetOverviewTemplateParams(reqWithResults, res, () => {})
      expect(reqWithResults.templateParams.stats.numberOfRecords).toBe(10000)
      expect(reqWithResults.templateParams.stats.numberOfRecordsIsCapped).toBe(true)
    })
  })

  describe('entity counts from datasette', () => {
    const capped = { entity_count: 10000, count_is_capped: true }
    const countReq = (authority) => ({ ...req, orgInfo: { entity: 314 }, authority, entityCount: capped })

    it.each([
      ['authoritative', "AND quality = 'authoritative'"],
      ['some', "AND quality = 'some'"]
    ])('should only count %s records', async (authority, filter) => {
      const runQuery = vi.spyOn(datasette, 'runQuery').mockResolvedValueOnce({ formattedData: [{ entity_count: 5 }] })
      await fetchEntityCount(countReq(authority), res, vi.fn())
      expect(runQuery.mock.lastCall[0]).toContain(filter)
    })

    it('should count every quality when there is no authority', async () => {
      const runQuery = vi.spyOn(datasette, 'runQuery').mockResolvedValueOnce({ formattedData: [{ entity_count: 5 }] })
      await fetchEntityCount(countReq(''), res, vi.fn())
      expect(runQuery.mock.lastCall[0]).not.toContain('quality')
    })

    it('should replace a capped count with the exact one', async () => {
      vi.spyOn(datasette, 'runQuery').mockResolvedValueOnce({ formattedData: [{ entity_count: 10688 }] })
      const countedReq = countReq('authoritative')
      const next = vi.fn()
      await fetchExactEntityCount(countedReq, res, next)
      expect(countedReq.entityCount).toEqual({ entity_count: 10688 })
      expect(next).toHaveBeenCalledExactlyOnceWith()
    })

    it.each([
      ['fails', () => Promise.reject(new Error('datasette down'))],
      ['has a lower count', () => Promise.resolve({ formattedData: [{ entity_count: 0 }] })]
    ])('should keep the capped count when datasette %s', async (_, response) => {
      vi.spyOn(datasette, 'runQuery').mockImplementationOnce(response)
      const countedReq = countReq('authoritative')
      const next = vi.fn()
      await fetchExactEntityCount(countedReq, res, next)
      expect(countedReq.entityCount).toEqual(capped)
      expect(next).toHaveBeenCalledExactlyOnceWith()
    })
  })

  describe('setNoticesFromSourceKey', () => {
    vi.mock('../../../src/utils/utils.js', async (importOrigional) => {
      const actual = await importOrigional()

      return {
        ...actual,
        requiredDatasets: [
          {
            dataset: 'mock-dataset',
            deadline: '2022-03-31T14:30:00Z',
            noticePeriod: 2
          }
        ],
        getDeadlineHistory: vi.fn(() => ({
          deadlineDate: new Date('2022-03-31T14:30:00Z'),
          lastYearDeadline: new Date('2021-03-31T14:30:00Z'),
          twoYearsAgoDeadline: new Date('2020-03-31T14:30:00Z')
        }))
      }
    })

    it('should set notice for due dataset', () => {
      const reqWithDataset = {
        ...req,
        dataset: [
          {
            dataset: 'mock-dataset',
            start_date: '2020-11-01'
          }
        ]
      }

      vi.setSystemTime(new Date('2022-02-01T00:00:00Z'))

      setNoticesFromSourceKey('dataset')(reqWithDataset, res, () => {})

      expect(reqWithDataset.notice).toEqual({
        deadline: '31 March 2022',
        type: 'due'
      })
    })

    it('should set notice for overdue dataset', () => {
      const reqWithDataset = {
        ...req,
        dataset: [
          {
            dataset: 'mock-dataset',
            start_date: '2020-01-01'
          }
        ]
      }

      vi.setSystemTime(new Date('2021-11-01T00:00:00Z'))

      setNoticesFromSourceKey('dataset')(reqWithDataset, res, () => {})
      expect(reqWithDataset.notice).toEqual({
        deadline: '31 March 2022',
        type: 'overdue'
      })
    })

    it('should not set notice if deadline is not found', () => {
      const reqWithDataset = {
        params: {
          lpa: 'mock-lpa',
          dataset: 'unknown-dataset'
        },
        dataset: [
          {
            dataset: 'unknown-dataset',
            start_date: '2022-01-01'
          }
        ]
      }

      setNoticesFromSourceKey('dataset')(reqWithDataset, res, () => {})
      expect(reqWithDataset.notice).toBeUndefined()
    })

    it('should set notice for due dataset at notice period boundary', () => {
      const reqWithDataset = {
        ...req,
        dataset: [
          {
            dataset: 'mock-dataset',
            start_date: '2020-11-01'
          }
        ]
      }

      vi.setSystemTime(new Date('2022-02-01T15:30:00Z'))

      setNoticesFromSourceKey('dataset')(reqWithDataset, res, () => {})

      expect(reqWithDataset.notice).toEqual({
        deadline: '31 March 2022',
        type: 'due'
      })
    })

    it('should set notice for due dataset with notice period 1', () => {
      const reqWithDataset = {
        ...req,
        dataset: [
          {
            dataset: 'mock-dataset-2',
            start_date: '2020-11-01'
          }
        ]
      }

      utils.requiredDatasets = [
        {
          dataset: 'mock-dataset',
          deadline: '2022-03-27T14:30:00Z',
          noticePeriod: 1
        }
      ]

      vi.setSystemTime(new Date('2022-03-20T00:00:00Z'))

      setNoticesFromSourceKey('dataset')(reqWithDataset, res, () => {})

      expect(reqWithDataset.notice).toEqual({
        deadline: '31 March 2022',
        type: 'due'
      })
    })

    it('should not set notice for due dataset with notice period 0', () => {
      const reqWithDataset = {
        ...req,
        dataset: [
          {
            dataset: 'mock-dataset-3',
            start_date: '2020-11-01'
          }
        ]
      }

      utils.requiredDatasets = [
        {
          dataset: 'mock-dataset',
          deadline: '2022-03-31T14:30:00Z',
          noticePeriod: 0
        }
      ]

      vi.setSystemTime(new Date('2022-03-31T00:00:00Z'))

      setNoticesFromSourceKey('dataset')(reqWithDataset, res, () => {})

      expect(reqWithDataset.notice).toBeUndefined()
    })

    it('should handle missing source key gracefully', () => {
      const reqWithoutSource = {
        ...req
      }
      setNoticesFromSourceKey('foobar')(reqWithoutSource, res, () => {})
      expect(reqWithoutSource.notice).toBeUndefined()
    })
  })
})
