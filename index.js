'use strict'

import express from 'express'
import dotenv from 'dotenv'
import logger from './src/utils/logger.js'
import { types } from './src/utils/logging.js'
import config from './config/index.js'
import { configureAuth } from './src/services/asyncAuth.js'

import { setupMiddlewares } from './src/serverSetup/middlewares.js'
import { setupRoutes } from './src/serverSetup/routes.js'
import { setupErrorHandlers } from './src/serverSetup/errorHandlers.js'
import { setupSession } from './src/serverSetup/session.js'
import { setupNunjucks } from './src/serverSetup/nunjucks.js'
import { setupSentry } from './src/serverSetup/sentry.js'
import { initDatasetSlugToReadableNameFilter } from './src/utils/datasetSlugToReadableName.js'
import { initOrgIdToNameFilter } from './src/utils/orgIdToName.js'
import { warnIfOsMapNotConfigured } from './src/services/osMapService.js'

dotenv.config()
configureAuth()

const datasetSlugToReadableName = await initDatasetSlugToReadableNameFilter()
await initOrgIdToNameFilter()
const app = express()

app.disable('x-powered-by')

if (['production', 'staging', 'development'].includes(config.environment)) {
  app.set('trust proxy', 1)
}

setupMiddlewares(app)
await setupSession(app)
setupNunjucks({
  app,
  datasetNameMapping: datasetSlugToReadableName
})
setupRoutes(app)
setupSentry(app)
setupErrorHandlers(app)

const server = app.listen(config.port, () => {
  logger.info({
    message: `listening on all interfaces (0.0.0.0) on port ${config.port}`,
    type: types.AppLifecycle
  })
  warnIfOsMapNotConfigured()
})

// The container runs node as PID 1, which ignores SIGTERM unless it is handled.
process.once('SIGTERM', () => {
  logger.info({ message: 'SIGTERM received, shutting down', type: types.AppLifecycle })
  server.close(() => process.exit(0))
})
