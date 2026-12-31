import { beforeEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import cookieParser from 'cookie-parser'
import session from 'express-session'
import request from 'supertest'
import ipInformation from '../../src/routes/ipInformation.js'
import checkWizard from '../../src/routes/form-wizard/check/index.js'
import SubmitUrlController from '../../src/controllers/submitUrlController.js'
import { checkForErroredResponse } from '../../src/controllers/resultsController.js'
import { sendIpInformation } from '../../src/services/ipInformationService.js'
import { setupNunjucks } from '../../src/serverSetup/nunjucks.js'

vi.mock('../../src/services/datasette.js', () => ({ default: { runQuery: vi.fn().mockResolvedValue({ formattedData: [] }) } }))

vi.mock('../../src/services/ipInformationService.js', () => ({ sendIpInformation: vi.fn() }))

const sendPath = '/check/ip-address-information/send'
const confirmationPath = '/check/ip-address-information/confirmation'

// Not a gov.uk address: any verified sign-in address is accepted.
const email = 'user@supplier.example.com'

function app () {
  const app = express()
  app.use(cookieParser())
  app.use(express.urlencoded({ extended: false }))
  app.use(session({ secret: 'isolated-test-session', resave: false, saveUninitialized: true }))
  setupNunjucks({ app, datasetNameMapping: new Map() })
  app.use((req, res, next) => {
    Object.assign(res.locals, { signedIn: true, signedInEmail: email })
    next()
  })
  app.use('/check/ip-address-information', ipInformation)
  app.use('/check', checkWizard)
  app.use((err, req, res, next) => {
    if (err.template) return res.status(err.statusCode).render(err.template, { err })
    res.status(500).send(err.message)
  })
  return app
}

async function enter (agent) {
  await agent.get('/check/url')
  const response = await agent.post('/check/url').type('form').send({ url: 'https://example.gov.uk/data.csv' })
  expect(response.status, response.text).toBe(403)
}

beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(SubmitUrlController, 'localUrlValidation').mockResolvedValue('restricted403')
  sendIpInformation.mockReset().mockResolvedValue(undefined)
})

describe('IP information journey', () => {
  it('sends to the signed-in address and refreshes confirmation without resending', async () => {
    const agent = request.agent(app())
    await enter(agent)
    const response = await agent.get(sendPath)
    expect(response.headers.location).toBe(confirmationPath)
    for (let i = 0; i < 2; i++) {
      const confirmation = await agent.get(confirmationPath)
      expect(confirmation.text).toContain(`IP addresses to ${email}.`)
      expect(confirmation.text).toContain('Check your email')
    }
    expect(sendIpInformation).toHaveBeenCalledExactlyOnceWith(email)
  })

  it('offers a retry when Notify fails', async () => {
    sendIpInformation.mockRejectedValueOnce(new Error('unavailable'))
    const agent = request.agent(app())
    await enter(agent)
    const response = await agent.get(sendPath)
    expect(response.status).toBe(422)
    expect(response.text).toContain('We could not send the information')
    expect(response.text).toContain(`href="${sendPath}"`)
    expect((await agent.get(confirmationPath)).headers.location).toBe(sendPath)
    expect((await agent.get(sendPath)).headers.location).toBe(confirmationPath)
  })

  it('requires a 403 session before sending or confirming', async () => {
    const agent = request.agent(app())
    expect((await agent.get(sendPath)).headers.location).toBe('/check/url')
    expect((await agent.get(confirmationPath)).headers.location).toBe('/check/url')
    expect(sendIpInformation).not.toHaveBeenCalled()
  })

  it.each([403, '403'])('enables the journey for backend error code %j', async errCode => {
    const session = {}
    const next = vi.fn()
    await checkForErroredResponse({
      session,
      locals: { requestData: { response: { error: { errCode, errMsg: 'Forbidden' } }, getParams: () => ({}) } }
    }, {}, next)
    expect(session.ipInformation).toEqual({ organisationId: undefined, organisationName: undefined })
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ template: 'check/error-redirect.html' }))
  })
})
