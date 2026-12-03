import { S3Client } from '@aws-sdk/client-s3'
import config from '../../config/index.js'

const clientConfig = {
  region: config.aws.region,
  forcePathStyle: config.aws.s3ForcePathStyle || false,
  requestHandler: { socketTimeout: 120_000 }
}

if (config.aws.endpoint) {
  clientConfig.endpoint = config.aws.endpoint
  // The LocalStack version we use fails on the checksums the SDK adds by default.
  clientConfig.requestChecksumCalculation = 'WHEN_REQUIRED'
  // Prevent local uploads from querying EC2 metadata for credentials.
  clientConfig.credentials = {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID || 'local',
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || 'local'
  }
}

export const s3Client = new S3Client(clientConfig)
