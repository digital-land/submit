import { describe, expect, it } from 'vitest'
import { setupNunjucks } from '../../src/serverSetup/nunjucks.js'
import { MiddlewareError } from '../../src/utils/errors.js'

const nunjucks = setupNunjucks({ datasetNameMapping: new Map() })

describe('render default HTTP error pages', () => {
  const statuses = [400, 404, 500, 503, 504]
  const templateContext = { supportEmail: 'foo@example.com' }

  for (const status of statuses) {
    it(`status ${status}`, () => {
      const err = new MiddlewareError(`Failed with ${status}`, status)
      const page = nunjucks.render(err.template, { err, env: 'local', showErrorDetails: true, ...templateContext })
      expect(page).toBeDefined()
      if (status !== 404) {
        expect(page).to.contain('<summary>Error details</summary>')
      } else {
        expect(page).not.to.contain('<summary>Error details</summary>')
      }
    })
  }

  it.each(['production', 'staging', 'development', 'local'])('does not include error details in %s unless enabled', (env) => {
    const err = new MiddlewareError('Failed', 500)
    const page = nunjucks.render(err.template, { err, env, ...templateContext })
    expect(page).toBeDefined()
    expect(page).not.to.contain('<summary>Error details</summary>')
    expect(page).not.to.contain(err.stack.split('\n')[1].trim())
  })

  it('escapes markup in the error and cause stacks', () => {
    const markup = '<img src=x onerror=alert(1)>'
    const cause = new Error(`cause ${markup}`)
    const err = new MiddlewareError(`message ${markup}`, 400, { cause })
    const page = nunjucks.render(err.template, { err, env: 'local', showErrorDetails: true, ...templateContext })
    expect(page).not.to.contain(markup)
    expect(page).to.contain('message &lt;img src=x onerror=alert(1)&gt;')
    expect(page).to.contain('cause &lt;img src=x onerror=alert(1)&gt;')
  })
})
