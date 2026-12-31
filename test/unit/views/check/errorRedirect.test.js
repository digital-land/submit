import { describe, expect, it } from 'vitest'
import { setupNunjucks } from '../../../../src/serverSetup/nunjucks.js'

const nunjucks = setupNunjucks({ datasetNameMapping: new Map() })

const renderError = (errorDetail, organisation = {}, context = {}) => nunjucks.render('check/error-redirect.html', {
  err: {
    message: 'A user-facing message that may change',
    errorDetail,
    ...organisation
  },
  ...context
})

describe('check error redirect page', () => {
  it('uses the exception type for SSL certificate errors', () => {
    const html = renderError({ exceptionType: 'SSLCertVerificationError' })

    expect(html).toContain('We could not verify the Secure Sockets Layer (SSL) certificate')
  })

  it('renders the dedicated 403 page and LPA overview link', () => {
    const html = renderError({ errCode: '403', contentType: 'text/html' }, {
      organisationId: 'local-authority:ABC',
      organisationName: 'Example Council'
    })

    expect(html).toContain('We cannot access your endpoint URL')
    expect(html).toContain('host the URL on a server that does not block access due to set permissions')
    expect(html).toContain('remove any bot protection that blocks automated downloads')
    expect(html).toContain('returned a 403 response')
    expect(html).toContain('digitalland@communities.gov.uk')
    expect(html).toContain('href="/organisations/local-authority%3AABC"')
    expect(html).toContain('Return to Example Council overview')
    expect(html).not.toContain('There’s a problem')
  })

  it.each([
    [true, 'We can send them to your work email address', '/check/ip-address-information/send'],
    [false, 'verify your work email address by signing in to Internal Access', '/auth/login?returnTo=/check/ip-address-information/send']
  ])('offers the right next step on the 403 page when signedIn is %s', (signedIn, text, href) => {
    const html = renderError({ errCode: '403' }, {}, { signedIn })

    expect(html).toContain(text)
    expect(html).toContain(`href="${href}"`)
  })

  it('uses the content type for HTML responses', () => {
    const html = renderError({ contentType: 'text/html; charset=UTF-8' })

    expect(html).toContain('The URL returns a HTML webpage')
  })

  it('uses the error code and plugin for ArcGIS layer errors', () => {
    const html = renderError({ errCode: '200', plugin: 'arcgis' })

    expect(html).toContain('The URL you have provided is an ArcGIS link, which is not the data layer')
    expect(html).not.toContain('contact support')
  })
})
