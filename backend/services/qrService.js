import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { Student } from '../models.js'

let developmentKey

function encryptionKey() {
  const configured = process.env.QR_ENCRYPTION_KEY
  if (!configured) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('QR_ENCRYPTION_KEY must be configured in production')
    }
    developmentKey ||= randomBytes(32)
    return developmentKey
  }
  const key = Buffer.from(configured, 'base64')
  if (key.length !== 32) {
    throw new Error('QR_ENCRYPTION_KEY must be a base64-encoded 32-byte key')
  }
  return key
}

export function assertQrEncryptionKey() {
  encryptionKey()
}

function encrypt(value) {
  const key = encryptionKey()
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  return [
    iv.toString('base64url'),
    cipher.getAuthTag().toString('base64url'),
    ciphertext.toString('base64url'),
  ].join('.')
}

function decrypt(value) {
  const [iv, authTag, ciphertext] = value.split('.')
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(iv, 'base64url'))
  decipher.setAuthTag(Buffer.from(authTag, 'base64url'))
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertext, 'base64url')),
    decipher.final(),
  ]).toString('utf8')
}

function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex')
}

export async function getStudentQrToken(studentId, { rotate = false, session } = {}) {
  const query = Student.findOne({ studentId, isActive: true })
  if (session) query.session(session)
  const student = await query
  if (!student) {
    const error = new Error('Active student not found')
    error.status = 404
    throw error
  }

  if (!rotate && student.qrTokenHash && student.qrTokenEncrypted) {
    try {
      return decrypt(student.qrTokenEncrypted)
    } catch (error) {
      if (process.env.NODE_ENV === 'production') throw error
    }
  }

  const token = randomBytes(32).toString('base64url')
  student.qrTokenHash = tokenHash(token)
  student.qrTokenEncrypted = encrypt(token)
  await student.save(session ? { session } : undefined)
  return token
}

export async function resolveStudentQr(token) {
  if (typeof token !== 'string' || token.length < 32 || token.length > 128) {
    const error = new Error('QR credential is invalid')
    error.status = 422
    throw error
  }
  const student = await Student.findOne({
    qrTokenHash: tokenHash(token),
    isActive: true,
  }).lean()
  if (!student) {
    const error = new Error('QR credential is invalid or revoked')
    error.status = 404
    throw error
  }
  return student
}
