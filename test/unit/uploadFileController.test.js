import { describe, it, expect, vi, beforeEach } from 'vitest'

import UploadFileController from '../../src/controllers/uploadFileController.js'

import config from '../../config/index.js'
import { Upload } from '@aws-sdk/lib-storage'
import { s3Client } from '../../src/utils/s3Client.js'

vi.mock('@aws-sdk/lib-storage', () => ({ Upload: vi.fn() }))

// Some tests below replace this static method with a mock
const uploadFileToS3 = UploadFileController.uploadFileToS3

describe('UploadFileController', () => {
  let uploadFileController
  let asyncRequestApi

  vi.mock('@/services/asyncRequestApi.js')

  vi.mock('fs', async () => {
    const actual = await vi.importActual('fs')
    return {
      ...actual,
      promises: {
        readFile: vi.fn(),
        unlink: vi.fn()
      },
      createReadStream: vi.fn()
    }
  })

  beforeEach(async () => {
    asyncRequestApi = await import('@/services/asyncRequestApi')
    asyncRequestApi.postFileRequest = vi.fn().mockResolvedValue('1234')

    uploadFileController = new UploadFileController({
      route: '/upload'
    })
  })

  describe('post', () => {
    // toDo: post being sent even if local validation fails. need to look at this
    it.skip('should not proceed if req.file is undefined', async () => {
      const req = {
        file: undefined
      }
      const res = {}
      const next = vi.fn()

      await uploadFileController.post(req, res, next)

      expect(next).not.toHaveBeenCalled()
    })

    it('should validate the file locally', async () => {
      const req = {
        file: {
          path: 'aHashedFileName.csv',
          originalname: 'conservation_area.csv',
          mimetype: 'text/csv',
          size: 1234
        },
        sessionModel: {
          get: vi.fn()
        },
        session: {
          id: '1234'
        },
        body: {}
      }
      const res = {}
      const next = vi.fn()

      UploadFileController.localValidateFile = vi.fn().mockReturnValue(true)
      UploadFileController.uploadFileToS3 = vi.fn().mockResolvedValue('uploadedFilename')

      await uploadFileController.post(req, res, next)

      expect(UploadFileController.localValidateFile).toHaveBeenCalledWith({
        ...req.file,
        filePath: req.file.path,
        fileName: req.file.originalname
      })
    })

    it('should upload the file to S3', async () => {
      const req = {
        file: {
          path: 'aHashedFileName.csv',
          originalname: 'conservation_area.csv',
          mimetype: 'text/csv',
          size: 1234
        },
        sessionModel: {
          get: () => 'test',
          set: vi.fn()
        },
        body: {},
        session: {
          id: 'sessionId'
        }
      }
      const res = {}
      const next = vi.fn()

      UploadFileController.localValidateFile = vi.fn().mockReturnValue(false)
      UploadFileController.uploadFileToS3 = vi.fn().mockResolvedValue('uploadedFilename')

      await uploadFileController.post(req, res, next)

      expect(UploadFileController.uploadFileToS3).toHaveBeenCalledWith(req.file)
    })

    it('should post the file request', async () => {
      const req = {
        file: {
          path: 'aHashedFileName.csv',
          originalname: 'conservation_area.csv',
          mimetype: 'text/csv',
          size: 1234
        },
        sessionModel: {
          get: () => 'test',
          set: vi.fn()
        },
        body: {},
        session: {
          id: 'sessionId'
        }
      }
      const res = {}
      const next = vi.fn()

      UploadFileController.localValidateFile = vi.fn().mockReturnValue(false)
      UploadFileController.uploadFileToS3 = vi.fn().mockResolvedValue('uploadedFilename')

      await uploadFileController.post(req, res, next)

      expect(asyncRequestApi.postFileRequest).toHaveBeenCalledWith({
        ...uploadFileController.getBaseFormData(req),
        originalFilename: req.file.originalname,
        uploadedFilename: 'uploadedFilename'
      })
    })

    it('should set the request_id in the body', async () => {
      const req = {
        file: {
          path: 'aHashedFileName.csv',
          originalname: 'conservation_area.csv',
          mimetype: 'text/csv',
          size: 1234
        },
        sessionModel: {
          get: () => 'test',
          set: vi.fn()
        },
        body: {},
        session: {
          id: 'sessionId'
        }
      }
      const res = {}
      const next = vi.fn()

      UploadFileController.localValidateFile = vi.fn().mockReturnValue(false)
      UploadFileController.uploadFileToS3 = vi.fn().mockResolvedValue('uploadedFilename')

      await uploadFileController.post(req, res, next)

      expect(req.body.request_id).toEqual('1234')
    })
  })

  describe('uploadFileToS3', () => {
    const mockUpload = (done) => Upload.mockImplementation(function () { return { done } })

    it('uploads to the configured bucket and returns the generated key', async () => {
      mockUpload(vi.fn().mockResolvedValue({}))

      const key = await uploadFileToS3({ path: 'aHashedFileName' })

      expect(key).toMatch(/^[0-9a-f-]{36}$/)
      expect(Upload).toHaveBeenCalledWith({
        client: s3Client,
        params: expect.objectContaining({ Bucket: config.aws.bucket, Key: key })
      })
    })

    it('rethrows upload errors', async () => {
      mockUpload(vi.fn().mockRejectedValue(new Error('S3 is down')))

      await expect(uploadFileToS3({ path: 'aHashedFileName' })).rejects.toThrow('S3 is down')
    })
  })

  describe('validators', () => {
    describe('file extension', () => {
      it('should return true if the file extension is one of the accepted extensions', () => {
        const allowedExtensions = ['csv', 'xls', 'xlsx', 'json', 'geojson', 'gml', 'gpkg', 'zip']

        for (const extension of allowedExtensions) {
          expect(UploadFileController.extensionIsValid({ originalname: `test.${extension}` })).toEqual(true)
        }
      })

      it('should return false if the file extension is not one of the accepted extensions', () => {
        expect(UploadFileController.extensionIsValid({ originalname: 'test.exe' })).toEqual(false)
      })
    })

    describe('file size', () => {
      it('should return true if the file size is less than the max file size', () => {
        expect(UploadFileController.sizeIsValid({ size: 1 })).toEqual(true)
      })

      it('should return false if the file size is greater than the max file size', () => {
        expect(UploadFileController.sizeIsValid({ size: config.validations.maxFileSize + 10 })).toEqual(false)
      })
    })

    describe('file name length', () => {
      it('should return true if the file name is less than the max file name length', () => {
        expect(UploadFileController.fileNameIsntTooLong({ originalname: 'a'.repeat(100) })).toEqual(true)
      })

      it('should return false if the file name is greater than the max file name length', () => {
        expect(UploadFileController.fileNameIsntTooLong({ originalname: 'a'.repeat(1000) })).toEqual(false)
      })
    })

    describe('file name', () => {
      it('should return true if the file name is valid', () => {
        expect(UploadFileController.fileNameIsValid({ originalname: 'test.csv' })).toEqual(true)
      })

      it('should return false if the file name contains invalid characters', () => {
        expect(UploadFileController.fileNameIsValid({ originalname: 'test.csv?' })).toEqual(false)
      })
    })

    describe('file name double extension', () => {
      it('should return true if the file name does not contain a double extension', () => {
        expect(UploadFileController.fileNameDoesntContainDoubleExtension({ originalname: 'test.csv' })).toEqual(true)
      })

      it('should return false if the file name contains a double extension', () => {
        expect(UploadFileController.fileNameDoesntContainDoubleExtension({ originalname: 'test.csv.csv' })).toEqual(false)
      })
    })

    describe('file mime type', () => {
      it('should return true if the file mime type is one of the accepted mime types', () => {
        const allowedMimeTypes = ['text/csv', 'application/json', 'application/zip']

        for (const mimeType of allowedMimeTypes) {
          expect(UploadFileController.fileMimeTypeIsValid({ mimetype: mimeType })).toEqual(true)
        }
      })

      it('should return false if the file mime type is not one of the accepted mime types', () => {
        expect(UploadFileController.fileMimeTypeIsValid({ mimetype: 'application/exe' })).toEqual(false)
      })
    })

    describe('file mime type matching extension', () => {
      it('should return true if the file mime type matches the extension', () => {
        const file = { originalname: 'test.csv', mimetype: 'text/csv' }

        expect(UploadFileController.fileMimeTypeMatchesExtension(file)).toEqual(true)
      })

      it('should return false if the file mime type does not match the extension', () => {
        const file = { originalname: 'test.csv', mimetype: 'application/json' }

        expect(UploadFileController.fileMimeTypeMatchesExtension(file)).toEqual(false)
      })
    })
  })
})
