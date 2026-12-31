import { sendIpInformation } from '../services/ipInformationService.js'
import logger from '../utils/logger.js'
import { types } from '../utils/logging.js'

const sendPath = '/check/ip-address-information/send'
const confirmationPath = '/check/ip-address-information/confirmation'

export function requireIpInformationSession (req, res, next) {
  res.set('Cache-Control', 'no-store')
  if (!req.session.ipInformation) return res.redirect('/check/url')
  next()
}

export async function sendInformation (req, res) {
  const { ipInformation } = req.session
  try {
    await sendIpInformation(res.locals.signedInEmail)
  } catch {
    // Notify responses can contain the recipient and private template content.
    logger.warn('IP information email could not be sent', { type: types.External })
    // Want to allow the user to be able to retry, so custom error.
    return res.status(422).render('check/ip-information-error.html', {
      retryUrl: sendPath,
      options: { orgId: ipInformation.organisationId, lpa: ipInformation.organisationName }
    })
  }
  // No storage of email
  ipInformation.sent = true
  res.redirect(confirmationPath)
}

export function showConfirmation (req, res) {
  const { sent, organisationId, organisationName } = req.session.ipInformation
  if (!sent) return res.redirect(sendPath)
  res.render('check/ip-information-confirmation.html', {
    email: res.locals.signedInEmail,
    options: { orgId: organisationId, lpa: organisationName }
  })
}
