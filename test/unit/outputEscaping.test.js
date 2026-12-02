/**
 * Values from URLs, Datasette and the Platform API must be rendered as text, never as markup.
 * Each test feeds markup through one place that builds HTML and checks it comes out inert.
 */
import { describe, it, expect, vi } from 'vitest'
import { JSDOM } from 'jsdom'
import { setupNunjucks } from '../../src/serverSetup/nunjucks.js'
import { escapeHtml, externalLink, httpUrlOrNull } from '../../src/utils/html.js'
import { issueErrorMessageHtml } from '../../src/utils/utils.js'
import { jsonScript } from '../../src/filters/jsonScript.js'
import performanceDbApi from '../../src/services/performanceDbApi.js'
import { prepareTask } from '../../src/controllers/issueDetailsController.js'
import { getSetBaseSubPath } from '../../src/middleware/common.middleware.js'
import { prepareEntity } from '../../src/middleware/entityIssueDetails.middleware.js'
import { prepareEntry } from '../../src/middleware/entryIssueDetails.middleware.js'
import { constructTableParams } from '../../src/middleware/dataview.middleware.js'
import { prepareTableParams, prepareTemplateParams } from '../../src/middleware/issueTable.middleware.js'

const nunjucks = setupNunjucks({ datasetNameMapping: new Map() })

const IMG = '<img src=x onerror=alert(1)>'
const UNCLOSED_IMG = '<img src=x onerror=alert(1) '
const SCRIPT_BREAKOUT = '</script><script>alert(1)</script>'
const QUOTE_BREAKOUT = "https://example.com/?a='><img src=x onerror=alert(1)>"

/** Parses an HTML fragment and reports whether it produced any element we did not build. */
const parse = (html) => JSDOM.fragment(`<div>${html}</div>`).firstChild
const hasInjectedElement = (html) => parse(html).querySelector('img, script, svg') !== null

describe('html utils', () => {
  it('escapeHtml escapes markup and quotes', () => {
    expect(escapeHtml('<a href=\'x\' "y" &')).toBe('&lt;a href=&#39;x&#39; &quot;y&quot; &amp;')
    expect(escapeHtml(null)).toBe('')
  })

  it.each([
    ['https://example.com/a', 'https://example.com/a'],
    ['http://example.com', 'http://example.com'],
    ['javascript:alert(1)', null],
    ['data:text/html,<script>', null],
    ['/relative', null],
    [123, null]
  ])('httpUrlOrNull(%s)', (value, expected) => {
    expect(httpUrlOrNull(value)).toBe(expected)
  })

  it('externalLink keeps a quote in the URL inside the href attribute', () => {
    const html = externalLink(QUOTE_BREAKOUT, { newTab: true })
    const link = parse(html).querySelector('a')
    expect(hasInjectedElement(html)).toBe(false)
    expect(link.getAttributeNames().sort()).toEqual(['aria-label', 'href', 'rel', 'target'])
    expect(link.getAttribute('href')).toBe(QUOTE_BREAKOUT)
    expect(link.textContent).toBe(QUOTE_BREAKOUT)
  })

  it('externalLink renders non-http values as text, not links', () => {
    const html = externalLink('javascript:alert(1)')
    expect(parse(html).querySelector('a')).toBeNull()
    expect(parse(html).textContent).toBe('javascript:alert(1)')
  })

  it('issueErrorMessageHtml escapes the value and the message', () => {
    const html = issueErrorMessageHtml(IMG, IMG)
    expect(hasInjectedElement(html)).toBe(false)
    expect(parse(html).textContent).toBe(IMG + IMG)
  })
})

describe('jsonScript filter', () => {
  it('cannot close the script element and round-trips the value', () => {
    const value = [{ geo: SCRIPT_BREAKOUT, reference: '<b>&\u2028' }]
    const json = String(jsonScript(value))
    expect(json).not.toMatch(/[<>&\u2028\u2029]/)
    expect(JSON.parse(json)).toEqual(value)
  })

  it('keeps map data inside the inline script on the issue details page', () => {
    const html = nunjucks.renderString('<script>window.serverContext = { geometries: {{ geometries | jsonScript }} }</script>', {
      geometries: [{ type: 'point', reference: SCRIPT_BREAKOUT, geo: 'POINT (0 0)' }]
    })
    const document = new JSDOM(html, { runScripts: 'dangerously' }).window.document
    expect(document.querySelectorAll('script')).toHaveLength(1)
    expect(document.defaultView.serverContext.geometries[0].reference).toBe(SCRIPT_BREAKOUT)
  })
})

describe('task messages', () => {
  it('getTaskMessage escapes issue type and field in html format', () => {
    const unknownType = performanceDbApi.getTaskMessage({ issue_type: IMG, num_issues: 1, field: 'name', format: 'html' })
    expect(hasInjectedElement(unknownType)).toBe(false)

    const known = performanceDbApi.getTaskMessage({ issue_type: 'invalid flag', num_issues: 2, field: IMG, format: 'html' })
    expect(hasInjectedElement(known)).toBe(false)
    expect(parse(known).querySelector('span.column-name').textContent).toBe(IMG)
  })

  it('getTaskMessage text format is unchanged (escaped later by the template)', () => {
    expect(performanceDbApi.getTaskMessage({ issue_type: 'other type', num_issues: 1, field: 'name' }))
      .toBe('1 issue of type other type')
  })

  it.each(['missing column', IMG])('check journey task message escapes the field for issue type %s', (issueType) => {
    const req = {
      locals: {},
      aggregatedTasks: new Map([[`${issueType}|f`, { field: IMG, issueType, count: 1 }]]),
      params: { issueType, field: 'f' },
      totalRows: 10
    }
    prepareTask(req, {}, vi.fn())
    expect(hasInjectedElement(req.locals.task.message)).toBe(false)
  })
})

describe('organisation issue pages', () => {
  it('baseSubpath URL-encodes every segment', () => {
    const req = { params: { lpa: 'local-authority:X', dataset: 'tree', issue_type: "a'><b", issue_field: 'f' } }
    getSetBaseSubPath(['data'])(req, {}, vi.fn())
    expect(req.baseSubpath).toBe("/organisations/local-authority%3AX/tree/a'%3E%3Cb/f/data")
  })

  it('issue table reference link keeps the path inside the href and gives the map plain text', () => {
    const req = {
      issueEntities: [{ entity: 1, reference: IMG, point: 'POINT (0 0)' }],
      issues: [{ entity: 1, field: 'reference', issue_type: 'missing value' }],
      uniqueDatasetFields: ['reference', 'point'],
      dataRange: { minRow: 0, maxRow: 10 },
      baseSubpath: "/organisations/x/y/z'onmouseover='alert(1)",
      params: { issue_type: 'missing value' }
    }
    prepareTableParams(req, {}, vi.fn())
    const { html, referenceText } = req.tableParams.rows[0].columns.reference
    const link = parse(html).querySelector('a')
    expect(hasInjectedElement(html)).toBe(false)
    expect(link.getAttributeNames()).toEqual(['href'])
    expect(link.textContent).toBe(IMG)
    expect(referenceText).toBe(IMG)

    prepareTemplateParams(req, {}, vi.fn())
    expect(req.templateParams.geometries[0].reference).toBe(IMG)
  })

  it('entity issue details escape every field value, with or without an issue', () => {
    const req = {
      issueEntities: [{ entity: 1, name: IMG, notes: IMG, reference: IMG, point: 'POINT (0 0)' }],
      issues: [{ entity: 1, field: 'notes', message: IMG, value: IMG }, { entity: 1, field: 'other', message: IMG, value: IMG }],
      specification: { fields: [{ field: 'name' }, { field: 'notes' }, { field: 'reference' }, { field: 'point' }] },
      parsedParams: { pageNumber: 1, issue_type: 'missing value' }
    }
    prepareEntity(req, {}, vi.fn())
    for (const field of req.entry.fields) {
      expect(hasInjectedElement(field.value.html), field.key.text).toBe(false)
    }
    expect(req.entry.geometries[0].reference).toBe(IMG)
  })

  it('entry issue details escape the endpoint URL and issue value', () => {
    const req = {
      resources: [{ endpoint_url: QUOTE_BREAKOUT }],
      entryIssues: [{ entry_number: 1, line_number: 2, field: 'f', issue_type: 't', message: IMG, value: IMG }]
    }
    prepareEntry(req, {}, vi.fn())
    for (const field of req.entry.fields) {
      expect(hasInjectedElement(field.value.html ?? ''), field.key.text).toBe(false)
    }
  })

  it('data table links keep a quote in the URL inside the href', () => {
    const url = "https://example.com/?a='onmouseover='alert(1)"
    const req = { entities: [{ url_field: url }], uniqueDatasetFields: ['url_field'] }
    constructTableParams(req, {}, vi.fn())
    const link = parse(req.tableParams.rows[0].columns.url_field.html).querySelector('a')
    expect(link.getAttribute('href')).toBe(url)
    expect(link.getAttribute('onmouseover')).toBeNull()
  })
})

describe('templates', () => {
  it('table component escapes a value with an unclosed tag in an error cell', () => {
    const html = nunjucks.renderString(
      '{% from "components/table.html" import table %}{{ table(params) }}',
      {
        params: {
          columns: ['notes'],
          fields: ['notes'],
          rows: [{ columns: { notes: { value: UNCLOSED_IMG, error: { message: IMG } } } }]
        }
      }
    )
    expect(new JSDOM(html).window.document.querySelector('img')).toBeNull()
  })

  it('endpoint error page escapes the endpoint URL', () => {
    const html = nunjucks.renderString(
      '{% from "govuk/components/summary-list/macro.njk" import govukSummaryList %}' +
      "{{ govukSummaryList({ rows: [{ key: { text: 'Endpoint URL' }, value: { html: '<code>' + (url | escape) + '</code>' } }] }) }}",
      { url: QUOTE_BREAKOUT }
    )
    expect(new JSDOM(html).window.document.querySelector('img')).toBeNull()
  })
})
