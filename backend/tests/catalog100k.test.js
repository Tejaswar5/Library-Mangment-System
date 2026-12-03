import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import bcrypt from 'bcryptjs'
import mongoose from 'mongoose'
import request from 'supertest'
import { fileURLToPath } from 'node:url'
import app from '../app.js'
import { Book, BookCopy, CatalogImport, User } from '../models.js'
import { createAccessToken } from '../middleware/auth.js'

const testUri = process.env.MONGODB_TEST_URI || 'mongodb://127.0.0.1:27017/libracore_test'
const csvPath = fileURLToPath(new URL('../data/libracore_100000_books_synthetic.csv', import.meta.url))

before(async () => {
  await mongoose.connect(testUri)
  if (!/(?:_test|_ci|_e2e)$/.test(mongoose.connection.name)) {
    throw new Error(`Refusing destructive test setup against database "${mongoose.connection.name}". Use a database ending in _test, _ci, or _e2e.`)
  }
  await mongoose.connection.dropDatabase()
  await Book.createIndexes()
})

after(async () => {
  await mongoose.connection.dropDatabase()
  await mongoose.disconnect()
})

test('streams the supplied 100,000-row catalogue without creating unverified physical inventory', async () => {
  const admin = await User.create({
    email: 'catalog-100k-admin@example.test',
    passwordHash: await bcrypt.hash('Test-only-Password-123!', 12),
    role: 'admin',
  })
  const accessToken = createAccessToken(admin)
  const upload = await request(app)
    .post('/api/v1/library/books/import')
    .set('Authorization', `Bearer ${accessToken}`)
    .attach('file', csvPath, 'libracore_100000_books_synthetic.csv')

  assert.equal(upload.status, 202)
  let job
  for (let attempt = 0; attempt < 900; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 500))
    const response = await request(app)
      .get(`/api/v1/library/books/imports/${upload.body.data.importId}`)
      .set('Authorization', `Bearer ${accessToken}`)
    job = response.body.data
    if (job?.status === 'completed' || job?.status === 'failed') break
  }

  assert.equal(job.status, 'completed', job.failureMessage)
  assert.equal(job.totalRows, 100000)
  assert.equal(job.processedRows, 100000)
  assert.equal(job.importedRows, 100000)
  assert.equal(job.skippedRows, 0)
  assert.equal(job.failedRows, 0)
  assert.equal(job.copiesCreated, 0)
  assert.equal(await CatalogImport.countDocuments({ status: 'completed' }), 1)
  assert.equal(await Book.countDocuments({ catalogRecordType: 'SYNTHETIC_TEST_DATA' }), 100000)
  assert.equal(await BookCopy.countDocuments(), 0)

  const firstBook = await Book.findOne({ isbn: '0000000001' }).lean()
  assert.ok(firstBook)
  assert.equal(firstBook.catalogStock, 1)
  assert.equal(firstBook.stock, 0)
  assert.equal(firstBook.language, 'en')
  assert.equal(firstBook.displayLanguage, 'English')
  assert.equal(firstBook.coverUrl.startsWith('https://'), true)
})
