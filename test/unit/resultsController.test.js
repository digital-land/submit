import { describe, it, expect, vi, beforeEach } from 'vitest'
import platformApi from '../../src/services/platformApi.js'
import ResultsController, {
  checkForErroredResponse,
  fetchDatasetTypology,
  fetchResponseDetails,
  fieldToColumnMapping,
  getRequestDataMiddleware,
  setupError,
  setupTableParams,
  setupTemplate,
  getFileNameOrUrlAndCheckedTime,
  getPassedChecks,
  extractIssuesFromTaskLog,
  aggregateIssues,
  getBlockingTasks,
  getNonBlockingTasks,
  updateSessionFromRequestData
} from '../../src/controllers/resultsController.js'
import { getRequestData } from '../../src/services/asyncRequestApi.js'
import PageController from '../../src/controllers/pageController.js'
import { isStatutoryDataset } from '../../src/utils/redisLoader.js'

vi.mock('../../src/utils/redisLoader.js', async importOriginal => ({
  ...await importOriginal(),
  isStatutoryDataset: vi.fn()
}))

vi.mock('../../src/services/platformApi.js', () => ({ default: { fetchDatasets: vi.fn() } }))

vi.mock('../../src/services/asyncRequestApi', () => ({
  getRequestData: vi.fn()
}))

vi.mock('../../src/filters/prettifyColumnName', () => ({
  default: vi.fn()
}))

const mockRequest = () => ({
  params: { id: '123', pageNumber: '1' },
  parsedParams: { pageNumber: 1 },
  locals: {},
  form: { options: {} }
})

const mockResponse = () => ({
  redirect: vi.fn()
})

const mockNext = vi.fn()

describe('Middleware Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('checkForErroredResponse', () => {
    const requestWithError = error => ({
      session: {},
      locals: { requestData: { response: { error }, getParams: () => ({}) } }
    })

    it.each([
      { contentType: 'text/html; charset=UTF-8' },
      { exceptionType: 'UnsafeUrlError' },
      { exceptionType: 'UnsafeResourceError' },
      { exceptionType: 'ResponseTooLargeError' },
      { exceptionType: 'ResponseTooSlowError' },
      { exceptionType: 'SSLError' },
      { exceptionType: 'SSLCertVerificationError' },
      { errCode: '403' },
      { errCode: 403 },
      { errCode: '404' },
      { errCode: 404 },
      { errCode: '200', plugin: 'arcgis' },
      { errCode: 200, plugin: 'arcgis' }
    ])('preserves actionable processing errors with HTTP 422: %j', async detail => {
      const error = { ...detail, errMsg: 'The selected file must be a CSV, GeoJSON, GML or GeoPackage file' }
      await checkForErroredResponse(requestWithError(error), {}, mockNext)

      expect(mockNext).toHaveBeenCalledWith(expect.objectContaining({
        statusCode: 422,
        message: error.errMsg,
        template: 'check/error-redirect.html',
        errorDetail: error
      }))
    })

    it.each([
      {},
      { errMsg: 'Unexpected processing failure' },
      { errMsg: 'Service unavailable', errCode: '503' },
      { errMsg: 'Service unavailable', errCode: '503', contentType: 'text/html' },
      { errMsg: 'Service unavailable', errType: 'User Error' }
    ])('keeps unknown and service failures as HTTP 500: %j', async error => {
      await checkForErroredResponse(requestWithError(error), {}, mockNext)
      expect(mockNext).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 500 }))
    })

    it('continues when processing has no error', async () => {
      await checkForErroredResponse(requestWithError(undefined), {}, mockNext)
      expect(mockNext).toHaveBeenCalledWith()
    })
  })

  describe('getRequestDataMiddleware', () => {
    it('should fetch request data and set it in req.locals', async () => {
      const req = mockRequest()
      const res = mockResponse()
      const mockData = { isComplete: vi.fn(() => true) }

      getRequestData.mockResolvedValue(mockData)

      await getRequestDataMiddleware(req, res, mockNext)

      expect(getRequestData).toHaveBeenCalledWith(req.params.id)
      expect(req.locals.requestData).toEqual(mockData)
      expect(mockNext).toHaveBeenCalled()
    })

    it('should redirect if request data is incomplete', async () => {
      const req = mockRequest()
      const res = mockResponse()
      const mockData = { isComplete: vi.fn(() => false) }

      getRequestData.mockResolvedValue(mockData)

      await getRequestDataMiddleware(req, res, mockNext)

      expect(res.redirect).toHaveBeenCalledWith(`/check/status/${req.params.id}`)
      expect(mockNext).not.toHaveBeenCalled()
    })
  })

  describe('updateSessionFromRequestData', () => {
    it('clears check context omitted by a later request in the same session', () => {
      const values = new Map()
      const sessionModel = { set: (key, value) => values.set(key, value) }
      const firstRequest = {
        params: { id: 'first-request' },
        sessionModel,
        locals: {
          requestData: {
            getParams: () => ({
              organisationName: 'local-authority:ABC',
              dataset: 'local-plan',
              collection: 'local-plan'
            })
          }
        }
      }
      const secondRequest = {
        params: { id: 'second-request' },
        sessionModel,
        locals: { requestData: { getParams: () => ({}) } }
      }

      updateSessionFromRequestData(firstRequest, {}, vi.fn())
      updateSessionFromRequestData(secondRequest, {}, vi.fn())

      expect(Object.fromEntries(values)).toMatchObject({
        request_id: 'second-request',
        orgId: undefined,
        lpa: undefined,
        dataset: undefined,
        'data-subject': undefined
      })
    })
  })

  describe('setupTemplate', () => {
    it('should set the appropriate template based on request data state', async () => {
      const req = mockRequest()
      const res = mockResponse()

      req.locals.requestData = {
        isFailed: vi.fn(() => true),
        getType: vi.fn(() => 'check_file'),
        hasErrors: vi.fn(() => false),
        getDatasetsInResource: vi.fn(() => ['local-plan', 'waste-plan']),
        getParams: vi.fn(() => ({}))
      }

      await setupTemplate(req, res, mockNext)

      expect(req.locals.datasetsInResource).toEqual(['local-plan', 'waste-plan'])
      expect(req.locals.template).toEqual('results/failedFileRequest')
      expect(mockNext).toHaveBeenCalled()
    })
  })

  describe('fetchResponseDetails', () => {
    it('should fetch response details and set it in req.locals', async () => {
      const req = mockRequest()
      const res = mockResponse()

      req.locals.template = 'results/errors'
      req.locals.requestData = {
        fetchResponseDetails: vi.fn().mockResolvedValue({ data: 'mockData' })
      }

      await fetchResponseDetails(req, res, mockNext)

      expect(req.locals.responseDetails).toEqual({ data: 'mockData' })
      expect(mockNext).toHaveBeenCalled()
    })

    it('should not fetch response details if the template indicates failure', async () => {
      const req = mockRequest()
      const res = mockResponse()

      req.locals.template = 'results/failedFileRequest'

      await fetchResponseDetails(req, res, mockNext)

      expect(req.locals.responseDetails).toBeUndefined()
      expect(mockNext).toHaveBeenCalled()
    })
  })

  describe('setupTableParams', () => {
    it('should set table params, mappings, geometries, and pagination in req.locals', async () => {
      const req = mockRequest()
      const res = mockResponse()

      req.locals.template = 'results/no-errors'
      req.locals.datasetTypology = 'geography'
      req.locals.requestData = {
        hasErrors: vi.fn(() => false)
      }
      req.locals.responseDetails = {
        getRowsWithVerboseColumns: vi.fn(() => [{ columns: {}, data: 'rowData' }]),
        getColumns: vi.fn(() => ['column1', 'column2']),
        getFields: vi.fn(() => ['field1', 'field2']),
        getGeometries: vi.fn().mockResolvedValue('mockGeometries'),
        getPagination: vi.fn(() => 'mockPagination')
      }

      await setupTableParams(req, res, mockNext)

      expect(req.locals.tableParams).toEqual({
        columns: ['field1', 'field2'],
        rows: [{ columns: {}, data: 'rowData' }],
        fields: ['field1', 'field2'],
        columnNameProcessing: 'none',
        mapping: new Map()
      })
      expect(req.locals.geometries).toEqual('mockGeometries')
      expect(req.locals.pagination).toEqual('mockPagination')
      expect(mockNext).toHaveBeenCalled()
    })
    it('hide map when typology is not geography', async () => {
      const req = mockRequest()
      const res = mockResponse()

      req.locals.template = 'results/no-errors'
      req.locals.datasetTypology = 'legal-instrument'
      req.locals.requestData = {
        hasErrors: vi.fn(() => false)
      }
      req.locals.responseDetails = {
        getRowsWithVerboseColumns: vi.fn(() => [{ columns: {}, data: 'rowData' }]),
        getColumns: vi.fn(() => ['column1', 'column2']),
        getFields: vi.fn(() => ['field1', 'field2']),
        getPagination: vi.fn(() => 'mockPagination')
      }
      await setupTableParams(req, res, mockNext)
      expect(req.locals.geometries).toBeNull()
    })
  })

  describe('setupError', () => {
    it('should set error in req.locals if the template indicates failure', async () => {
      const req = mockRequest()
      const res = mockResponse()

      req.locals.template = 'results/failedFileRequest'
      req.locals.requestData = { getError: vi.fn(() => 'mockError') }

      await setupError(req, res, mockNext)

      expect(req.locals.error).toEqual('mockError')
      expect(mockNext).toHaveBeenCalled()
    })
  })
})

describe('ResultsController Class Tests', () => {
  let controller
  let req
  let res

  beforeEach(() => {
    controller = new ResultsController({ route: '/results' })
    req = mockRequest()
    res = mockResponse()
  })

  it('should extend PageController', () => {
    expect(controller).toBeInstanceOf(PageController)
  })

  it('should call super.locals and merge req.locals into req.form.options', async () => {
    const next = vi.fn()
    req.locals = { key: 'value' }

    await controller.locals(req, res, next)

    expect(req.form.options.key).toEqual('value')
    expect(next).toHaveBeenCalled()
  })

  it('should handle errors in the locals method', async () => {
    const next = vi.fn()
    const error = new Error('Test Error')

    // Mock the parent class's locals method to throw an error
    vi.spyOn(PageController.prototype, 'locals').mockImplementation(() => {
      throw error
    })

    await controller.locals(req, res, next)

    expect(next).toHaveBeenCalledWith(error)
  })

  it('should correctly determine if there are no errors', () => {
    req.form.options = {
      data: {
        hasErrors: vi.fn(() => false)
      }
    }

    const result = controller.noErrors(req, res, mockNext)

    expect(result).toBe(true)
    expect(req.form.options.data.hasErrors).toHaveBeenCalled()
  })

  it('should return false if there are errors', () => {
    req.form.options = {
      data: {
        hasErrors: vi.fn(() => true)
      }
    }

    const result = controller.noErrors(req, res, mockNext)

    expect(result).toBe(false)
    expect(req.form.options.data.hasErrors).toHaveBeenCalled()
  })
})

describe('getFileNameOrUrlAndCheckedTime', () => {
  it('should set req.locals properties based on requestData', () => {
    const req = {
      locals: {
        requestData: {
          params: {
            type: 'file',
            original_filename: 'example.txt',
            url: 'http://example.com/file'
          },
          modified: '2023-10-01T12:00:00Z'
        }
      }
    }
    const res = {}
    const next = vi.fn()

    getFileNameOrUrlAndCheckedTime(req, res, next)

    expect(req.locals.uploadInfo.type).toBe('file')
    expect(req.locals.uploadInfo.fileName).toBe('example.txt')
    expect(req.locals.uploadInfo.url).toBe('http://example.com/file')
    expect(req.locals.uploadInfo.checkedTime).toBe('2023-10-01T12:00:00Z')
    expect(next).toHaveBeenCalled()
  })

  it('should call next even if requestData is missing', () => {
    const req = {
      locals: {}
    }
    const res = {}
    const next = vi.fn()

    getFileNameOrUrlAndCheckedTime(req, res, next)

    expect(req.locals.uploadInfo.type).toBeUndefined()
    expect(req.locals.uploadInfo.fileName).toBeUndefined()
    expect(req.locals.uploadInfo.url).toBeUndefined()
    expect(req.locals.uploadInfo.checkedTime).toBeUndefined()
    expect(next).toHaveBeenCalled()
  })
})

describe('getPassedChecks()', () => {
  const reqTemplate = {
    locals: { datasetTypology: 'geography' },
    tasks: [],
    totalRows: 99,
    missingColumnTasks: []
  }
  it('shows all data is valid when no errors', () => {
    const req = structuredClone(reqTemplate)
    getPassedChecks(req, {}, vi.fn())

    expect(req.locals.passedChecks).toMatchObject([
      {
        status: { tag: { text: 'Passed' } },
        title: { text: 'All data is valid' }
      }
    ])
  })

  it('handles zero record case', () => {
    const req1 = structuredClone(reqTemplate)
    req1.totalRows = 0

    getPassedChecks(req1, {}, vi.fn())
    expect(req1.locals.passedChecks).toStrictEqual([])
  })

  it('suppress the “All rows have valid geometry” message when typology is not geography', () => {
    const req = structuredClone(reqTemplate)
    req.locals = {
      datasetTypology: null
    }
    getPassedChecks(req, {}, vi.fn())
    const titles = req.locals.passedChecks.map(check => check.title.text)
    expect(titles).not.toContain('All rows have valid geometry')
  })
})

describe('fieldToColumnMapping()', () => {
  it('creates a mapping', () => {
    const result = fieldToColumnMapping({
      columns: {
        ID: { column: 'id' },
        WKT: { column: 'wkt' },
        Name: { column: 'name' },
        Layer: { column: 'Layer' }
      }
    })
    const expected = new Map([
      ['ID', 'id'],
      ['WKT', 'wkt'],
      ['Name', 'name'],
      ['Layer', 'Layer']
    ])
    expect(result).toEqual(expected)
  })

  it('handles empty', () => {
    expect(fieldToColumnMapping({ columns: {} })).toStrictEqual(new Map())
  })
})

describe('fetchDatasetTypology()', () => {
  beforeEach(() => vi.resetAllMocks())

  it('uses the cached dataset service', async () => {
    platformApi.fetchDatasets.mockResolvedValue({ formattedData: [{ typology: 'geography' }] })
    const req = { locals: { requestData: { getParams: () => ({ dataset: 'tree' }) } } }
    const next = vi.fn()
    await fetchDatasetTypology(req, {}, next)
    expect(platformApi.fetchDatasets).toHaveBeenCalledWith({ dataset: 'tree' })
    expect(req.locals.datasetTypology).toBe('geography')
    expect(next).toHaveBeenCalledOnce()
  })

  it('skips fetching without a dataset', async () => {
    const req = { locals: {} }
    const next = vi.fn()
    await fetchDatasetTypology(req, {}, next)
    expect(platformApi.fetchDatasets).not.toHaveBeenCalled()
    expect(req.locals.datasetTypology).toBeNull()
    expect(next).toHaveBeenCalledOnce()
  })

  it('continues if the API fails', async () => {
    platformApi.fetchDatasets.mockRejectedValue(new Error('API unavailable'))
    const req = { locals: { requestData: { getParams: () => ({ dataset: 'tree' }) } } }
    const next = vi.fn()
    await fetchDatasetTypology(req, {}, next)
    expect(req.locals.datasetTypology).toBeNull()
    expect(next).toHaveBeenCalledOnce()
  })
})

describe('extractIssuesFromTaskLog()', () => {
  it('sets req.issues from requestData.getIssueTasks()', () => {
    const mockIssues = [
      { 'issue-type': 'missing value', field: 'reference', count: 4, severity: 'error', responsibility: 'external', summary: '4 reference values are missing' }
    ]
    const req = {
      locals: {
        requestData: { getIssueTasks: vi.fn(() => mockIssues) }
      }
    }
    const next = vi.fn()

    extractIssuesFromTaskLog(req, {}, next)

    expect(req.locals.requestData.getIssueTasks).toHaveBeenCalled()
    expect(req.issues).toBe(mockIssues)
    expect(next).toHaveBeenCalled()
  })
})

describe('aggregateIssues()', () => {
  const makeIssue = (overrides = {}) => ({
    'issue-type': 'missing value',
    field: 'reference',
    severity: 'critical',
    count: 4,
    summary: '4 reference values are missing',
    ...overrides
  })

  it('aggregates issues into tasks using pre-aggregated count', () => {
    const req = { issues: [makeIssue()] }
    aggregateIssues(req, {}, vi.fn())
    expect(req.tasks).toHaveLength(1)
    expect(req.tasks[0].count).toBe(4)
    expect(req.tasks[0].summary).toBe('4 reference values are missing')
  })

  it('defaults count to 1 when issue.count is absent (per-row issue_log path)', () => {
    const req = { issues: [makeIssue({ count: undefined })] }
    aggregateIssues(req, {}, vi.fn())
    expect(req.tasks[0].count).toBe(1)
  })

  it('increments count across duplicate issueType|field entries (per-row path)', () => {
    const req = {
      issues: [
        makeIssue({ count: undefined }),
        makeIssue({ count: undefined })
      ]
    }
    aggregateIssues(req, {}, vi.fn())
    expect(req.tasks).toHaveLength(1)
    expect(req.tasks[0].count).toBe(2)
  })

  it('excludes warning issues', () => {
    const req = { issues: [makeIssue({ severity: 'warning' })] }
    aggregateIssues(req, {}, vi.fn())
    expect(req.tasks).toHaveLength(0)
  })

  it.each(['critical', 'error'])('includes %s tasks independently of quality level', severity => {
    const req = { issues: [makeIssue({ severity, quality_criteria_level: null })] }
    aggregateIssues(req, {}, vi.fn())
    expect(req.tasks[0].severity).toBe(severity)
  })

  it('excludes internal critical tasks', () => {
    const req = { issues: [makeIssue({ responsibility: 'internal' })] }
    aggregateIssues(req, {}, vi.fn())
    expect(req.tasks).toEqual([])
  })

  it('preserves critical severity when aggregating mixed severities', () => {
    const req = { issues: [makeIssue({ severity: 'error' }), makeIssue()] }
    aggregateIssues(req, {}, vi.fn())
    expect(req.tasks[0].severity).toBe('critical')
  })

  it('calls next()', () => {
    const next = vi.fn()
    aggregateIssues({ issues: [] }, {}, next)
    expect(next).toHaveBeenCalled()
  })
})

describe('severity-based task lists', () => {
  it('blocks critical and error issues once each for statutory datasets', async () => {
    isStatutoryDataset.mockResolvedValueOnce(true).mockResolvedValueOnce(true)
    const req = {
      params: { id: '123' },
      locals: {
        requestData: {
          getParams: () => ({ organisationName: 'local-authority:ABC', dataset: 'brownfield-land' }),
          getColumnFieldLog: () => []
        }
      },
      issues: [
        { 'issue-type': 'invalid WKT', field: 'geometry', severity: 'critical', summary: 'Invalid geometry' },
        { 'issue-type': 'missing value', field: 'name', severity: 'error', summary: 'Missing names' }
      ]
    }
    aggregateIssues(req, {}, vi.fn())
    await getBlockingTasks(req, {}, vi.fn())
    await getNonBlockingTasks(req, {}, vi.fn())

    expect(req.locals.tasksBlocking.map(task => task.title.text)).toEqual(['Invalid geometry', 'Missing names'])
    expect(req.locals.tasksBlocking.every(task => task.status.tag.text === 'Must fix')).toBe(true)
    expect(req.locals.tasksNonBlocking ?? []).toEqual([])
  })

  it('blocks critical issues and missing columns, but allows error issues', async () => {
    const req = {
      params: { id: '123' },
      locals: { requestData: { getColumnFieldLog: () => [{ field: 'reference', missing: true }] } },
      issues: [
        { 'issue-type': 'invalid WKT', field: 'geometry', severity: 'critical', summary: 'Invalid geometry', quality_criteria_level: 3 },
        { 'issue-type': 'missing value', field: 'reference', severity: 'error', summary: 'Missing references', quality_criteria_level: 2 }
      ]
    }
    aggregateIssues(req, {}, vi.fn())
    await getBlockingTasks(req, {}, vi.fn())
    await getNonBlockingTasks(req, {}, vi.fn())
    expect(req.locals.tasksBlocking.map(task => task.title.text)).toEqual(['Invalid geometry', 'reference column is missing'])
    expect(req.locals.tasksBlocking.every(task => task.status.tag.text === 'Must fix')).toBe(true)
    expect(req.locals.tasksNonBlocking.map(task => task.title.text)).toEqual(['Missing references'])
    expect(req.locals.tasksNonBlocking[0].status.tag.text).toBe('Needs improving')
  })
})
