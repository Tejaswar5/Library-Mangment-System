import 'dotenv/config'
import mongoose from 'mongoose'
import app from './app.js'
import {
  AuditLog,
  AttendanceEvent,
  Book,
  BookCopy,
  BorrowTransaction,
  CatalogImport,
  Category,
  FaceConsent,
  Fine,
  FinePayment,
  LibrarySettings,
  Loan,
  Notification,
  PasswordReset,
  Publisher,
  RefreshSession,
  Reservation,
  Student,
  User,
} from './models.js'
import { assertQrEncryptionKey } from './services/qrService.js'

const port = Number(process.env.PORT || 8000)
const mongoUri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/libracore'
const indexedModels = [
  AuditLog,
  AttendanceEvent,
  Book,
  BookCopy,
  BorrowTransaction,
  CatalogImport,
  Category,
  FaceConsent,
  Fine,
  FinePayment,
  LibrarySettings,
  Loan,
  Notification,
  PasswordReset,
  Publisher,
  RefreshSession,
  Reservation,
  Student,
  User,
]

try {
  assertQrEncryptionKey()
  await mongoose.connect(mongoUri)
  await Promise.all(indexedModels.map((model) => model.init()))
  const server = app.listen(port, () => {
    console.log(`LibraCore MERN API listening on http://127.0.0.1:${port}`)
    console.log(`Readiness endpoint: http://127.0.0.1:${port}/health/ready`)
  })
  const shutdown = (signal) => {
    console.log(`${signal} received; closing LibraCore gracefully`)
    server.close(async () => {
      await mongoose.disconnect()
      process.exit(0)
    })
    setTimeout(() => process.exit(1), 10000).unref()
  }
  process.once('SIGINT', () => shutdown('SIGINT'))
  process.once('SIGTERM', () => shutdown('SIGTERM'))
} catch (error) {
  console.error('Could not connect to MongoDB or initialize indexes:', error.message)
  await mongoose.disconnect()
  process.exitCode = 1
}
