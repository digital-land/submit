import { Router } from 'express'
import { timingSafeEqual } from 'node:crypto'
import { ACCESS_TOKEN_COOKIE, authenticationDisabled, safeReturnPath, tokenCookieOptions, tokenFingerprint } from '../services/userIdentity.js'
import { createOidc, IdentityProviderUnavailableError, InteractionRequiredError } from '../services/oidc.js'
import { createOptionalUser } from '../middleware/auth.middleware.js'
import { orgIdToName } from '../utils/orgIdToName.js'
import config from '../../config/index.js'
import logger from '../utils/logger.js'

const save = session => new Promise((resolve, reject) => session.save(err => err ? reject(err) : resolve()))
const wrap = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next)

export function createAuthRouter ({ oidc = createOidc() } = {}) {
  const startLogin = async (req, res, silent = false) => {
    const { transaction, url } = await oidc.start({ silent })
    req.session.oidc = { ...transaction, silent, returnTo: safeReturnPath(req.session.authReturnTo), backTo: req.session.authBackTo, orgId: req.session.authOrgId }
    await save(req.session)
    res.redirect(url)
  }
  const router = Router()
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store')
    res.set('Referrer-Policy', 'no-referrer')
    next()
  })
  router.get('/', createOptionalUser(oidc), wrap(async (req, res) => {
    if (req.query.returnTo !== undefined) {
      req.session.authReturnTo = safeReturnPath(req.query.returnTo)
      req.session.authBackTo = req.session.authReturnTo
      req.session.authOrgId = typeof req.query.orgId === 'string' ? req.query.orgId : undefined
    }
    if (!res.locals.signedIn && !authenticationDisabled() && !(req.session.authSilentCheckedUntil > Date.now())) {
      // Avoid redirect loops when IA needs interaction or cannot be reached.
      req.session.authSilentCheckedUntil = Date.now() + 60_000
      try { return await startLogin(req, res, true) } catch {
        logger.warn('Internal Access session check unavailable; offering sign-in')
      }
    }
    const path = safeReturnPath(req.session.authReturnTo)
    const orgId = new URL(path, 'https://submit.invalid').searchParams.get('orgId') || req.session.authOrgId
    const mappedName = orgId && orgIdToName(orgId)
    const organisationName = (mappedName !== orgId && mappedName) || req.session['hmpo-wizard-check-wizard']?.lpa || 'your organisation'
    res.render('auth/intro.html', { organisationName, signedInEmail: res.locals.signedInEmail, continueUrl: res.locals.signedIn ? path : '/auth/login', options: { lastPage: req.session.authBackTo || '/' } })
  }))
  router.get('/login', wrap(async (req, res) => {
    // Pages that explain sign-in themselves link here directly, skipping the intro page.
    if (req.query.returnTo !== undefined) req.session.authReturnTo = safeReturnPath(req.query.returnTo)
    try {
      await startLogin(req, res)
    } catch {
      logger.error('Internal Access sign-in could not be started')
      res.status(503).render('auth/error.html', { unavailable: true })
    }
  }))
  router.get('/callback', wrap(async (req, res) => {
    const transaction = req.session.oidc
    // Only the provider's redirect for this sign-in, identified by its state, may consume it.
    if (!transaction || req.query.state !== transaction.state) {
      logger.warn('Internal Access callback ignored: no matching sign-in in progress')
      return res.status(400).render('auth/error.html', { unavailable: false })
    }
    // Claim it before the token exchange starts, so it can only be used once.
    delete req.session.oidc
    await save(req.session)
    try {
      if (!transaction || transaction.expiresAt <= Date.now()) throw new Error('Expired login')
      const url = new URL(oidc.callbackUrl)
      url.search = new URL(req.originalUrl, url).search
      const { user, accessToken } = await oidc.finish(url, transaction)
      // Leave room for cookie attributes within the browser's 4 KB cookie limit.
      if (encodeURIComponent(accessToken).length > 3500 || user.expiresAt <= Date.now()) throw new Error('Invalid token lifetime or size')
      const journey = Object.fromEntries(Object.entries(req.session).filter(([key]) =>
        key.startsWith('hmpo-wizard-') || key.startsWith('hmpo-journey-') || ['checkRequestId', 'ipInformation', 'exists'].includes(key)))
      await new Promise((resolve, reject) => req.session.regenerate(err => err ? reject(err) : resolve()))
      Object.assign(req.session, journey, { auth: { sub: user.sub, expiresAt: user.expiresAt, tokenHash: tokenFingerprint(accessToken) } })
      if (transaction.silent) {
        req.session.authReturnTo = safeReturnPath(transaction.returnTo)
        req.session.authBackTo = transaction.backTo
        req.session.authOrgId = transaction.orgId
        req.session.authSilentCheckedUntil = Date.now() + 60_000
      }
      await save(req.session)
      res.cookie(ACCESS_TOKEN_COOKIE, accessToken, { ...tokenCookieOptions(config.secureCookies), maxAge: user.expiresAt - Date.now() })
      res.redirect(transaction.silent ? '/auth' : safeReturnPath(transaction.returnTo))
    } catch (error) {
      if (transaction?.silent && (error instanceof InteractionRequiredError || error instanceof IdentityProviderUnavailableError)) {
        if (error instanceof IdentityProviderUnavailableError) logger.warn('Internal Access session check unavailable; offering sign-in')
        req.session.authSilentCheckedUntil = Date.now() + 60_000
        await save(req.session)
        return res.redirect('/auth')
      }
      // Provider errors can contain codes/tokens. Never forward them to logging middleware.
      const unavailable = error instanceof IdentityProviderUnavailableError
      if (unavailable) logger.error('Internal Access callback failed: provider unavailable')
      else logger.warn('Internal Access callback rejected: login could not be completed')
      res.status(unavailable ? 503 : 400).render('auth/error.html', { unavailable })
    }
  }))
  // Retry provider logout only after the local session has already been cleared.
  router.get('/logout', wrap(async (req, res) => {
    if (req.session.auth) return res.redirect('/')
    try {
      res.redirect(await oidc.logoutUrl())
    } catch {
      res.status(503).render('auth/logout.html', { unavailable: true })
    }
  }))
  router.post('/logout', wrap(async (req, res) => {
    const expected = req.session.logoutCsrf
    const received = req.body?.csrfToken
    if (typeof received !== 'string' || !expected || Buffer.byteLength(received) !== Buffer.byteLength(expected) ||
        !timingSafeEqual(Buffer.from(received), Buffer.from(expected))) return res.sendStatus(403)
    await new Promise((resolve, reject) => req.session.destroy(err => err ? reject(err) : resolve()))
    res.clearCookie('connect.sid', { path: '/' })
    res.clearCookie(ACCESS_TOKEN_COOKIE, tokenCookieOptions(config.secureCookies))
    try {
      res.redirect(await oidc.logoutUrl())
    } catch {
      logger.error('Internal Access sign-out redirect failed; local session cleared')
      res.status(503).render('auth/logout.html', { unavailable: true })
    }
  }))
  return router
}
