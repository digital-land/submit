import express from 'express'
import config from '../../config/index.js'
import { HeadBucketCommand } from '@aws-sdk/client-s3'
import { createClient } from 'redis'
import logger from '../utils/logger.js'
import datasette from '../services/datasette.js'
import { s3Client } from '../utils/s3Client.js'

const router = express.Router()

router.get('/', async (req, res) => {
  const dependencies = [
    {
      name: 's3-bucket',
      status: await checkS3Bucket() ? 'ok' : 'down'
    },
    {
      name: 'request-api',
      status: await checkRequestApi() ? 'ok' : 'down'
    },
    {
      name: 'datasette',
      status: await checkDatasette() ? 'ok' : 'down'
    }
  ]
  if (config.redis) {
    dependencies.push({
      name: 'redis',
      status: await checkRedis() ? 'ok' : 'down',
      required: false
    })
  }

  const status = getStatus(dependencies)
  const toReturn = {
    status,
    name: config.serviceNames.submit,
    environment: config.environment,
    version: process.env.GIT_COMMIT || 'unknown',
    maintenance: config.maintenance.serviceUnavailable,
    dependencies
  }

  if (status === 'down') {
    res.status(500).json(toReturn)
  } else {
    res.json(toReturn)
  }
})

const getStatus = (dependencies) => {
  if (dependencies.some(service => service.status === 'down' && service.required !== false)) {
    return 'down'
  }
  if (dependencies.some(service => service.status === 'down')) {
    return 'degraded'
  }
  return 'ok'
}

const checkS3Bucket = async () => {
  return await s3Client.send(new HeadBucketCommand({ Bucket: config.aws.bucket }))
    .then(() => true)
    .catch(() => false)
}

const checkRequestApi = async () => {
  try {
    const response = await fetch(`${config.asyncRequestApi.url}/health`)
    return response.ok
  } catch (error) {
    return false
  }
}

const checkDatasette = async () => {
  try {
    await datasette.runQuery('SELECT 1')
    return true
  } catch (error) {
    return false
  }
}

const checkRedis = async () => {
  const urlPrefix = `redis${config.redis.secure ? 's' : ''}`
  const client = createClient({
    url: `${urlPrefix}://${config.redis.host}:${config.redis.port}`
  })

  return await client.connect().then(() => {
    if (client.isOpen) {
      client.quit()
      return true
    } else {
      return false
    }
  }).catch((err) => {
    logger.warn(`checkRedis/connect: ${err.message}`)
    if (config.environment !== 'test') {
      console.error(err)
    }
    return false
  })
}

export default router
export { checkS3Bucket, checkRequestApi, checkDatasette, checkRedis, getStatus }
