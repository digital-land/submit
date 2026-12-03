import { describe, expect, it, vi } from 'vitest'
import { S3Client } from '@aws-sdk/client-s3'

vi.mock('@aws-sdk/client-s3', () => ({ S3Client: vi.fn() }))

describe('s3Client', () => {
  it('times out inactive sockets after two minutes', async () => {
    await import('../../src/utils/s3Client.js')

    expect(S3Client).toHaveBeenCalledWith(expect.objectContaining({
      requestHandler: { socketTimeout: 120_000 }
    }))
  })
})
