import { describe, expect, it } from 'vitest'
import { JSDOM } from 'jsdom'
import express from 'express'
import request from 'supertest'
import { setupNunjucks } from '../../../src/serverSetup/nunjucks.js'

const nunjucks = setupNunjucks({ datasetNameMapping: new Map() })
const header = context => new JSDOM(nunjucks.render('components/app-header.html', context)).window.document

describe('header account links', () => {
  it('offers sign-in with the current page as the return destination', () => {
    const returnTo = '/organisations/local-authority:ABC?dataset=tree&tab=issues'
    const document = header({ signInReturnTo: returnTo, organisation: { organisation: 'local-authority:ABC', name: 'Test Council' } })
    const link = document.querySelector('.app-header__account a')
    expect(link.textContent).toBe('Sign in')
    expect(new URL(link.getAttribute('href'), 'https://submit.example').searchParams.get('returnTo')).toBe(returnTo)
    expect(new URL(link.getAttribute('href'), 'https://submit.example').searchParams.get('orgId')).toBe('local-authority:ABC')
  })

  it('does not replace the pending return destination on authentication pages', () => {
    const document = header({})
    expect(document.querySelector('.app-header__account a').getAttribute('href')).toBe('/auth')
  })

  it('submits sign-out directly with a link-styled control', () => {
    const document = header({ signedIn: true, signedInEmail: 'user@council.gov.uk', logoutCsrf: 'logout-token' })
    expect(document.querySelector('.app-header__account').textContent).toContain('user@council.gov.uk')
    const form = document.querySelector('form.app-header__account')
    expect(form.getAttribute('action')).toBe('/auth/logout')
    expect(form.getAttribute('method')).toBe('post')
    expect(form.querySelector('input[name="csrfToken"]').value).toBe('logout-token')
    expect(form.querySelector('button.govuk-link').textContent).toBe('Sign out')
  })

  it('sets the return destination from the request without leaking it onto auth pages', async () => {
    const app = express()
    setupNunjucks({ app, datasetNameMapping: new Map() })
    app.get('*', (req, res) => res.render('components/app-header.html'))
    const returnTo = '/organisations/local-authority:ABC?dataset=tree&tab=issues'
    const page = await request(app).get(returnTo).expect(200)
    const link = new JSDOM(page.text).window.document.querySelector('.app-header__account a')
    expect(new URL(link.getAttribute('href'), 'https://submit.example').searchParams.get('returnTo')).toBe(returnTo)

    const authPage = await request(app).get('/auth').expect(200)
    expect(new JSDOM(authPage.text).window.document.querySelector('.app-header__account a').getAttribute('href')).toBe('/auth')
  })
})
