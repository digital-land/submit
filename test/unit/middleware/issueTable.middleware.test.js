import { describe, it, expect, vi } from 'vitest'
import { issueTypeAndFieldShouldRedirect, notIssueHasEntity, prepareTableParams, prepareTemplateParams, redirectToEntityView, setRecordCount } from '../../../src/middleware/issueTable.middleware'

vi.mock('../../../src/services/performanceDbApi.js')

describe('issueTableMiddleware', () => {
  describe('set record count', () => {
    it('sets req.recordCount to the length of req.issues', () => {
      const req = { issues: [{}, {}, {}] }
      const res = {}
      const next = vi.fn()

      setRecordCount(req, res, next)

      expect(req.recordCount).toBe(3)
      expect(next).toHaveBeenCalledTimes(1)
    })

    it('sets the record count to 0 if req.issues is undefined', () => {
      const req = {}
      const res = {}
      const next = vi.fn()

      setRecordCount(req, res, next)

      expect(req.recordCount).toBe(0)
      expect(next).toHaveBeenCalledTimes(1)
    })

    it('sets the record count to 0 if req.issues is null', () => {
      const req = { issues: null }
      const res = {}
      const next = vi.fn()

      setRecordCount(req, res, next)

      expect(req.recordCount).toBe(0)
      expect(next).toHaveBeenCalledTimes(1)
    })
  })

  describe('prepareTableParams', () => {
    it.each(['159', '', null, 0])('displays the matching issue value %s instead of the processed date', value => {
      const req = {
        issueEntities: [{ entity: 7010005026, 'entry-number': 9, 'entry-date': '2025-03-21' }],
        issues: [
          { entity: 7010005026, entry_number: 8, field: 'entry-date', issue_type: 'invalid date', value: 'other row' },
          { entity: 7010005026, entry_number: 9, field: 'entry-date', issue_type: 'invalid date', value }
        ],
        uniqueDatasetFields: ['entry-date'],
        dataRange: { minRow: 0, maxRow: 10 }
      }
      prepareTableParams(req, {}, vi.fn())
      expect(req.tableParams.rows[0].columns['entry-date']).toEqual({ value, error: { message: 'invalid date' } })
    })

    it('shows the issue geometry while retaining processed geometry for the map', () => {
      const req = {
        issueEntities: [{ entity: 1, point: 'POINT (0 0)' }],
        issues: [{ entity: 1, field: 'point', issue_type: 'invalid geometry', value: 'invalid point' }],
        uniqueDatasetFields: ['point'],
        dataRange: { minRow: 0, maxRow: 10 },
        params: { issue_type: 'invalid geometry' }
      }
      prepareTableParams(req, {}, vi.fn())
      expect(req.tableParams.rows[0].columns.point.html).toBe('<span>invalid point</span>')
      prepareTemplateParams(req, {}, vi.fn())
      expect(req.templateParams.geometries[0].geo).toBe('POINT (0 0)')
    })

    it('adds a column for an issue on a field that is not displayed, so the row is still shown', () => {
      const value = 'http://opendatacommunities.org/id/geography/administration/nmd/E07000100'
      const req = {
        issueEntities: [{ entity: 1742531, 'entry-number': 68, reference: 'BDB/63103' }],
        issues: [{ entity: 1742531, entry_number: 68, field: 'organisation', issue_type: 'invalid organisation', value }],
        uniqueDatasetFields: ['reference'],
        dataRange: { minRow: 0, maxRow: 10 },
        baseSubpath: '/organisations/local-authority:BAN/brownfield-land'
      }
      prepareTableParams(req, {}, vi.fn())
      expect(req.tableParams.columns).toEqual(['reference', 'organisation'])
      expect(req.tableParams.rows).toHaveLength(1)
      expect(req.tableParams.rows[0].columns.organisation).toEqual({ value, error: { message: 'invalid organisation' } })
      // the shared field list must not be mutated
      expect(req.uniqueDatasetFields).toEqual(['reference'])
    })

    const req = {
      entities: [
        { entity: 'entity1', reference: 'entity1', name: 'Name 1', amount: 100 },
        { entity: 'entity2', reference: 'entity2', name: 'Name 2', amount: 200 },
        { entity: 'entity3', reference: 'entity3', name: 'Name 3', amount: 300 }
      ],
      issueEntities: [
        { entity: 'entity1', reference: 'entity1', name: 'Name 1', amount: 100 },
        { entity: 'entity2', reference: 'entity2', name: 'Name 2', amount: 200 }
      ],
      issues: [
        { entity: 'entity1', field: 'amount', issue_type: 'Invalid Amount' },
        { entity: 'entity2', field: 'name', issue_type: 'Invalid Name' }
      ],
      uniqueDatasetFields: ['reference', 'name', 'amount'],
      dataRange: {
        minRow: 0,
        maxRow: 50,
        totalRows: 3,
        maxPageNumber: 1,
        pageLength: 50
      },
      params: {
        lpa: 'lpa-value',
        dataset: 'dataset-value',
        issue_type: 'issue-type-value',
        issue_field: 'issue-field-value'
      },
      baseSubpath: '/organisations/lpa-value/dataset-value/issue-type-value/issue-field-value'
    }

    it('correctly sets tableParams.fields', async () => {
      const reqCopy = JSON.parse(JSON.stringify(req))
      const next = vi.fn()

      await prepareTableParams(reqCopy, {}, next)

      expect(reqCopy.tableParams).toHaveProperty('fields')
      expect(reqCopy.tableParams.fields).toEqual(['reference', 'name', 'amount'])
    })

    it('correctly sets tableParams.columns', async () => {
      const reqCopy = JSON.parse(JSON.stringify(req))
      const next = vi.fn()

      await prepareTableParams(reqCopy, {}, next)

      expect(reqCopy.tableParams).toHaveProperty('columns')
      expect(reqCopy.tableParams.columns).toHaveLength(3)
      expect(reqCopy.tableParams.columns).toEqual(['reference', 'name', 'amount'])
    })

    it('filters out rows without errors', async () => {
      const reqCopy = JSON.parse(JSON.stringify(req))
      const next = vi.fn()

      await prepareTableParams(reqCopy, {}, next)

      expect(reqCopy.tableParams.rows).toHaveLength(2)
    })

    it('correctly formats row values', async () => {
      const reqCopy = JSON.parse(JSON.stringify(req))
      const next = vi.fn()

      await prepareTableParams(reqCopy, {}, next)

      const expectedRows = [
        {
          columns: {
            reference: {
              html: '<a href="/organisations/lpa-value/dataset-value/issue-type-value/issue-field-value/entity/1">entity1</a>',
              referenceText: 'entity1',
              error: undefined
            },
            name: {
              value: 'Name 1',
              error: undefined
            },
            amount: {
              value: 100,
              error: {
                message: 'Invalid Amount'
              }
            }
          }
        },
        {
          columns: {
            reference: {
              html: '<a href="/organisations/lpa-value/dataset-value/issue-type-value/issue-field-value/entity/2">entity2</a>',
              referenceText: 'entity2',
              error: undefined
            },
            name: {
              value: 'Name 2',
              error: {
                message: 'Invalid Name'
              }
            },
            amount: {
              value: 200,
              error: undefined
            }
          }
        }
      ]

      expect(reqCopy.tableParams.rows).toEqual(expectedRows)
    })
  })

  describe('prepareTemplateParams', () => {
    it('should set templateParams object with all required props', () => {
      const req = {
        tableParams: { rows: [] },
        orgInfo: { organisation: 'some-org-info' },
        dataset: { dataset: 'some-dataset' },
        errorSummary: 'some-error-summary',
        params: { issue_type: 'some-issue-type' },
        pagination: {},
        dataRange: {}
      }
      const res = {}
      const next = function () {}

      prepareTemplateParams(req, res, next)

      expect(req.templateParams).to.be.an('object')
      expect(req.templateParams).to.haveOwnProperty('tableParams')
      expect(req.templateParams).to.haveOwnProperty('organisation')
      expect(req.templateParams).to.haveOwnProperty('dataset')
      expect(req.templateParams).to.haveOwnProperty('errorSummary')
      expect(req.templateParams).to.haveOwnProperty('issueType')
      expect(req.templateParams).to.haveOwnProperty('pagination')
      expect(req.templateParams).to.haveOwnProperty('dataRange')
    })
  })

  describe('notIssueHasEntity', () => {
    it('should return true if there are no issues', () => {
      const req = { issues: [] }
      const res = {}
      const next = function () {}

      expect(notIssueHasEntity(req, res, next)).toEqual(true)
    })

    it('should return false if there are issues', () => {
      const req = { issues: [{ entity: 'some-entity' }] }
      const res = {}
      const next = function () {}

      expect(notIssueHasEntity(req, res, next)).toEqual(false)
    })

    it('should not modify the request object', () => {
      const req = { issues: [{ entity: 'some-entity' }] }
      const res = {}
      const next = function () {}

      notIssueHasEntity(req, res, next)

      expect(req.issues).toHaveLength(1)
    })
  })

  describe('issueTypeAndFieldShouldRedirect', () => {
    it('should redirect when matching issue type and field are found', () => {
      const req = {
        params: { issue_type: 'missing value', issue_field: 'reference' }
      }
      const res = {}

      expect(issueTypeAndFieldShouldRedirect(req, res, vi.fn())).toEqual(true)
    })

    it('should not redirect when no matching issue type and field are found', () => {
      const req = {
        params: { issue_type: 'some-other-type', issue_field: 'some-other-field' }
      }
      const res = {}

      expect(issueTypeAndFieldShouldRedirect(req, res, vi.fn())).toEqual(false)
    })

    it('should not redirect when issue type is not provided', () => {
      const req = {
        params: { issue_field: 'some-field' }
      }
      const res = {}

      expect(issueTypeAndFieldShouldRedirect(req, res, vi.fn())).toEqual(false)
    })

    it('should not redirect when issue field is not provided', () => {
      const req = {
        params: { issue_type: 'some-type' }
      }
      const res = {}

      expect(issueTypeAndFieldShouldRedirect(req, res, vi.fn())).toEqual(false)
    })

    it('should redirect when reference values are not unique', () => {
      const req = {
        params: { issue_type: 'reference values are not unique', issue_field: 'reference' }
      }
      const res = {}

      expect(issueTypeAndFieldShouldRedirect(req, res, vi.fn())).toEqual(true)
    })

    it('should redirect when unknown entity - missing reference', () => {
      const req = {
        params: { issue_type: 'unknown entity - missing reference', issue_field: 'entity' }
      }
      const res = {}

      expect(issueTypeAndFieldShouldRedirect(req, res, vi.fn())).toEqual(true)
    })
  })

  describe('redirectToEntityView', () => {
    it('should redirect to the correct URL', async () => {
      const req = {
        params: {
          lpa: 'some-lpa',
          dataset: 'some-dataset',
          issue_type: 'some-issue-type',
          issue_field: 'some-issue-field'
        }
      }
      const res = { redirect: vi.fn() }

      await redirectToEntityView(req, res, vi.fn())

      expect(res.redirect).toHaveBeenCalledTimes(1)
      expect(res.redirect).toHaveBeenCalledWith(`/organisations/${req.params.lpa}/${req.params.dataset}/${req.params.issue_type}/${req.params.issue_field}/entry`)
    })

    it('should not call next when redirecting', async () => {
      const req = {
        params: {
          lpa: 'some-lpa',
          dataset: 'some-dataset',
          issue_type: 'some-issue-type',
          issue_field: 'some-issue-field'
        }
      }
      const res = { redirect: vi.fn() }
      const next = vi.fn()

      await redirectToEntityView(req, res, next)

      expect(next).not.toHaveBeenCalled()
    })
  })
})
