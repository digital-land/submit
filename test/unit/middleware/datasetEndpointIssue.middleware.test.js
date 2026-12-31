import { describe, expect, it, vi } from 'vitest'
import { prepareDatasetEndpointIssueTemplateParams, renderDatasetEndpointIssueError } from '../../../src/middleware/datasetEndpointIssue.middleware.js'
import '../../../src/types/datasette.js'

/** @type {{orgInfo: Types.OrgInfo, dataset: Types.DatasetInfo, source: Types.Source}} */
const reqTemplate = {
  orgInfo: { name: 'Example Organisation', organisation: 'ORG' },
  dataset: { name: 'Example Dataset', dataset: 'some-dataset' },
  source: {
    endpoint: 'foo',
    endpoint_url: 'http://example.com/resource',
    status: null,
    last_200_date: '2024-12-10',
    exception: 'Connection Error',
    latest_log_entry_date: '2024-09-09',
    resource_start_date: '2024-09-09',
    documentation_url: 'http://example.com/resource-docs'
  }
}

describe('The middleware', () => {
  it.each([403, '403'])('renders the dedicated 403 page for status %j', (status) => {
    const req = {
      ...structuredClone(reqTemplate),
      source: { ...reqTemplate.source, status },
      session: {}
    }
    const res = { render: vi.fn(), set: vi.fn() }
    const next = vi.fn()

    renderDatasetEndpointIssueError(req, res, next)

    expect(res.render).toHaveBeenCalledWith('check/error-redirect.html', {
      err: {
        errorDetail: { errCode: '403' },
        organisationId: 'ORG',
        organisationName: 'Example Organisation'
      }
    })
    expect(req.session.ipInformation).toEqual({
      organisationId: 'ORG',
      organisationName: 'Example Organisation'
    })
    expect(res.set).toHaveBeenCalledWith('Cache-Control', 'no-store')
    expect(next).not.toHaveBeenCalled()
  })

  it.each([404, '500', '', null])('keeps the generic page for status %j', (status) => {
    const req = { ...structuredClone(reqTemplate), session: {} }
    req.source.status = status
    req.dataset.collection = 'some-collection'
    const res = { render: vi.fn(), set: vi.fn() }
    const next = vi.fn()

    prepareDatasetEndpointIssueTemplateParams(req, res, vi.fn())
    renderDatasetEndpointIssueError(req, res, next)

    expect(req.session.ipInformation).toBeUndefined()
    expect(next).not.toHaveBeenCalled()
    expect(res.render).toHaveBeenCalledExactlyOnceWith('organisations/http-error.html', expect.anything())
  })

  it('shows the generic page for an endpoint that has never been collected successfully', () => {
    const req = { ...structuredClone(reqTemplate), session: {} }
    Object.assign(req.source, { status: '', last_200_date: null })
    req.dataset.collection = 'some-collection'
    const res = { render: vi.fn() }
    const next = vi.fn()

    prepareDatasetEndpointIssueTemplateParams(req, res, vi.fn())
    renderDatasetEndpointIssueError(req, res, next)

    expect(next).not.toHaveBeenCalled()
    expect(res.render).toHaveBeenCalledExactlyOnceWith('organisations/http-error.html', expect.objectContaining({
      errorData: expect.objectContaining({ latest_200_date: null })
    }))
  })

  it('prepares template params', ({ expect }) => {
    const req = structuredClone(reqTemplate)
    prepareDatasetEndpointIssueTemplateParams(req, {}, () => {})

    expect(req.templateParams).toStrictEqual({
      organisation: req.orgInfo,
      dataset: req.dataset,
      errorData: {
        endpoint_url: req.source.endpoint_url,
        http_status: req.source.status,
        latest_log_entry_date: req.source.latest_log_entry_date,
        latest_200_date: '2024-12-10'
      }
    })
  })
})
