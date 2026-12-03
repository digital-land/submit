import { describe, it, expect } from 'vitest'
import express from 'express'
import request from 'supertest'
import cookieRouter from '../../src/routes/cookies.js'

describe('cookies route', () => {
  const buildApp = () => {
    const app = express()

    // Return the template name rather than rendering it.
    app.use((req, res, next) => {
      res.render = template => res.send(template)
      next()
    })

    app.use('/cookies', cookieRouter)
    return app
  }

  it('renders the cookies page without setting any cookies', async () => {
    const res = await request(buildApp()).get('/cookies').expect(200)

    expect(res.text).toBe('cookies.html')
    expect(res.headers['set-cookie']).toBeUndefined()
  })
})
