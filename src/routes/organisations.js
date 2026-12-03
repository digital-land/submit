import express from 'express'
import OrganisationsController from '../controllers/OrganisationsController.js'
import { validateOrg } from '../middleware/common.middleware.js'
import { validateDatasetParam, validateParamFormat } from '../middleware/routeParams.middleware.js'

const router = express.Router()

// Path segments are checked before any handler runs; malformed values get a 404.
router.param('lpa', validateParamFormat('lpa'))
router.param('dataset', validateDatasetParam)
router.param('endpoint', validateParamFormat('endpoint'))
router.param('resourceId', validateParamFormat('resourceId'))
router.param('issue_type', validateParamFormat('issue_type'))
router.param('issue_field', validateParamFormat('issue_field'))

router.use('/:lpa', validateOrg)

router.get('/:lpa/:dataset/get-started', OrganisationsController.getStartedMiddleware)
router.get('/:lpa/:dataset/overview', OrganisationsController.datasetOverviewMiddleware)
router.get('/:lpa/:dataset/endpoint-error/:endpoint', OrganisationsController.datasetEndpointIssueMiddleware)
router.get('/:lpa/:dataset/expectation/:expectation/entry', OrganisationsController.datasetFailedExpectationEntryMiddleware)
router.get('/:lpa/:dataset/expectation/:expectation/entity/:pageNumber?', OrganisationsController.datasetFailedExpectationIssueMiddleware)
router.get('/:lpa/:dataset/data/:pageNumber', OrganisationsController.datasetDataviewMiddleware)
router.get('/:lpa/:dataset/data', OrganisationsController.datasetDataviewMiddleware)
const endpointTaskPath = '/:lpa/:dataset/endpoint/:endpoint/resource/:resourceId/:issue_type/:issue_field'
router.get(`${endpointTaskPath}/entity/:pageNumber?`, OrganisationsController.entityIssueDetailsMiddleware)
router.get(`${endpointTaskPath}/entry/:pageNumber?`, OrganisationsController.entryIssueDetailsMiddleware)
router.get(`${endpointTaskPath}/:pageNumber?`, OrganisationsController.issueTableMiddleware)
router.get('/:lpa/:dataset/:issue_type/:issue_field/entity/:pageNumber', OrganisationsController.entityIssueDetailsMiddleware)
router.get('/:lpa/:dataset/:issue_type/:issue_field/entity', OrganisationsController.entityIssueDetailsMiddleware)
router.get('/:lpa/:dataset/:issue_type/:issue_field/entry/:pageNumber', OrganisationsController.entryIssueDetailsMiddleware)
router.get('/:lpa/:dataset/:issue_type/:issue_field/entry', OrganisationsController.entryIssueDetailsMiddleware)
router.get('/:lpa/:dataset/:issue_type/:issue_field/:pageNumber?', OrganisationsController.issueTableMiddleware)
router.get('/:lpa/:dataset/:issue_type/:issue_field', OrganisationsController.issueTableMiddleware)
router.get('/:lpa/:dataset', OrganisationsController.datasetTaskListMiddleware)
router.get('/:lpa', OrganisationsController.overviewMiddleware)
router.get('/', OrganisationsController.organisationsMiddleware)

export default router
