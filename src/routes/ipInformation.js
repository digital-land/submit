import { Router } from 'express'
import { requireIpInformationSession, sendInformation, showConfirmation } from '../controllers/ipInformationController.js'

const router = Router()
router.use(requireIpInformationSession)
router.get('/send', sendInformation)
router.get('/confirmation', showConfirmation)

export default router
