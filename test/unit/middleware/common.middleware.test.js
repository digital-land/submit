import { describe, it, expect, vi, beforeEach } from 'vitest'
import { filterOutEntitiesWithoutIssues, createPaginationTemplateParams, addDatabaseFieldToSpecification, replaceUnderscoreInSpecification, pullOutDatasetSpecification, extractJsonFieldFromEntities, replaceUnderscoreInEntities, setDefaultParams, getUniqueDatasetFieldsFromSpecification, show404IfPageNumberNotInRange, removeIssuesThatHaveBeenFixed, addFieldMappingsToIssue, getSetDataRange, getErrorSummaryItems, getSetBaseSubPath, prepareIssueDetailsTemplateParams, preventIndexing, getIssueSpecification, fetchEntities, prepareAuthority, fetchTasksFromPlatformApi } from '../../../src/middleware/common.middleware'
import logger from '../../../src/utils/logger'
import datasette from '../../../src/services/datasette.js'
import performanceDbApi from '../../../src/services/performanceDbApi.js'
import platformApi from '../../../src/services/platformApi.js'
import { isValiError } from 'valibot'
vi.mock('../../../src/utils/redisLoader.js', async () => {
  const actual = await vi.importActual('../../../src/utils/redisLoader.js')
  return {
    ...actual,
    getOrganisationList: vi.fn()
  }
})

vi.mock('../../../src/services/performanceDbApi.js')

vi.mock('../../../src/services/platformApi.js', () => ({
  default: {
    fetchEntities: vi.fn(),
    fetchAllEntities: vi.fn(),
    fetchTasks: vi.fn()
  }
}))

vi.mock('../../../src/services/datasette.js', () => ({
  default: {
    runQuery: vi.fn()
  }
}))

describe('show404IfPageNumberNotInRange middleware', () => {
  const dataRange = {
    maxPageNumber: 3, minRow: 0, maxRow: 0, totalRows: 0, pageLength: 2, offset: 0
  }

  it('should not throw an error when the page number is within the range', () => {
    const req = {
      parsedParams: { pageNumber: 1 },
      dataRange
    }
    const res = {}
    const next = vi.fn()
    show404IfPageNumberNotInRange(req, res, next)
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('should throw a 404 error when the page number is greater than the max page number', () => {
    const req = {
      parsedParams: { pageNumber: dataRange.maxPageNumber + 1 },
      dataRange
    }
    const res = {}
    const next = vi.fn((err) => {
      expect(err instanceof Error).toBe(true)
      expect(err.statusCode).toBe(404)
      expect(err.message).toBe('page number 4 not in range [1, 3]')
    })
    show404IfPageNumberNotInRange(req, res, next)
  })

  it('should throw a 404 error when the page number is less than 1', () => {
    const req = {
      parsedParams: { pageNumber: 0 },
      dataRange
    }
    const res = {}
    const next = vi.fn((err) => {
      expect(err instanceof Error).toBe(true)
      expect(err.statusCode).toBe(404)
      expect(err.message).toBe('page number 0 not in range [1, 3]')
    })
    show404IfPageNumberNotInRange(req, res, next)
  })

  it('should throw an error when dataRange is undefined', () => {
    const req = {
      parsedParams: { pageNumber: 1 },
      dataRange: undefined
    }
    const res = {}
    const next = vi.fn()
    try { show404IfPageNumberNotInRange(req, res, next) } catch (error) {
      expect(isValiError(error)).toBe(true)
    }
    expect(next).not.toHaveBeenCalled()
  })

  it('should throw an error when dataRange.maxPageNumber is non numeric', () => {
    const req = {
      parsedParams: { pageNumber: 1 },
      dataRange: {
        maxPageNumber: 'abc'
      }
    }
    const res = {}
    const next = vi.fn()
    try { show404IfPageNumberNotInRange(req, res, next) } catch (error) {
      expect(isValiError(error)).toBe(true)
    }
    expect(next).not.toHaveBeenCalled()
  })

  it('should throw an error when dataRange.maxPageNumber is undefined', () => {
    const req = {
      parsedParams: { pageNumber: 1 },
      dataRange: {
        maxPageNumber: undefined
      }
    }
    const res = {}
    const next = vi.fn()
    try { show404IfPageNumberNotInRange(req, res, next) } catch (error) {
      expect(isValiError(error)).toBe(true)
    }
    expect(next).not.toHaveBeenCalled()
  })
})

describe('createPaginationTemplateParams', () => {
  it('creates pagination object with correct parameters', () => {
    const req = {
      resultsCount: 100,
      baseSubpath: '/api/results',
      params: { pageNumber: 2 },
      parsedParams: { pageNumber: 2 },
      dataRange: {
        maxPageNumber: 10
      }
    }
    const res = {}
    const next = vi.fn()

    createPaginationTemplateParams(req, res, next)

    expect(req.pagination).toEqual({
      previous: { href: '/api/results/1' },
      next: { href: '/api/results/3' },
      items: [
        { type: 'number', number: 1, href: '/api/results/1', current: false },
        { type: 'number', number: 2, href: '/api/results/2', current: true },
        { type: 'number', number: 3, href: '/api/results/3', current: false },
        { type: 'ellipsis', ellipsis: true, href: '#' },
        { type: 'number', number: 10, href: '/api/results/10', current: false }
      ]
    })
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('handles invalid page numbers (negative)', () => {
    const dataRange = {
      maxPageNumber: 1, minRow: 0, maxRow: 0, totalRows: 0, pageLength: 2, offset: 0
    }
    const req = {
      resultsCount: 100,
      urlSubPath: '/api/results/',
      dataRange,
      params: { pageNumber: -1 },
      parsedParams: { pageNumber: -1 }
    }
    const res = {}
    const next = vi.fn()
    createPaginationTemplateParams(req, res, next)
    expect(next).toHaveBeenCalledOnce()
    expect(next).toHaveBeenCalledWith(new Error('Invalid page number'))
  })

  it('handles invalid page numbers (non-numeric)', () => {
    const req = {
      resultsCount: 100,
      urlSubPath: '/api/results/',
      paginationPageLength: 10,
      params: { pageNumber: 'abc' },
      parsedParams: { pageNumber: 'abc' },
      dataRange: {
        maxPageNumber: 10
      }
    }
    const res = {}
    const next = vi.fn()

    createPaginationTemplateParams(req, res, next)
    expect(next).toHaveBeenCalledOnce()
    expect(next).toHaveBeenCalledWith(new Error('Invalid page number'))
  })

  it('handles zero total results', () => {
    const req = {
      resultsCount: 0,
      urlSubPath: '/api/results/',
      params: { pageNumber: 1 },
      parsedParams: { pageNumber: 1 },
      dataRange: {
        maxPageNumber: 1
      }
    }
    const res = {}
    const next = vi.fn()

    createPaginationTemplateParams(req, res, next)

    expect(req.pagination).toBeUndefined()
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('handles page number beyond available pages', () => {
    const req = {
      resultsCount: 50,
      baseSubpath: '/api/results',
      params: { pageNumber: 6 },
      parsedParams: { pageNumber: 6 },
      dataRange: {
        minRow: 1,
        maxRow: 1,
        totalRows: 1,
        maxPageNumber: 5
      }
    }
    const res = {}
    const next = vi.fn()

    createPaginationTemplateParams(req, res, next)

    expect(req.pagination).toEqual({
      previous: { href: '/api/results/5' },
      items: [
        { type: 'number', number: 1, href: '/api/results/1', current: false },
        { type: 'number', number: 2, href: '/api/results/2', current: false },
        { type: 'number', number: 3, href: '/api/results/3', current: false },
        { type: 'number', number: 4, href: '/api/results/4', current: false },
        { type: 'number', number: 5, href: '/api/results/5', current: false }
      ]
    })
    expect(next).toHaveBeenCalledTimes(1)
  })
})

describe('replaceUnderscoreInSpecification', () => {
  it('replaces underscore with hyphen in specification datasetFields', () => {
    const req = {
      specification: {
        fields: [
          { datasetField: 'dataset_field' },
          { datasetField: 'data_set_field' }
        ]
      }
    }
    const res = {}
    const next = vi.fn()

    replaceUnderscoreInSpecification(req, res, next)

    expect(req.specification.fields).toHaveLength(2)
    expect(req.specification.fields).toEqual([
      { datasetField: 'dataset-field' },
      { datasetField: 'data-set-field' }
    ])
  })

  it('calls next function', () => {
    const req = {
      specification: {
        fields: [
          { datasetField: 'dataset_field' },
          { datasetField: 'data_set_field' }
        ]
      }
    }
    const res = {}
    const next = vi.fn()

    replaceUnderscoreInSpecification(req, res, next)
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('handles entities with no underscore in keys', () => {
    const req = {
      specification: {
        fields: [
          { datasetField: 'datasetField' }
        ]
      }
    }
    const res = {}
    const next = vi.fn()

    replaceUnderscoreInSpecification(req, res, next)
    expect(req.specification.fields).toHaveLength(1)
    expect(req.specification.fields[0]).toEqual({ datasetField: 'datasetField' })
  })
})

describe('addDatabaseFieldToSpecification', () => {
  it('adds database field to specification fields', () => {
    const req = {
      specification: {
        fields: [
          { field: 'name' },
          { field: 'address' }
        ]
      },
      fieldMappings: [
        { field: 'name', replacement_field: 'full_name' },
        { field: 'address', replacement_field: 'physical_address' }
      ]
    }
    const res = {}
    const next = vi.fn()

    addDatabaseFieldToSpecification(req, res, next)
    expect(req.specification.fields).toHaveLength(2)
    expect(req.specification.fields[0]).toEqual({
      field: 'name',
      datasetField: 'full_name'
    })
    expect(req.specification.fields[1]).toEqual({
      field: 'address',
      datasetField: 'physical_address'
    })
  })

  it('handles special case for GeoX and GeoY fields', () => {
    const req = {
      specification: {
        fields: [
          { field: 'GeoX' },
          { field: 'GeoY' }
        ]
      },
      fieldMappings: []
    }
    const res = {}
    const next = vi.fn()

    addDatabaseFieldToSpecification(req, res, next)
    expect(req.specification.fields).toHaveLength(2)
    expect(req.specification.fields[0]).toEqual({
      field: 'GeoX',
      datasetField: 'point'
    })
    expect(req.specification.fields[1]).toEqual({
      field: 'GeoY',
      datasetField: 'point'
    })
  })

  it('handles single GeoX field without GeoY', () => {
    const req = {
      specification: {
        fields: [
          { field: 'GeoX' }
        ]
      },
      fieldMappings: []
    }
    const res = {}
    const next = vi.fn()

    addDatabaseFieldToSpecification(req, res, next)
    expect(req.specification.fields).toHaveLength(1)
    expect(req.specification.fields[0]).toEqual({
      field: 'GeoX',
      datasetField: 'point'
    })
  })

  it('handles single GeoY field without GeoX', () => {
    const req = {
      specification: {
        fields: [
          { field: 'GeoY' }
        ]
      },
      fieldMappings: []
    }
    const res = {}
    const next = vi.fn()

    addDatabaseFieldToSpecification(req, res, next)
    expect(req.specification.fields).toHaveLength(1)
    expect(req.specification.fields[0]).toEqual({
      field: 'GeoY',
      datasetField: 'point'
    })
  })

  it('handles invalid coordinate values', () => {
    const req = {
      specification: {
        fields: [
          { field: 'GeoX', invalid: true },
          { field: 'GeoY', invalid: true }
        ]
      },
      fieldMappings: []
    }
    const res = {}
    const next = vi.fn()

    addDatabaseFieldToSpecification(req, res, next)
    expect(req.specification.fields).toHaveLength(2)
    expect(req.specification.fields[0]).toEqual({
      field: 'GeoX',
      datasetField: 'point',
      invalid: true
    })
    expect(req.specification.fields[1]).toEqual({
      field: 'GeoY',
      datasetField: 'point',
      invalid: true
    })
  })

  it('handles fields with no matching field mapping', () => {
    const req = {
      specification: {
        fields: [
          { field: 'unknownField' }
        ]
      },
      fieldMappings: []
    }
    const res = {}
    const next = vi.fn()

    addDatabaseFieldToSpecification(req, res, next)
    expect(req.specification.fields).toHaveLength(1)
    expect(req.specification.fields[0]).toEqual({
      field: 'unknownField',
      datasetField: 'unknownField'
    })
  })

  it('calls next function', () => {
    const req = {
      specification: {
        fields: [
          { field: 'name' }
        ]
      },
      fieldMappings: [
        { field: 'name', replacement_field: 'full_name' }
      ]
    }
    const res = {}
    const next = vi.fn()

    addDatabaseFieldToSpecification(req, res, next)
    expect(next).toHaveBeenCalledTimes(1)
  })
})

describe('getUniqueDatasetFieldsFromSpecification', () => {
  it('gets unique dataset fields from specification', () => {
    const req = {
      specification: {
        fields: [
          { field: 'foo', datasetField: 'foo_field' },
          { field: 'bar', datasetField: 'bar_field' },
          { field: 'baz', datasetField: 'foo_field' } // duplicate
        ]
      }
    }
    const res = {}
    const next = vi.fn()

    getUniqueDatasetFieldsFromSpecification(req, res, next)

    expect(req.uniqueDatasetFields).toEqual(['foo_field', 'bar_field'])
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('returns an empty array when specification.fields is empty', () => {
    const req = {
      specification: {
        fields: []
      }
    }
    const res = {}
    const next = vi.fn()

    getUniqueDatasetFieldsFromSpecification(req, res, next)

    expect(req.uniqueDatasetFields).toEqual([])
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('throws an error when specification is not provided', () => {
    const req = {}
    const res = {}
    const next = vi.fn()

    expect(() => getUniqueDatasetFieldsFromSpecification(req, res, next)).toThrowError('specification is required')
  })
})

describe('pullOutDatasetSpecification', () => {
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

  it('extracts the dataset specification and updates the req object', () => {
    const reqWithSpecification = {
      ...req,
      specification: {
        json: JSON.stringify([
          { dataset: 'mock-dataset', foo: 'bar' }
        ])
      }
    }
    pullOutDatasetSpecification(reqWithSpecification, res, () => {})
    expect(reqWithSpecification.specification).toEqual({ dataset: 'mock-dataset', foo: 'bar' })
  })

  it('calls next with an error if JSON in specification is invalid', () => {
    const reqWithInvalidSpecification = {
      ...req,
      specification: {
        json: 'Invalid JSON'
      }
    }
    const next = vi.fn()
    pullOutDatasetSpecification(reqWithInvalidSpecification, res, next)
    expect(next).toHaveBeenCalledTimes(1)
    expect(next).toHaveBeenCalledWith(expect.any(Error))
  })

  it('calls next without error if dataset specification is missing', () => {
    const reqWithoutSpecification = {
      ...req
    }
    const next = vi.fn()
    pullOutDatasetSpecification(reqWithoutSpecification, res, next)
    expect(next).toHaveBeenCalledTimes(1)
    expect(next).toHaveBeenCalledWith()
  })

  it('falls back gracefully if dataset specification is an empty array', () => {
    const reqWithEmptySpecification = {
      ...req,
      specification: {
        json: JSON.stringify([])
      }
    }
    const next = vi.fn()
    pullOutDatasetSpecification(reqWithEmptySpecification, res, next)
    expect(next).toHaveBeenCalledTimes(1)
    expect(next).toHaveBeenCalledWith()
    expect(reqWithEmptySpecification.specification).toBeNull()
  })
})

describe('extractJsonFieldFromEntities', () => {
  it('removes json field from entities and adds its contents to the entity', () => {
    const req = {
      entities: [
        { id: 1, json: '{"foo": "bar"}' },
        { id: 2, json: '{"baz": "qux"}' }
      ]
    }
    const res = {}
    const next = vi.fn()

    extractJsonFieldFromEntities(req, res, next)

    expect(req.entities).toHaveLength(2)
    expect(req.entities[0]).toEqual({ id: 1, foo: 'bar' })
    expect(req.entities[1]).toEqual({ id: 2, baz: 'qux' })
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('handles entities with no json field', () => {
    const req = {
      entities: [
        { id: 1, foo: 'bar' },
        { id: 2, baz: 'qux' }
      ]
    }
    const res = {}
    const next = vi.fn()

    extractJsonFieldFromEntities(req, res, next)

    expect(req.entities).toHaveLength(2)
    expect(req.entities[0]).toEqual({ id: 1, foo: 'bar' })
    expect(req.entities[1]).toEqual({ id: 2, baz: 'qux' })
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('handles entities with empty json field', () => {
    const req = {
      entities: [
        { id: 1, json: '' },
        { id: 2, json: '{}' }
      ]
    }
    const res = {}
    const next = vi.fn()

    extractJsonFieldFromEntities(req, res, next)

    expect(req.entities).toHaveLength(2)
    expect(req.entities[0]).toEqual({ id: 1, json: '' })
    expect(req.entities[1]).toEqual({ id: 2 })
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('handles JSON parsing errors by setting the json field to undefined', () => {
    const req = {
      entities: [
        { id: 1, json: '{"foo": "bar"' } // invalid JSON
      ]
    }
    const res = {}
    const next = vi.fn()
    const loggerWarnSpy = vi.spyOn(logger, 'warn')

    extractJsonFieldFromEntities(req, res, next)

    expect(loggerWarnSpy).toHaveBeenCalledTimes(1)
    expect(req.entities).toHaveLength(1)
    expect(req.entities[0]).toEqual({ id: 1, json: undefined })
    expect(next).toHaveBeenCalledTimes(1)
  })
})

describe('replaceUnderscoreInEntities', () => {
  it('replaces underscores with hyphens in entity keys', () => {
    const req = {
      entities: [
        { foo_bar: 'baz', hello_world: 'qux' },
        { foo_baz: 'qux', hello_universe: 'xyz' }
      ]
    }
    const res = {}
    const next = vi.fn()

    replaceUnderscoreInEntities(req, res, next)

    expect(req.entities).toHaveLength(2)
    expect(req.entities[0]).toEqual({ 'foo-bar': 'baz', 'hello-world': 'qux' })
    expect(req.entities[1]).toEqual({ 'foo-baz': 'qux', 'hello-universe': 'xyz' })
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('handles entities with no underscore-containing keys', () => {
    const req = {
      entities: [
        { foo: 'bar', baz: 'qux' },
        { xyz: 'abc', def: 'ghi' }
      ]
    }
    const res = {}
    const next = vi.fn()

    replaceUnderscoreInEntities(req, res, next)

    expect(req.entities).toHaveLength(2)
    expect(req.entities[0]).toEqual({ foo: 'bar', baz: 'qux' })
    expect(req.entities[1]).toEqual({ xyz: 'abc', def: 'ghi' })
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('handles empty entities array', () => {
    const req = {
      entities: []
    }
    const res = {}
    const next = vi.fn()

    replaceUnderscoreInEntities(req, res, next)

    expect(req.entities).toHaveLength(0)
    expect(next).toHaveBeenCalledTimes(1)
  })
})

describe('setDefaultParams', () => {
  it('overrides req.params with values from req.parsedParams', () => {
    const req = {
      params: { pageNumber: 1, pageSize: 10 },
      parsedParams: { pageNumber: 2, sortOrder: 'asc' }
    }
    const res = {}
    const next = vi.fn()

    setDefaultParams(req, res, next)

    expect(req.params).toEqual({ pageNumber: 2, pageSize: 10, sortOrder: 'asc' })
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('does not modify req.params if req.parsedParams is empty', () => {
    const req = {
      params: { pageNumber: 1, pageSize: 10 },
      parsedParams: {}
    }
    const res = {}
    const next = vi.fn()

    setDefaultParams(req, res, next)

    expect(req.params).toEqual({ pageNumber: 1, pageSize: 10 })
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('handles null or undefined req.parsedParams', () => {
    const req = {
      params: { pageNumber: 1 },
      parsedParams: null
    }
    const res = {}
    const next = vi.fn()

    setDefaultParams(req, res, next)

    expect(req.params).toEqual({ pageNumber: 1 })
    expect(next).toHaveBeenCalledTimes(1)
  })
})

describe('removeIssuesThatHaveBeenFixed', () => {
  const mockDatasetteQuery = (moreRecentEntityFieldsFacts) => {
    datasette.runQuery.mockImplementation((query, dataset) => {
      let formattedData = []
      moreRecentEntityFieldsFacts.forEach(([entity, field, resource]) => {
        if (query.includes(entity) && query.includes(field) && query.includes(resource)) {
          formattedData = [{ entity, field, resource }]
        }
      })
      return {
        formattedData
      }
    })
  }

  it('removes issues with more a recent fact', async () => {
    const req = {
      issues: [
        { entity: 'entity1', field: 'field1', resource: 'resource1' },
        { entity: 'entity2', field: 'field1', resource: 'resource2' },
        { entity: 'entity3', field: 'field1', resource: 'resource3' }
      ],
      resources: [
        { resource: 'resource3', start_date: '2022-01-03' },
        { resource: 'resource2', start_date: '2022-01-02' },
        { resource: 'resource1', start_date: '2022-01-01' }
      ]
    }
    const res = {}

    const moreRecentEntityFieldsFacts = [
      ['entity2', 'field1', 'resource3'],
      ['entity1', 'field1', 'resource3']
    ]
    mockDatasetteQuery(moreRecentEntityFieldsFacts)

    await removeIssuesThatHaveBeenFixed(req, res, () => {
      expect(req.issues).toEqual([
        { entity: 'entity3', field: 'field1', resource: 'resource3' }
      ])
    })
  })

  it('leaves issues that are the most recent resource', async () => {
    const req = {
      issues: [
        { entity: 'entity3', field: 'field1', resource: 'resource3' }
      ],
      resources: [
        { resource: 'resource3', start_date: '2022-01-03' },
        { resource: 'resource2', start_date: '2022-01-02' },
        { resource: 'resource1', start_date: '2022-01-01' }
      ]
    }
    const res = {}

    datasette.runQuery.mockImplementation((query, dataset) => {
      if (query.includes('resource3') && query.includes('entity3')) {
        return {
          formattedData: [
            { entity: 'entity3', field: 'field1' }
          ]
        }
      } else {
        return {
          formattedData: []
        }
      }
    })
    const moreRecentEntityFieldsFacts = [
      ['entity3', 'field1', 'resource3']
    ]
    mockDatasetteQuery(moreRecentEntityFieldsFacts)

    await removeIssuesThatHaveBeenFixed(req, res, () => {
      expect(req.issues).toEqual([
        { entity: 'entity3', field: 'field1', resource: 'resource3' }
      ])
    })
  })

  it('leaves issues that do not have a more recent fact', async () => {
    const req = {
      issues: [
        { entity: 'entity3', field: 'field1', resource: 'resource2' }
      ],
      resources: [
        { resource: 'resource3', start_date: '2022-01-03' },
        { resource: 'resource2', start_date: '2022-01-02' },
        { resource: 'resource1', start_date: '2022-01-01' }
      ]
    }
    const res = {}

    const moreRecentEntityFieldsFacts = []
    mockDatasetteQuery(moreRecentEntityFieldsFacts)

    await removeIssuesThatHaveBeenFixed(req, res, () => {
      expect(req.issues).toEqual([
        { entity: 'entity3', field: 'field1', resource: 'resource2' }
      ])
    })
  })

  it('removes multiple issues for the same resource', async () => {
    const req = {
      issues: [
        { entity: 'entity1', field: 'field1', resource: 'resource1' },
        { entity: 'entity2', field: 'field1', resource: 'resource1' }
      ],
      resources: [
        { resource: 'resource3', start_date: '2022-01-03' },
        { resource: 'resource2', start_date: '2022-01-02' },
        { resource: 'resource1', start_date: '2022-01-01' }
      ]
    }
    const res = {}

    const moreRecentEntityFieldsFacts = [
      ['entity1', 'field1', 'resource2'],
      ['entity2', 'field1', 'resource2']
    ]
    mockDatasetteQuery(moreRecentEntityFieldsFacts)

    await removeIssuesThatHaveBeenFixed(req, res, () => {
      expect(req.issues).toEqual([])
    })
  })

  it('leaves no issues when none have been fixed', async () => {
    const req = {
      issues: [],
      resources: [
        { resource: 'resource1', start_date: '2022-01-01' },
        { resource: 'resource2', start_date: '2022-01-02' },
        { resource: 'resource3', start_date: '2022-01-03' }
      ]
    }
    const res = {}

    const moreRecentEntityFieldsFacts = []
    mockDatasetteQuery(moreRecentEntityFieldsFacts)

    await removeIssuesThatHaveBeenFixed(req, res, () => {
      expect(req.issues).toEqual([])
    })
  })

  it('leaves issues when no resources', async () => {
    const req = {
      issues: [
        { entity: 'entity1', field: 'field1', resource: 'resource1' }
      ],
      resources: []
    }
    const res = {}

    const moreRecentEntityFieldsFacts = [
      ['entity1', 'field1', 'resource1']
    ]
    mockDatasetteQuery(moreRecentEntityFieldsFacts)

    await removeIssuesThatHaveBeenFixed(req, res, () => {
      expect(req.issues).toEqual([
        { entity: 'entity1', field: 'field1', resource: 'resource1' }
      ])
    })
  })

  it('handles rejected Promise in Promise.allSettled, and does not remove any issues', async () => {
    const req = {
      issues: [
        { entity: 'entity1', field: 'field1', resource: 'resource1' }
      ],
      resources: [
        { resource: 'resource1', start_date: '2022-01-01' },
        { resource: 'resource2', start_date: '2022-01-02' },
        { resource: 'resource3', start_date: '2022-01-03' }
      ]
    }
    const res = {}

    datasette.runQuery.mockRejectedValue(new Error('async error'))

    await removeIssuesThatHaveBeenFixed(req, res, () => {
      expect(req.issues).toEqual([
        { entity: 'entity1', field: 'field1', resource: 'resource1' }
      ])
    })
  })
})

describe('addFieldMappingsToIssue', () => {
  it('adds a replacement_field to an issue', () => {
    const req = {
      issues: [{ entity: 'entity1', field: 'field1' }],
      fieldMappings: [{ field: 'field1', replacement_field: 'new_field1' }]
    }
    const res = {}

    addFieldMappingsToIssue(req, res, () => {
      expect(req.issues[0]).toEqual({ entity: 'entity1', field: 'field1', replacement_field: 'new_field1' })
    })
  })

  it('adds a replacement_field to multiple issues', () => {
    const req = {
      issues: [{ entity: 'entity1', field: 'field1' }, { entity: 'entity2', field: 'field2' }],
      fieldMappings: [
        { field: 'field1', replacement_field: 'new_field1' },
        { field: 'field2', replacement_field: 'new_field2' }
      ]
    }
    const res = {}

    addFieldMappingsToIssue(req, res, () => {
      expect(req.issues[0]).toEqual({ entity: 'entity1', field: 'field1', replacement_field: 'new_field1' })
      expect(req.issues[1]).toEqual({ entity: 'entity2', field: 'field2', replacement_field: 'new_field2' })
    })
  })

  it('does not modify issue if field mapping is not found', () => {
    const req = {
      issues: [{ entity: 'entity1', field: 'field1' }],
      fieldMappings: [{ field: 'field2', replacement_field: 'new_field2' }]
    }
    const res = {}

    addFieldMappingsToIssue(req, res, () => {
      expect(req.issues[0]).toEqual({ entity: 'entity1', field: 'field1' })
    })
  })

  it('handles empty fieldMappings array', () => {
    const req = {
      issues: [{ entity: 'entity1', field: 'field1' }],
      fieldMappings: []
    }
    const res = {}

    addFieldMappingsToIssue(req, res, () => {
      expect(req.issues[0]).toEqual({ entity: 'entity1', field: 'field1' })
    })
  })

  it('handles empty issues array', () => {
    const req = {
      issues: [],
      fieldMappings: [{ field: 'field1', replacement_field: 'new_field1' }]
    }
    const res = {}

    addFieldMappingsToIssue(req, res, () => {
      expect(req.issues).toEqual([])
    })
  })

  it('handles undefined fieldMappings array', () => {
    const req = {
      issues: [{ entity: 'entity1', field: 'field1' }],
      fieldMappings: undefined
    }
    const res = {}

    addFieldMappingsToIssue(req, res, () => {
      expect(req.issues[0]).toEqual({ entity: 'entity1', field: 'field1' })
    })
  })

  it('handles undefined issues array', () => {
    const req = {
      issues: undefined,
      fieldMappings: [{ field: 'field1', replacement_field: 'new_field1' }]
    }
    const res = {}

    addFieldMappingsToIssue(req, res, () => {
      expect(req.issues).toEqual(undefined)
    })
  })
})

describe('setDataRange', () => {
  describe('tableView', () => {
    const setTableDataRange = getSetDataRange(50)

    it('should set up correct dataRange properties when pageNumber is 1', () => {
      const req = {
        recordCount: 10,
        parsedParams: { pageNumber: 1 }
      }
      const res = {}
      const next = vi.fn()

      setTableDataRange(req, res, next)

      expect(req.dataRange).toEqual({
        minRow: 0,
        maxRow: 10,
        totalRows: 10,
        pageLength: 50,
        offset: 0,
        maxPageNumber: Math.ceil(10 / 50)
      })
      expect(next).toHaveBeenCalledTimes(1)
    })

    it('should set up correct dataRange properties when pageNumber is greater than 1', () => {
      const req = {
        recordCount: 80,
        parsedParams: { pageNumber: 2 }
      }
      const res = {}
      const next = vi.fn()

      setTableDataRange(req, res, next)

      expect(req.dataRange).toEqual({
        minRow: 50,
        maxRow: 80,
        totalRows: 80,
        pageLength: 50,
        offset: 50,
        maxPageNumber: Math.ceil(80 / 50)
      })
      expect(next).toHaveBeenCalledTimes(1)
    })
  })

  describe('entityView', () => {
    const setEntityDataRange = getSetDataRange(1)

    it('should set up correct dataRange properties when pageNumber is 1', () => {
      const req = {
        recordCount: 10,
        parsedParams: { pageNumber: 1 }
      }
      const res = {}
      const next = vi.fn()

      setEntityDataRange(req, res, next)

      expect(req.dataRange).toEqual({
        minRow: 0,
        maxRow: 1,
        totalRows: 10,
        pageLength: 1,
        offset: 0,
        maxPageNumber: 10
      })
      expect(next).toHaveBeenCalledTimes(1)
    })

    it('should set up correct dataRange properties when pageNumber is greater than 1', () => {
      const req = {
        recordCount: 10,
        parsedParams: { pageNumber: 3 }
      }
      const res = {}
      const next = vi.fn()

      setEntityDataRange(req, res, next)

      expect(req.dataRange).toEqual({
        minRow: 2,
        maxRow: 3,
        totalRows: 10,
        pageLength: 1,
        offset: 2,
        maxPageNumber: 10
      })
      expect(next).toHaveBeenCalledTimes(1)
    })
  })
})

describe('setBaseSubPath', () => {
  const lpa = 'lpa'
  const dataset = 'dataset'
  const issueType = 'issueType'
  const issueField = 'issueField'
  it('sets baseSubpath correctly when given all url params', () => {
    const req = {
      params: {
        lpa,
        dataset,
        issue_type: issueType,
        issue_field: issueField
      }
    }
    const setBaseSubPath = getSetBaseSubPath([])

    setBaseSubPath(req, {}, vi.fn())

    expect(req.baseSubpath).toEqual('/organisations/lpa/dataset/issueType/issueField')
  })

  it('sets up baseSubpath correctly when given partial params', () => {
    const req = {
      params: {
        lpa,
        dataset
      }
    }
    const setBaseSubPath = getSetBaseSubPath([])

    setBaseSubPath(req, {}, vi.fn())

    expect(req.baseSubpath).toEqual('/organisations/lpa/dataset')
  })

  it('adds additional path parts on at the end', () => {
    const req = {
      params: {
        lpa,
        dataset
      }
    }
    const setBaseSubPath = getSetBaseSubPath(['subPath'])

    setBaseSubPath(req, {}, vi.fn())

    expect(req.baseSubpath).toEqual('/organisations/lpa/dataset/subPath')
  })
})

describe('getErrorSummaryItems', () => {
  it('handles no issues are found', () => {
    const req = {
      params: {
        issue_type: 'issue-type-value',
        issue_field: 'issue-field-value'
      },
      baseSubpath: 'baseSubpath-value',
      entities: [],
      issues: [],
      headers: {
        referer: 'referer'
      }
    }

    const next = vi.fn()

    getErrorSummaryItems(req, null, next)

    expect(performanceDbApi.getTaskMessage).toHaveBeenCalledWith({
      issue_type: 'issue-type-value',
      num_issues: 0,
      rowCount: 0,
      field: 'issue-field-value'
    }, true)
  })

  it('handles if entities are provided', () => {
    const req = {
      params: {
        issue_type: 'issue-type-value',
        issue_field: 'issue-field-value'
      },
      baseSubpath: 'baseSubpath-value',
      entities: [
        { reference: 'entity1', name: 'Name 1', amount: 100, error: 'Invalid Amount' },
        { reference: 'entity2', name: 'Name 2', amount: 200, error: ' Invalid Name' }
      ],
      issues: [
        { entity: 'entity1', error: 'Invalid Amount' },
        { entity: 'entity2', error: ' Invalid Name' }
      ]
    }

    vi.mocked(performanceDbApi.getTaskMessage).mockReturnValue('message')

    getErrorSummaryItems(req, null, vi.fn())

    const errorSummary = req.errorSummary
    expect(errorSummary.heading).toBe('')

    expect(performanceDbApi.getTaskMessage).toHaveBeenCalledWith({
      issue_type: 'issue-type-value',
      num_issues: 2,
      rowCount: 2,
      field: 'issue-field-value'
    }, true)
  })

  it('handles no entities provided, but a resource provided', () => {
    const req = {
      params: {
        issue_type: 'issue-type-value',
        issue_field: 'issue-field-value'
      },
      baseSubpath: 'baseSubpath-value/entry',
      resources: [
        {
          entry_count: 3
        }
      ],
      issues: [
        { entry_number: 1, error: 'Invalid Amount', reference: '1' },
        { entry_number: 2, error: ' Invalid Name', reference: '2' }
      ]
    }

    vi.mocked(performanceDbApi.getTaskMessage).mockReturnValue('issue')

    getErrorSummaryItems(req, null, vi.fn())

    const errorSummary = req.errorSummary
    expect(errorSummary.items).toEqual([
      {
        text: 'issue'
      }
    ])

    expect(performanceDbApi.getTaskMessage).toHaveBeenCalledWith({
      issue_type: 'issue-type-value',
      num_issues: 2,
      rowCount: 3,
      field: 'issue-field-value'
    }, true)
  })
})

describe('prepareEntityIssueDetailsTemplateParams', () => {
  const req = {
    parsedParams: { pageNumber: 1, issue_type: 'some-issue-type' },
    entry: 'some-entry',
    pagination: 'some-pagination',
    errorSummary: 'some-error-summary',
    dataRange: 'some-data-range',
    dataset: 'some-dataset',
    orgInfo: 'some-org-info'
  }

  const res = {}

  beforeEach(() => {
    req.templateParams = undefined
  })

  it('should set req.templateParams with expected values', () => {
    const next = vi.fn()
    prepareIssueDetailsTemplateParams(req, res, next)

    expect(req.templateParams).toEqual({
      organisation: 'some-org-info',
      dataset: 'some-dataset',
      errorSummary: 'some-error-summary',
      entry: 'some-entry',
      issueType: 'some-issue-type',
      pagination: 'some-pagination',
      pageNumber: 1,
      dataRange: 'some-data-range'
    })
  })

  it('should call next function', () => {
    const next = vi.fn()
    prepareIssueDetailsTemplateParams(req, res, next)

    expect(next).toHaveBeenCalledTimes(1)
  })
})

describe('filterOutEntitiesWithoutIssues middleware', () => {
  it.each([
    [1, '2', '1', 2, true],
    [1, 2, 1, 3, false],
    [1, 2, 2, 2, false],
    [1, undefined, 1, 2, true],
    [1, null, 1, 2, true],
    [1, 2, 1, undefined, true],
    [1, 2, 1, null, false],
    [1, 'null', 1, null, true],
    [1, 0, 1, '0', true],
    ['a,b', 'c', 'a', 'b,c', false]
  ])('matches scoped issue (%s, %s) to entry (%s, %s): %s', (issueEntity, issueNumber, entity, entryNumber, matches) => {
    const entry = { entity, 'entry-number': entryNumber }
    const req = {
      taskSource: {},
      entities: [entry],
      issues: [{ entity: issueEntity, entry_number: issueNumber }]
    }
    const next = vi.fn()

    filterOutEntitiesWithoutIssues(req, {}, next)

    expect(req.issueEntities).toEqual(matches ? [entry] : [])
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('preserves scoped entry order and duplicates while excluding entries without issues', () => {
    const entries = [
      { entity: 1, 'entry-number': 2 },
      { entity: 1, 'entry-number': 1 },
      { entity: 2, 'entry-number': 1 },
      { entity: 1, 'entry-number': 2 }
    ]
    const req = { taskSource: {}, entities: entries, issues: [{ entity: 1, entry_number: 2 }] }
    filterOutEntitiesWithoutIssues(req, {}, vi.fn())
    expect(req.issueEntities).toEqual([entries[0], entries[3]])
    req.issues = []
    filterOutEntitiesWithoutIssues(req, {}, vi.fn())
    expect(req.issueEntities).toEqual([])
  })

  it('should filter out entities without issues', () => {
    const entities = [
      { entity: 'entity1' },
      { entity: 'entity2' },
      { entity: 'entity3' }
    ]

    const issues = [
      { entity: 'entity1', issue: 'issue1' },
      { entity: 'entity2', issue: 'issue2' }
    ]

    const req = { entities, issues }
    const res = {}
    const next = vi.fn()

    filterOutEntitiesWithoutIssues(req, res, next)

    expect(req.issueEntities).toEqual([
      { entity: 'entity1' },
      { entity: 'entity2' }
    ])
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('should return an empty array if no entities have issues', () => {
    const entities = [
      { entity: 'entity1' },
      { entity: 'entity2' },
      { entity: 'entity3' }
    ]

    const issues = []

    const req = { entities, issues }
    const res = {}
    const next = vi.fn()

    filterOutEntitiesWithoutIssues(req, res, next)

    expect(req.issueEntities).toEqual([])
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('should not modify the original entities array', () => {
    const entities = [
      { entity: 'entity1' },
      { entity: 'entity2' },
      { entity: 'entity3' }
    ]

    const issues = [
      { entity: 'entity1', issue: 'issue1' },
      { entity: 'entity2', issue: 'issue2' }
    ]

    const req = { entities, issues }
    const res = {}
    const next = vi.fn()

    filterOutEntitiesWithoutIssues(req, res, next)

    expect(entities).toEqual([
      { entity: 'entity1' },
      { entity: 'entity2' },
      { entity: 'entity3' }
    ])
  })
})

describe('preventIndexing middleware', () => {
  it('should not set headers on the organisation search page', () => {
    const req = { originalUrl: '/some-other-page' }
    const res = { set: vi.fn() }
    preventIndexing(req, res, vi.fn())
    expect(res.set).not.toBeCalled()
  })
  it('should not set headers on the organisation search page', () => {
    const req = { originalUrl: '/organisations' }
    const res = { set: vi.fn() }
    preventIndexing(req, res, vi.fn())
    expect(res.set).not.toBeCalled()
  })
  it('should not set headers on the LPA page', () => {
    const req = { originalUrl: '/organisations/foo-bar:ABC' }
    const res = { set: vi.fn() }
    preventIndexing(req, res, vi.fn())
    expect(res.set).not.toBeCalled()
  })
  it('should set headers on the dataset page', () => {
    const req = { originalUrl: '/organisations/foo-bar:ABC/some-dataset/overview' }
    const res = { set: vi.fn() }
    preventIndexing(req, res, vi.fn())
    expect(res.set).toBeCalledWith('X-Robots-Tag', 'noindex')
  })
  it('should set headers on the dataset page', () => {
    const req = { originalUrl: '/organisations/foo-bar:ABC/some-dataset' }
    const res = { set: vi.fn() }
    preventIndexing(req, res, vi.fn())
    expect(res.set).toBeCalledWith('X-Robots-Tag', 'noindex')
  })
  it('should set headers on the check tool status page', () => {
    const req = { originalUrl: '/check/status/PHvgmEPg4EQWGvr646vuMz' }
    const res = { set: vi.fn() }
    preventIndexing(req, res, vi.fn())
    expect(res.set).toBeCalledWith('X-Robots-Tag', 'noindex')
  })
  it('should set headers on the check tool results page', () => {
    const req = { originalUrl: '/check/results/PHvgmEPg4EQWGvr646vuMz/1' }
    const res = { set: vi.fn() }
    preventIndexing(req, res, vi.fn())
    expect(res.set).toBeCalledWith('X-Robots-Tag', 'noindex')
  })

  describe('getIssueSpecification', () => {
    it('sets req.issueSpecification with the correct field specification', () => {
      const req = {
        params: { issue_field: 'field1' },
        specification: {
          fields: [
            { field: 'field1', description: 'string' },
            { field: 'field2', description: 'number' }
          ]
        }
      }
      const res = {}
      const next = vi.fn()

      getIssueSpecification(req, res, next)

      expect(req.issueSpecification).toEqual({ field: 'field1', description: 'string' })
      expect(next).toHaveBeenCalledTimes(1)
    })

    it('appends the relationship diagram for a back reference field', () => {
      const req = {
        params: { issue_field: 'tree-preservation-order' },
        dataset: { dataset: 'tree' },
        specification: {
          fields: [
            { field: 'reference', guidance: 'reference guidance' },
            { field: 'tree-preservation-order', guidance: 'existing guidance' }
          ]
        }
      }
      const res = {}
      const next = vi.fn()

      getIssueSpecification(req, res, next)

      expect(req.issueSpecification.guidance).toBe(
        'existing guidance\n\n![This diagram shows the relationship between the tree preservation order ' +
        'dataset and the tree dataset. The reference value from your tree preservation order dataset needs ' +
        'to match the tree-preservation-order value in your tree dataset.]' +
        '(/public/static/images/diagrams/tree-preservation-order.svg)'
      )
      expect(next).toHaveBeenCalledTimes(1)
    })

    it('does not append a diagram to other fields on the same dataset', () => {
      const req = {
        params: { issue_field: 'reference' },
        dataset: { dataset: 'tree' },
        specification: {
          fields: [{ field: 'reference', guidance: 'reference guidance' }]
        }
      }
      const res = {}
      const next = vi.fn()

      getIssueSpecification(req, res, next)

      expect(req.issueSpecification).toEqual({ field: 'reference', guidance: 'reference guidance' })
      expect(next).toHaveBeenCalledTimes(1)
    })

    it('sets req.issueSpecification to undefined if field is not found', () => {
      const req = {
        params: { issue_field: 'nonexistentField' },
        specification: {
          fields: [
            { field: 'field1', description: 'string' },
            { field: 'field2', description: 'number' }
          ]
        }
      }
      const res = {}
      const next = vi.fn()

      getIssueSpecification(req, res, next)

      expect(req.issueSpecification).toBeUndefined()
      expect(next).toHaveBeenCalledTimes(1)
    })

    it('handles empty fields array in specification', () => {
      const req = {
        params: { issue_field: 'field1' },
        specification: {
          fields: []
        }
      }
      const res = {}
      const next = vi.fn()

      getIssueSpecification(req, res, next)

      expect(req.issueSpecification).toBeUndefined()
      expect(next).toHaveBeenCalledTimes(1)
    })

    it('handles missing specification in req', () => {
      const req = {
        params: { issue_field: 'field1' }
      }
      const res = {}
      const next = vi.fn()

      getIssueSpecification(req, res, next)

      expect(req.issueSpecification).toBeUndefined()
      expect(next).toHaveBeenCalledTimes(1)
    })
  })
  describe('fetchEntities', () => {
    let req, res, next

    beforeEach(() => {
      req = {
        orgInfo: { entity: 123 },
        originalUrl: '/test/url',
        params: { dataset: 'test_dataset' }
      }
      res = {}
      next = vi.fn()
      vi.clearAllMocks()
    })

    it('fetches entities in batches when count > 0', async () => {
      // Mock count query and two batches
      const mockEntitiesBatch = [{ id: 1 }, { id: 2 }, { id: 3 }]
      datasette.runQuery
        .mockResolvedValueOnce({ formattedData: [{ count: 3 }] }) // count query
        .mockResolvedValueOnce({ formattedData: mockEntitiesBatch }) // first batch

      await fetchEntities(req, res, next)

      expect(datasette.runQuery).toHaveBeenCalledTimes(2)
      expect(req.entities).toEqual([...mockEntitiesBatch])
      expect(next).toHaveBeenCalledTimes(1)
    })

    it('fetches entities in multiple batches when count > 1000', async () => {
      // Simulate 2500 entities, so 3 batches: 1000, 1000, 500
      const batch1 = Array.from({ length: 1000 }, (_, i) => ({ id: i + 1 }))
      const batch2 = Array.from({ length: 1000 }, (_, i) => ({ id: i + 1001 }))
      const batch3 = Array.from({ length: 500 }, (_, i) => ({ id: i + 2001 }))

      datasette.runQuery
        .mockResolvedValueOnce({ formattedData: [{ count: 2500 }] }) // count query
        .mockResolvedValueOnce({ formattedData: batch1 }) // batch 1
        .mockResolvedValueOnce({ formattedData: batch2 }) // batch 2
        .mockResolvedValueOnce({ formattedData: batch3 }) // batch 3

      await fetchEntities(req, res, next)

      expect(datasette.runQuery).toHaveBeenCalledTimes(4)
      expect(req.entities.length).toBe(2500)
      expect(req.entities[0]).toEqual({ id: 1 })
      expect(req.entities[2499]).toEqual({ id: 2500 })
      expect(next).toHaveBeenCalledTimes(1)
    })

    it('handles zero entities gracefully', async () => {
      datasette.runQuery.mockResolvedValueOnce({ formattedData: [{ count: 0 }] }) // count query

      await fetchEntities(req, res, next)

      expect(datasette.runQuery).toHaveBeenCalledTimes(1)
      expect(req.entities).toEqual([])
      expect(next).toHaveBeenCalledTimes(1)
    })

    it('calls next with an error if count query fails', async () => {
      const error = new Error('Count query failed')
      datasette.runQuery.mockRejectedValueOnce(error)

      await fetchEntities(req, res, next)

      expect(datasette.runQuery).toHaveBeenCalledTimes(1)
      expect(next).toHaveBeenCalledWith(error)
    })

    it('calls next with an error if batch query fails', async () => {
      const error = new Error('Batch query failed')
      datasette.runQuery
        .mockResolvedValueOnce({ formattedData: [{ count: 1500 }] }) // count query
        .mockRejectedValueOnce(error) // first batch fails

      await fetchEntities(req, res, next)

      expect(datasette.runQuery).toHaveBeenCalledTimes(2)
      expect(next).toHaveBeenCalledWith(error)
    })
  })

  describe('prepareAuthority', () => {
    let req, res, next

    beforeEach(() => {
      req = {
        orgInfo: { entity: '12345' },
        params: { dataset: 'local-plan-boundary' }
      }
      res = {}
      next = vi.fn()
      vi.clearAllMocks()
    })

    it('sets req.authority to "authoritative" when authoritative quality entities exist', async () => {
      platformApi.fetchEntities.mockResolvedValueOnce({
        formattedData: [{ entity: '1', name: 'Test Entity' }]
      })

      await prepareAuthority(req, res, next)

      expect(platformApi.fetchEntities).toHaveBeenCalledWith({
        organisation_entity: '12345',
        dataset: 'local-plan-boundary',
        quality: 'authoritative',
        limit: 1
      })
      expect(req.authority).toBe('authoritative')
      expect(next).toHaveBeenCalledTimes(1)
      expect(platformApi.fetchEntities).toHaveBeenCalledTimes(1)
    })

    it('records when the platform API count stopped at its cap', async () => {
      platformApi.fetchEntities.mockResolvedValueOnce({
        data: { count: 10000, count_is_capped: true },
        formattedData: [{ entity: '1' }]
      })

      await prepareAuthority(req, res, next)

      expect(req.entityCount).toEqual({ entity_count: 10000, count_is_capped: true })
    })

    it('sets req.authority to "some" when no authoritative but some quality entities exist', async () => {
      platformApi.fetchEntities.mockResolvedValueOnce({ formattedData: [] }) // authoritative query returns empty
      platformApi.fetchAllEntities.mockResolvedValueOnce({ formattedData: [{ entity: '2', name: 'Some Quality Entity' }] }) // some query returns data

      await prepareAuthority(req, res, next)

      expect(platformApi.fetchEntities).toHaveBeenCalledTimes(1)
      expect(platformApi.fetchEntities).toHaveBeenCalledWith({
        organisation_entity: '12345',
        dataset: 'local-plan-boundary',
        quality: 'authoritative',
        limit: 1
      })
      expect(platformApi.fetchAllEntities).toHaveBeenCalledTimes(1)
      expect(platformApi.fetchAllEntities).toHaveBeenCalledWith({
        organisation_entity: '12345',
        dataset: 'local-plan-boundary',
        quality: 'some'
      })
      expect(req.authority).toBe('some')
      expect(next).toHaveBeenCalledTimes(1)
    })

    it('sets req.authority to empty string when neither authoritative nor some quality entities exist', async () => {
      platformApi.fetchEntities.mockResolvedValueOnce({ formattedData: [] }) // authoritative query returns empty
      platformApi.fetchAllEntities.mockResolvedValueOnce({ formattedData: [] }) // some query returns empty

      await prepareAuthority(req, res, next)

      expect(platformApi.fetchEntities).toHaveBeenCalledTimes(1)
      expect(platformApi.fetchAllEntities).toHaveBeenCalledTimes(1)
      expect(req.authority).toBe('')
      expect(next).toHaveBeenCalledTimes(1)
    })

    it('sets req.authority to empty string and calls next when an error occurs', async () => {
      const error = new Error('Platform API error')
      platformApi.fetchEntities.mockRejectedValueOnce(error)

      await prepareAuthority(req, res, next)

      expect(platformApi.fetchEntities).toHaveBeenCalledTimes(1)
      expect(req.authority).toBe('')
      expect(next).toHaveBeenCalledTimes(1)
    })

    it('handles null formattedData gracefully', async () => {
      platformApi.fetchEntities.mockResolvedValueOnce({ formattedData: null }) // authoritative query returns null
      platformApi.fetchAllEntities.mockResolvedValueOnce({ formattedData: null }) // some query returns null

      await prepareAuthority(req, res, next)

      expect(req.authority).toBe('')
      expect(next).toHaveBeenCalledTimes(1)
    })

    it('handles undefined formattedData gracefully', async () => {
      platformApi.fetchEntities.mockResolvedValueOnce({}) // authoritative query returns no formattedData
      platformApi.fetchAllEntities.mockResolvedValueOnce({}) // some query returns no formattedData

      await prepareAuthority(req, res, next)

      expect(req.authority).toBe('')
      expect(next).toHaveBeenCalledTimes(1)
    })
  })
})

describe('fetchTasksFromPlatformApi', () => {
  it('keeps matching issues from separate endpoints and resources', async () => {
    const details = { issue_type: 'missing value', field: 'name', count: 2 }
    const tasks = [
      { dataset: 'tree', endpoint: 'a', resource: 'old', details },
      { dataset: 'tree', endpoint: 'a', resource: 'new', details },
      { dataset: 'tree', endpoint: 'b', resource: 'shared', details },
      { dataset: 'tree', endpoint: 'c', resource: 'shared', details },
      { dataset: 'tree', endpoint: 'a', resource: 'new', details: { ...details, count: 3 } }
    ]
    platformApi.fetchTasks.mockResolvedValueOnce({ formattedData: { tasks, count: 5 } })
    const req = { orgInfo: { organisation: 'local-authority:TST' }, params: { dataset: 'tree' } }
    await fetchTasksFromPlatformApi(req, {}, vi.fn())
    expect(req.tasks.count).toBe(4)
    expect(req.tasks.tasks.find(task => task.resource === 'new').details.count).toBe(3)
  })
  const next = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('calls the API with dataset filter and limit 100 when dataset param is set', async () => {
    platformApi.fetchTasks.mockResolvedValueOnce({ formattedData: { tasks: [], count: 0 } })

    const req = { orgInfo: { organisation: 'local-authority:TST' }, params: { dataset: 'brownfield-land' } }
    await fetchTasksFromPlatformApi(req, {}, next)

    expect(platformApi.fetchTasks).toHaveBeenCalledWith(expect.objectContaining({
      organisation: 'local-authority:TST',
      dataset: 'brownfield-land',
      severity: ['error', 'critical'],
      task_source: 'issue',
      limit: 100
    }))
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('calls the API without dataset and with limit 500 when no dataset param', async () => {
    platformApi.fetchTasks.mockResolvedValueOnce({ formattedData: { tasks: [], count: 0 } })

    const req = { orgInfo: { organisation: 'local-authority:TST' }, params: {} }
    await fetchTasksFromPlatformApi(req, {}, next)

    expect(platformApi.fetchTasks).toHaveBeenCalledWith(expect.objectContaining({
      severity: ['error', 'critical'],
      limit: 500
    }))
    expect(platformApi.fetchTasks.mock.calls[0][0]).not.toHaveProperty('dataset')
  })

  it('deduplicates tasks keeping the highest count per (dataset, issue_type, field)', async () => {
    const tasks = [
      { dataset: 'brownfield-land', severity: 'error', details: { issue_type: 'invalid URI', field: 'SiteplanURL', count: 6 } },
      { dataset: 'brownfield-land', severity: 'critical', details: { issue_type: 'invalid URI', field: 'SiteplanURL', count: 9 } },
      { dataset: 'brownfield-land', details: { issue_type: 'missing value', field: 'name', count: 1 } }
    ]
    platformApi.fetchTasks.mockResolvedValueOnce({ formattedData: { tasks, count: 3 } })

    const req = { orgInfo: { organisation: 'local-authority:TST' }, params: {} }
    await fetchTasksFromPlatformApi(req, {}, next)

    expect(req.tasks.tasks).toHaveLength(2)
    const uriTask = req.tasks.tasks.find(t => t.details.field === 'SiteplanURL')
    expect(uriTask.details.count).toBe(9)
    expect(req.tasks.count).toBe(2)
  })

  it('does not merge tasks with the same issue_type+field across different datasets', async () => {
    const tasks = [
      { dataset: 'brownfield-land', details: { issue_type: 'missing value', field: 'name', count: 2 } },
      { dataset: 'conservation-area', details: { issue_type: 'missing value', field: 'name', count: 3 } }
    ]
    platformApi.fetchTasks.mockResolvedValueOnce({ formattedData: { tasks, count: 2 } })

    const req = { orgInfo: { organisation: 'local-authority:TST' }, params: {} }
    await fetchTasksFromPlatformApi(req, {}, next)

    expect(req.tasks.tasks).toHaveLength(2)
    expect(req.tasks.count).toBe(2)
  })

  it('falls back to empty tasks on API error', async () => {
    platformApi.fetchTasks.mockRejectedValueOnce(new Error('API down'))

    const req = { orgInfo: { organisation: 'local-authority:TST' }, params: { dataset: 'brownfield-land' } }
    await fetchTasksFromPlatformApi(req, {}, next)

    expect(req.tasks).toEqual({ tasks: [], count: 0 })
    expect(next).toHaveBeenCalledTimes(1)
  })
})
