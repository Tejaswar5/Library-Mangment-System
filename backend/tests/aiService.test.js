import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import bcrypt from 'bcryptjs'
import { randomBytes } from 'node:crypto'
import mongoose from 'mongoose'
import request from 'supertest'
import app from '../app.js'
import {
  AttendanceEvent,
  Book,
  BookCopy,
  BorrowTransaction,
  CatalogImport,
  Fine,
  FinePayment,
  Loan,
  RefreshSession,
  Reservation,
  Student,
  User,
} from '../models.js'
import { changePassword, login, rotateRefreshToken } from '../services/authService.js'
import { chatWithLibraryAssistant, getForecast, getRecommendations } from '../services/aiService.js'
import { createAccessToken } from '../middleware/auth.js'
import { getStudentQrToken, resolveStudentQr } from '../services/qrService.js'

const testUri = process.env.MONGODB_TEST_URI || 'mongodb://127.0.0.1:27017/libracore_test'
process.env.QR_ENCRYPTION_KEY ||= randomBytes(32).toString('base64')
const dayOffset = (offset) => {
  const date = new Date()
  date.setUTCDate(date.getUTCDate() + offset)
  return date.toISOString().slice(0, 10)
}

async function waitForCatalogImport(importId, accessToken, attempts = 80) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50))
    const result = await request(app)
      .get(`/api/v1/library/books/imports/${importId}`)
      .set('Authorization', `Bearer ${accessToken}`)
    if (['completed', 'failed'].includes(result.body.data?.status)) return result.body.data
  }
  throw new Error(`Catalog import ${importId} did not finish in time`)
}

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

test('forecast reports insufficient data instead of inventing predictions', async () => {
  const result = await getForecast('attendance', 3)
  assert.equal(result.insufficient_data, true)
  assert.deepEqual(result.predictions, [])
})

test('attendance forecast is learned from stored events', async () => {
  const activity = [
    { offset: -3, count: 4 },
    { offset: -9, count: 5 },
    { offset: -17, count: 6 },
  ]
  const events = activity.flatMap(({ offset, count }, group) => (
    Array.from({ length: count }, (_, index) => {
      const date = dayOffset(offset)
      return {
        studentId: `forecast-student-${group}-${index}`,
        studentName: 'Forecast Test',
        direction: 'IN',
        scannedAt: new Date(`${date}T10:00:00.000Z`),
        scannedDay: date,
      }
    })
  ))
  await AttendanceEvent.insertMany(events)

  const result = await getForecast('attendance', 3)
  assert.equal(result.insufficient_data, false)
  assert.equal(result.training_window.observations, 15)
  assert.equal(result.predictions.length, 3)
  assert.deepEqual(result.prediction, result.predictions.map(({ predicted }) => predicted))
})

test('issue forecast includes transactions from the MERN circulation workflow', async () => {
  const activity = [
    { offset: -3, count: 3 },
    { offset: -9, count: 2 },
    { offset: -17, count: 2 },
  ]
  const transactions = activity.flatMap(({ offset, count }, group) => (
    Array.from({ length: count }, (_, index) => {
      const issueDate = new Date(`${dayOffset(offset)}T10:00:00.000Z`)
      return {
        bookCopyId: `issue-forecast-copy-${group}-${index}`,
        bookId: 'issue-forecast-book',
        studentId: `issue-forecast-student-${group}-${index}`,
        issueDate,
        dueDate: new Date(issueDate.getTime() + 14 * 86400000),
      }
    })
  ))
  await BorrowTransaction.insertMany(transactions)

  const result = await getForecast('issues', 3)
  assert.equal(result.insufficient_data, false)
  assert.equal(result.training_window.observations, 7)
  assert.equal(result.training_window.activity_days, 3)
  assert.equal(result.predictions.length, 3)
})

test('forecast rejects unsupported metrics and bounds', async () => {
  await assert.rejects(getForecast('students', 3), { status: 422 })
  await assert.rejects(getForecast('attendance', 31), { status: 422 })
})

test('recommendations use the student history and only available books', async () => {
  const studentId = 'recommendation-student'
  const pastBookId = 'recommendation-history'
  const candidateBookId = 'recommendation-candidate'
  const unavailableBookId = 'recommendation-unavailable'
  await Student.create({ studentId, name: 'Recommendation Test', mobile: '9000000000' })
  await Book.create([
    { bookId: pastBookId, title: 'History title', category: 'Science', stock: 1 },
    { bookId: candidateBookId, title: 'Related title', category: 'Science', stock: 2 },
    { bookId: unavailableBookId, title: 'Unavailable title', category: 'Science', stock: 1, activeLoans: 1 },
  ])
  // Recommendations must use real physical inventory, not catalog stock metadata.
  await BookCopy.create([
    { copyId: `${candidateBookId}-copy-1`, barcode: `${candidateBookId}-barcode-1`, bookId: candidateBookId, status: 'available' },
    { copyId: `${unavailableBookId}-copy-1`, barcode: `${unavailableBookId}-barcode-1`, bookId: unavailableBookId, status: 'borrowed' },
  ])
  await Loan.create({
    bookId: pastBookId,
    studentId,
    issueDate: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
    dueDate: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000),
    returned: true,
  })
  await Loan.create({
    bookId: candidateBookId,
    studentId: 'another-student',
    issueDate: new Date(),
    dueDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
  })

  const result = await getRecommendations(studentId)
  assert.equal(result.some(({ id }) => id === unavailableBookId), false)
  assert.ok(result.some(({ id, recommendation_reason: reason }) => (
    id === candidateBookId && reason.includes('Science')
  )))
})

test('recommendations do not disclose data for an unknown student', async () => {
  await assert.rejects(getRecommendations('missing-student'), { status: 404 })
})

test('Responses API assistant retrieval includes only the authenticated student account', async () => {
  const originalKey = process.env.OPENAI_API_KEY
  const originalFetch = globalThis.fetch
  process.env.OPENAI_API_KEY = 'test-key-not-a-real-secret'
  await Book.create([
    { bookId: 'assistant-own-book', title: 'My Own Assistant Test Book', author: 'Test Author', stock: 1 },
    { bookId: 'private-assistant-other-book', title: 'Another Student Private Book', stock: 1 },
  ])
  await BorrowTransaction.create([
    {
      bookCopyId: 'assistant-own-copy',
      bookId: 'assistant-own-book',
      studentId: 'assistant-self',
      issueDate: new Date(),
      dueDate: new Date(Date.now() + 86400000),
      status: 'active',
    },
    {
      bookCopyId: 'assistant-other-copy',
      bookId: 'private-assistant-other-book',
      studentId: 'assistant-other',
      issueDate: new Date(),
      dueDate: new Date(Date.now() + 86400000),
      status: 'active',
    },
  ])
  let providerPayload
  globalThis.fetch = async (_url, options) => {
    providerPayload = JSON.parse(options.body)
    return { ok: true, json: async () => ({ output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Grounded answer' }] }] }) }
  }
  try {
    const result = await chatWithLibraryAssistant({
      message: 'Show my current borrowings',
      user: { role: 'student', studentId: 'assistant-self' },
    })
    assert.equal(result.answer, 'Grounded answer')
    const payload = JSON.stringify(providerPayload)
    assert.match(payload, /assistant-own-book/)
    assert.match(payload, /My Own Assistant Test Book/)
    assert.doesNotMatch(payload, /private-assistant-other-book/)
    assert.doesNotMatch(payload, /Another Student Private Book/)
    assert.doesNotMatch(payload, /assistant-other/)
  } finally {
    globalThis.fetch = originalFetch
    if (originalKey === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = originalKey
  }
})


test('assistant availability questions include only titles with a registered available physical copy', async () => {
  const originalKey = process.env.OPENAI_API_KEY
  const originalFetch = globalThis.fetch
  process.env.OPENAI_API_KEY = 'test-key-not-a-real-secret'
  await Book.create([
    { bookId: 'assistant-available-book', title: 'Available Garden Book', category: 'Gardening', stock: 1 },
    { bookId: 'assistant-no-copy-book', title: 'Metadata Without Inventory', category: 'Gardening', stock: 0 },
  ])
  await BookCopy.create({ copyId: 'assistant-available-copy', barcode: 'assistant-available-copy', bookId: 'assistant-available-book', status: 'available' })
  let providerPayload
  globalThis.fetch = async (_url, options) => {
    providerPayload = JSON.parse(options.body)
    return { ok: true, json: async () => ({ output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Available Garden Book has one available copy.' }] }] }) }
  }
  try {
    const result = await chatWithLibraryAssistant({
      message: 'Which books are available in the library?',
      user: { role: 'librarian' },
    })
    assert.match(result.answer, /Available Garden Book/)
    const instructions = providerPayload.instructions
    assert.match(instructions, /Available Garden Book/)
    assert.match(instructions, /registeredPhysicalCopiesAvailable":1/)
    assert.doesNotMatch(instructions, /Metadata Without Inventory/)
  } finally {
    globalThis.fetch = originalFetch
    if (originalKey === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = originalKey
  }
})

test('assistant overdue detail questions expose overdue titles only to staff roles', async () => {
  const originalKey = process.env.OPENAI_API_KEY
  const originalFetch = globalThis.fetch
  process.env.OPENAI_API_KEY = 'test-key-not-a-real-secret'
  const overdueDate = new Date(Date.now() - 2 * 86400000)
  await Book.create({ bookId: 'assistant-overdue-book', title: 'Overdue Test Title', stock: 1 })
  await BorrowTransaction.create({
    bookCopyId: 'assistant-overdue-copy',
    bookId: 'assistant-overdue-book',
    studentId: 'assistant-overdue-student',
    issueDate: new Date(Date.now() - 20 * 86400000),
    dueDate: overdueDate,
    status: 'active',
  })
  let payload
  globalThis.fetch = async (_url, options) => {
    payload = JSON.parse(options.body)
    return { ok: true, json: async () => ({ output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'One overdue title.' }] }] }) }
  }
  try {
    await chatWithLibraryAssistant({ message: 'Show me which books are overdue.', user: { role: 'librarian' } })
    assert.match(payload.instructions, /Overdue Test Title/)
    assert.match(payload.instructions, /assistant-overdue-student/)
  } finally {
    globalThis.fetch = originalFetch
    if (originalKey === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = originalKey
  }
})

test('recommendations use borrowing history from MERN circulation transactions', async () => {
  const studentId = 'circulation-recommendation-student'
  await Student.create({ studentId, name: 'Circulation Recommendation Test', mobile: '9000000003' })
  await Book.create([
    { bookId: 'circulation-history-book', title: 'History', category: 'History', stock: 1 },
    { bookId: 'circulation-history-recommendation', title: 'Related History', category: 'History', stock: 1 },
  ])
  await BookCopy.create({
    copyId: 'circulation-history-recommendation-copy',
    barcode: 'circulation-history-recommendation-barcode',
    bookId: 'circulation-history-recommendation',
    status: 'available',
  })
  await BorrowTransaction.create({
    bookCopyId: 'circulation-history-copy',
    bookId: 'circulation-history-book',
    studentId,
    issueDate: new Date(Date.now() - 10 * 86400000),
    dueDate: new Date(Date.now() + 4 * 86400000),
    status: 'returned',
  })

  const result = await getRecommendations(studentId)
  assert.ok(result.some(({ id, recommendation_reason: reason }) => (
    id === 'circulation-history-recommendation' && reason.includes('History')
  )))
})

test('student QR credentials are opaque, reusable, and revoked on rotation', async () => {
  const studentId = 'qr-test-student'
  await Student.create({ studentId, name: 'QR Test', mobile: '9000000001' })

  const token = await getStudentQrToken(studentId)
  assert.notEqual(token, studentId)
  assert.equal((await resolveStudentQr(token)).studentId, studentId)
  assert.equal(await getStudentQrToken(studentId), token)

  const replacement = await getStudentQrToken(studentId, { rotate: true })
  assert.notEqual(replacement, token)
  assert.equal((await resolveStudentQr(replacement)).studentId, studentId)
  await assert.rejects(resolveStudentQr(token), { status: 404 })
})

test('public registration requires a pre-verified roster identity and creates a student session', async () => {
  const credentials = {
    studentId: 'verified-registration-student',
    email: 'verified-registration@example.test',
    password: 'Verified-Password-123!',
    confirmPassword: 'Verified-Password-123!',
  }
  const missingRoster = await request(app).post('/api/v1/auth/register').send(credentials)
  assert.equal(missingRoster.status, 404)
  assert.equal(await User.countDocuments({ email: credentials.email }), 0)
  assert.equal(await Student.countDocuments({ studentId: credentials.studentId }), 0)

  await Student.create({
    studentId: credentials.studentId,
    name: 'Verified Registration Student',
    email: credentials.email,
  })
  const mismatchedEmail = await request(app)
    .post('/api/v1/auth/register')
    .send({ ...credentials, email: 'incorrect@example.test' })
  assert.equal(mismatchedEmail.status, 403)
  assert.equal(await User.countDocuments({ studentId: credentials.studentId }), 0)

  const registered = await request(app).post('/api/v1/auth/register').send(credentials)
  assert.equal(registered.status, 201)
  assert.equal(registered.body.data.user.role, 'student')
  assert.equal(registered.body.data.user.student_id, credentials.studentId)
  assert.equal(await User.countDocuments({ email: credentials.email, role: 'student' }), 1)
  assert.equal(await Student.countDocuments({ studentId: credentials.studentId }), 1)
  const student = await Student.findOne({ studentId: credentials.studentId }).lean()
  assert.ok(student.qrTokenHash)
  assert.equal((await resolveStudentQr(await getStudentQrToken(credentials.studentId))).studentId, credentials.studentId)

  const duplicate = await request(app).post('/api/v1/auth/register').send(credentials)
  assert.equal(duplicate.status, 409)
  assert.equal(await Student.countDocuments({ studentId: credentials.studentId }), 1)
})

test('administrator can create and import verified student roster records', async () => {
  const admin = await User.create({
    email: 'student-roster-admin@example.test',
    passwordHash: await bcrypt.hash('Test-only-Password-123!', 12),
    role: 'admin',
  })
  const token = createAccessToken(admin)
  const created = await request(app)
    .post('/api/v1/library/students')
    .set('Authorization', `Bearer ${token}`)
    .send({
      studentId: 'roster-manual-student',
      name: 'Roster Manual Student',
      email: 'roster-manual@example.test',
      mobile: '9000000123',
    })
  assert.equal(created.status, 201)

  const duplicateEmail = await request(app)
    .post('/api/v1/library/students')
    .set('Authorization', `Bearer ${token}`)
    .send({
      studentId: 'roster-duplicate-email',
      name: 'Duplicate Email Student',
      email: 'roster-manual@example.test',
      mobile: '9000000126',
    })
  assert.equal(duplicateEmail.status, 409)

  const accountEmail = await request(app)
    .post('/api/v1/library/students')
    .set('Authorization', `Bearer ${token}`)
    .send({
      studentId: 'roster-account-email',
      name: 'Account Email Student',
      email: admin.email,
      mobile: '9000000127',
    })
  assert.equal(accountEmail.status, 409)

  const imported = await request(app)
    .post('/api/v1/library/students/import')
    .set('Authorization', `Bearer ${token}`)
    .attach('file', Buffer.from([
      'student_id,name,email,mobile,department,course,year',
      '"roster-csv-student","CSV Student, One",roster-csv@example.test,9000000124,Science,Physics,1st Year',
      'roster-csv-duplicate,Duplicate Email,roster-csv@example.test,9000000125,Science,Physics,1st Year',
    ].join('\n')), 'students.csv')
  assert.equal(imported.status, 200)
  assert.equal(imported.body.data.importedRows, 1)
  assert.equal(imported.body.data.failedRows, 1)
  assert.equal(imported.body.data.rowErrors[0].message, 'Duplicate email in this CSV')
  assert.equal(await Student.countDocuments({ email: 'roster-csv@example.test' }), 1)

  const forbidden = await request(app)
    .post('/api/v1/library/students/import')
    .attach('file', Buffer.from('student_id,name,email\nblocked,Blocked,blocked@example.test'), 'students.csv')
  assert.equal(forbidden.status, 401)
})

test('catalog CSV import streams metadata without creating physical inventory', async () => {
  const operator = await User.create({
    email: 'catalog-import-admin@example.test',
    passwordHash: await bcrypt.hash('Test-only-Password-123!', 12),
    role: 'admin',
  })
  const accessToken = createAccessToken(operator)
  const response = await request(app)
    .post('/api/v1/library/books/import')
    .set('Authorization', `Bearer ${accessToken}`)
    .attach('file', Buffer.from([
      'title,author,isbn,year,archive_id,copies',
      '"A, Quoted Title",Ada Author,978-0-306-40615-7,2020,archive-100,50',
      'Broken Row,,9780306406158,not-a-year,archive-101,20',
    ].join('\n')), 'catalog.csv')
  assert.equal(response.status, 202)
  const importId = response.body.data.importId
  const job = await waitForCatalogImport(importId, accessToken)
  assert.equal(job.status, 'completed')
  assert.equal(job.totalRows, 2)
  assert.equal(job.importedRows, 1)
  assert.equal(job.failedRows, 1)
  const importedBook = await Book.findOne({ title: 'A, Quoted Title' }).lean()
  assert.equal(importedBook.stock, 0)
  assert.equal(importedBook.catalogStock, 50)
  assert.equal(await BookCopy.countDocuments({ bookId: importedBook.bookId }), 0)
})

test('catalog import validates image and stock fields and safely retries physical copies', async () => {
  const operator = await User.create({
    email: 'catalog-copy-admin@example.test',
    passwordHash: await bcrypt.hash('Test-only-Password-123!', 12),
    role: 'admin',
  })
  const accessToken = createAccessToken(operator)
  const csv = [
    'title,author,isbn,category,publisher,publishedYear,language,description,stock,imageUrl,recordType',
    'The Sample System,Ada Author,9780000000002,Technology,Sample Press,2024,English,Verified metadata only,2,https://images.example.test/generic.jpg,SYNTHETIC_TEST_DATA',
    '"=1+1",Ada Author,9780000000003,Technology,Sample Press,2024,English,Invalid stock,not-a-number,,SYNTHETIC_TEST_DATA',
    'Unsafe Image,Ada Author,9780000000004,Technology,Sample Press,2024,English,Invalid URL,1,javascript:alert(1),SYNTHETIC_TEST_DATA',
  ].join('\n')
  const upload = () => request(app)
    .post('/api/v1/library/books/import')
    .set('Authorization', `Bearer ${accessToken}`)
    .field('createCopies', 'true')
    .attach('file', Buffer.from(csv), 'synthetic-books.csv')

  const started = await upload()
  assert.equal(started.status, 202)
  const job = await waitForCatalogImport(started.body.data.importId, accessToken)
  assert.equal(job.status, 'completed')
  assert.equal(job.totalRows, 3)
  assert.equal(job.importedRows, 1)
  assert.equal(job.skippedRows, 0)
  assert.equal(job.failedRows, 2)
  assert.equal(job.copiesCreated, 2)

  let book = await Book.findOne({ isbn: '9780000000002' }).lean()
  assert.equal(book.catalogStock, 2)
  assert.equal(book.stock, 2)
  assert.equal(book.language, 'en')
  assert.equal(book.displayLanguage, 'English')
  assert.equal(book.catalogRecordType, 'SYNTHETIC_TEST_DATA')
  assert.equal(book.coverUrl, 'https://images.example.test/generic.jpg')
  assert.equal(await BookCopy.countDocuments({ bookId: book.bookId, status: 'available' }), 2)

  const report = await request(app)
    .get(`/api/v1/library/books/imports/${started.body.data.importId}/errors`)
    .set('Authorization', `Bearer ${accessToken}`)
  assert.equal(report.status, 200)
  assert.match(report.text, /Image URL must use HTTP or HTTPS/)
  assert.match(report.text, /"'=1\+1"/)

  await Book.updateOne({ _id: book._id }, { $set: { title: 'Curated Library Title' } })
  const repeated = await upload()
  const repeatedJob = await waitForCatalogImport(repeated.body.data.importId, accessToken)
  assert.equal(repeatedJob.importedRows, 0)
  assert.equal(repeatedJob.skippedRows, 1)
  assert.equal(repeatedJob.copiesCreated, 0)
  book = await Book.findById(book._id).lean()
  assert.equal(book.title, 'Curated Library Title')
  assert.equal(await BookCopy.countDocuments({ bookId: book.bookId }), 2)
})

test('catalog import reports missing required columns as a failed job', async () => {
  const operator = await User.create({
    email: 'catalog-header-admin@example.test',
    passwordHash: await bcrypt.hash('Test-only-Password-123!', 12),
    role: 'admin',
  })
  const accessToken = createAccessToken(operator)
  const response = await request(app)
    .post('/api/v1/library/books/import')
    .set('Authorization', `Bearer ${accessToken}`)
    .attach('file', Buffer.from('author,isbn\nAda Author,TEST-30001'), 'missing-title.csv')
  assert.equal(response.status, 202)

  const job = await waitForCatalogImport(response.body.data.importId, accessToken)
  assert.equal(job.status, 'failed')
  assert.match(job.failureMessage, /title column/)
})

test('catalogue search, category filters, sorting and pagination stay server-side', async () => {
  const operator = await User.create({
    email: 'catalog-search-admin@example.test',
    passwordHash: await bcrypt.hash('Test-only-Password-123!', 12),
    role: 'admin',
  })
  const accessToken = createAccessToken(operator)
  await Book.create([
    { bookId: 'catalog-search-a', title: 'A Searchable Title', author: 'Ada Author', isbn: 'TESTSEARCH1', category: 'Search Science' },
    { bookId: 'catalog-search-b', title: 'B Searchable Title', author: 'Ada Author', isbn: 'TESTSEARCH2', category: 'Search Science' },
    { bookId: 'catalog-search-c', title: 'C Other Title', author: 'Another Author', isbn: 'TESTSEARCH3', category: 'Other' },
  ])
  const firstPage = await request(app)
    .get('/api/v1/library/books?search=Searchable&category=Search%20Science&sort=title_asc&page=1&limit=1')
    .set('Authorization', `Bearer ${accessToken}`)
  assert.equal(firstPage.status, 200)
  assert.equal(firstPage.body.pagination.total, 2)
  assert.equal(firstPage.body.data[0].bookId, 'catalog-search-a')

  const secondPage = await request(app)
    .get('/api/v1/library/books?search=Searchable&category=Search%20Science&sort=title_asc&page=2&limit=1')
    .set('Authorization', `Bearer ${accessToken}`)
  assert.equal(secondPage.body.data[0].bookId, 'catalog-search-b')

  const categories = await request(app)
    .get('/api/v1/library/books/categories')
    .set('Authorization', `Bearer ${accessToken}`)
  assert.ok(categories.body.data.includes('Search Science'))
})

test('catalog imports are restricted to administrator accounts', async () => {
  const importCount = await CatalogImport.countDocuments()
  const student = await User.create({
    email: 'catalog-import-student@example.test',
    passwordHash: await bcrypt.hash('Test-only-Password-123!', 12),
    role: 'student',
  })
  const response = await request(app)
    .post('/api/v1/library/books/import')
    .set('Authorization', `Bearer ${createAccessToken(student)}`)
    .attach('file', Buffer.from('title\nBook'), 'unauthorized.csv')
  assert.equal(response.status, 403)
  assert.equal(await CatalogImport.countDocuments(), importCount)
})

test('circulation issues an available copy and returns it with overdue fine tracking', async () => {
  const operator = await User.create({
    email: 'circulation-admin@example.test',
    passwordHash: await bcrypt.hash('Test-only-Password-123!', 12),
    role: 'admin',
  })

  const accessToken = createAccessToken(operator)
  const studentId = 'circulation-student'
  const bookId = 'circulation-book'
  await Student.create({ studentId, name: 'Circulation Test', mobile: '9000000002' })
  await Book.create({ bookId, title: 'Circulation Book', stock: 1 })
  await BookCopy.create({ copyId: 'circulation-copy-1', barcode: 'circulation-barcode-1', bookId })

  const issued = await request(app)
    .post('/api/v1/library/transactions/issue')
    .set('Authorization', `Bearer ${accessToken}`)
    .send({ studentId, bookId })
  assert.equal(issued.status, 201)
  assert.equal(await BookCopy.countDocuments({ bookId, status: 'borrowed' }), 1)
  assert.equal((await Book.findOne({ bookId }).lean()).activeLoans, 1)

  await BorrowTransaction.updateOne(
    { _id: issued.body.data._id },
    { $set: { dueDate: new Date(Date.now() - 3 * 86400000 + 1000) } },
  )
  const returned = await request(app)
    .post(`/api/v1/library/transactions/${issued.body.data._id}/return`)
    .set('Authorization', `Bearer ${accessToken}`)
  assert.equal(returned.status, 200)
  assert.ok(returned.body.fine_amount_minor > 0)
  assert.equal(await BookCopy.countDocuments({ bookId, status: 'available' }), 1)
  assert.equal((await Book.findOne({ bookId }).lean()).activeLoans, 0)
  assert.equal(await Fine.countDocuments({ studentId, outstandingMinor: { $gt: 0 } }), 1)

  const repeatedReturn = await request(app)
    .post(`/api/v1/library/transactions/${issued.body.data._id}/return`)
    .set('Authorization', `Bearer ${accessToken}`)
  assert.equal(repeatedReturn.status, 404)

  const fine = await Fine.findOne({ studentId }).lean()
  const payment = await request(app)
    .post(`/api/v1/library/fines/${fine._id}/payments`)
    .set('Authorization', `Bearer ${accessToken}`)
    .send({ amountMinor: fine.outstandingMinor, reference: 'test-cash-payment' })
  assert.equal(payment.status, 201)
  assert.equal(payment.body.outstanding_minor, 0)
  assert.equal(await FinePayment.countDocuments({ fineId: fine._id }), 1)
  assert.equal((await Fine.findById(fine._id).lean()).outstandingMinor, 0)
})

test('book-copy QR lookup resolves only registered copy inventory and issues that copy', async () => {
  const operator = await User.create({
    email: 'copy-qr-admin@example.test',
    passwordHash: await bcrypt.hash('Test-only-Password-123!', 12),
    role: 'admin',
  })
  const accessToken = createAccessToken(operator)
  await Student.create({ studentId: 'copy-qr-student', name: 'Copy QR Student' })
  await Book.create({ bookId: 'copy-qr-book', title: 'Copy QR Book', stock: 1 })
  await BookCopy.create({ copyId: 'copy-qr-copy', barcode: 'copy-qr-random-barcode', bookId: 'copy-qr-book' })

  const resolved = await request(app)
    .post('/api/v1/qr/books/resolve')
    .set('Authorization', `Bearer ${accessToken}`)
    .send({ barcode: 'copy-qr-random-barcode' })
  assert.equal(resolved.status, 200)
  assert.equal(resolved.body.data.available, true)
  assert.equal(resolved.body.data.book.title, 'Copy QR Book')

  const issued = await request(app)
    .post('/api/v1/library/transactions/issue')
    .set('Authorization', `Bearer ${accessToken}`)
    .send({ studentId: 'copy-qr-student', copyBarcode: 'copy-qr-random-barcode' })
  assert.equal(issued.status, 201)
  assert.equal(issued.body.data.bookCopyId, 'copy-qr-copy')

  const unavailable = await request(app)
    .post('/api/v1/qr/books/resolve')
    .set('Authorization', `Bearer ${accessToken}`)
    .send({ barcode: 'copy-qr-random-barcode' })
  assert.equal(unavailable.body.data.available, false)
  assert.equal(unavailable.body.data.status, 'borrowed')

  const rotated = await request(app)
    .post('/api/v1/qr/books/copy-qr-random-barcode/regenerate')
    .set('Authorization', `Bearer ${accessToken}`)
  assert.equal(rotated.status, 200)
  assert.notEqual(rotated.body.data.barcode, 'copy-qr-random-barcode')
  const revoked = await request(app)
    .post('/api/v1/qr/books/resolve')
    .set('Authorization', `Bearer ${accessToken}`)
    .send({ barcode: 'copy-qr-random-barcode' })
  assert.equal(revoked.status, 404)
})

test('concurrent issue requests cannot loan one physical copy twice', async () => {
  const operator = await User.create({
    email: 'concurrent-issue-admin@example.test',
    passwordHash: await bcrypt.hash('Test-only-Password-123!', 12),
    role: 'admin',
  })
  const accessToken = createAccessToken(operator)
  await Student.create([
    { studentId: 'concurrent-student-one', name: 'Concurrent One' },
    { studentId: 'concurrent-student-two', name: 'Concurrent Two' },
  ])
  await Book.create({ bookId: 'concurrent-copy-book', title: 'One Copy', stock: 1 })
  await BookCopy.create({ copyId: 'concurrent-copy-only', barcode: 'concurrent-copy-barcode', bookId: 'concurrent-copy-book' })
  const responses = await Promise.all(['concurrent-student-one', 'concurrent-student-two'].map((studentId) => (
    request(app)
      .post('/api/v1/library/transactions/issue')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ studentId, copyBarcode: 'concurrent-copy-barcode' })
  )))
  assert.deepEqual(responses.map(({ status }) => status).sort(), [201, 409])
  assert.equal(await BorrowTransaction.countDocuments({ bookId: 'concurrent-copy-book', status: 'active' }), 1)
  assert.equal((await Book.findOne({ bookId: 'concurrent-copy-book' }).lean()).activeLoans, 1)
})

test('login hashes credentials and refresh rotation revokes the prior token', async () => {
  const password = 'Test-only-Password-123!'
  const user = await User.create({
    email: 'auth-test@example.test',
    passwordHash: await bcrypt.hash(password, 12),
    role: 'admin',
  })

  const session = await login({ email: user.email, password, ipAddress: '127.0.0.1' })
  assert.equal(session.user.role, 'admin')
  assert.equal(Object.hasOwn(session.user, 'passwordHash'), false)

  const stored = await RefreshSession.findOne({ userId: user._id }).lean()
  assert.notEqual(stored.tokenHash, session.refreshToken)
  const rotated = await rotateRefreshToken(session.refreshToken, '127.0.0.1')
  assert.notEqual(rotated.refreshToken, session.refreshToken)
  await assert.rejects(rotateRefreshToken(session.refreshToken, '127.0.0.1'), { status: 401 })

  await changePassword(user._id, password, 'A-new-test-password-456!', '127.0.0.1')
  assert.equal(
    await RefreshSession.countDocuments({ userId: user._id, revokedAt: null }),
    0,
  )
})


test('the bundled sample catalogue import is protected by administrator authentication', async () => {
  const response = await request(app).post('/api/v1/library/books/import/sample')
  assert.equal(response.status, 401)
})

test('public visitors can browse books and categories without signing in', async () => {
  await Book.create({ bookId: 'public-catalogue-book', title: 'Public Catalogue Discovery', author: 'Public Author', category: 'Open Access' })
  const books = await request(app).get('/api/v1/library/books?search=Public%20Catalogue')
  assert.equal(books.status, 200)
  assert.equal(books.body.data[0].title, 'Public Catalogue Discovery')
  assert.equal(books.body.data[0].availableCopies, 0)
  const categories = await request(app).get('/api/v1/library/books/categories')
  assert.equal(categories.status, 200)
  assert.ok(categories.body.data.includes('Open Access'))
})

test('student reservations join a FIFO waitlist, become ready when a copy is added, and fulfill on issue', async () => {
  const admin = await User.create({
    email: 'reservation-admin@example.test',
    passwordHash: await bcrypt.hash('Test-only-Password-123!', 12),
    role: 'admin',
  })
  const studentId = 'reservation-student'
  const studentUser = await User.create({
    email: 'reservation-student@example.test',
    passwordHash: await bcrypt.hash('Test-only-Password-123!', 12),
    role: 'student',
    studentId,
  })
  await Student.create({ studentId, name: 'Reservation Student', email: studentUser.email })
  await Book.create({ bookId: 'reservation-book', title: 'Waitlisted Book', stock: 0 })
  const studentToken = createAccessToken(studentUser)
  const adminToken = createAccessToken(admin)

  const reservationResponse = await request(app)
    .post('/api/v1/library/books/reservation-book/reservations')
    .set('Authorization', `Bearer ${studentToken}`)
  assert.equal(reservationResponse.status, 201)
  assert.equal(reservationResponse.body.data.reservation.status, 'queued')

  const myQueue = await request(app)
    .get('/api/v1/library/reservations/mine')
    .set('Authorization', `Bearer ${studentToken}`)
  assert.equal(myQueue.status, 200)
  assert.equal(myQueue.body.data[0].queuePosition, 1)

  const addCopy = await request(app)
    .post('/api/v1/library/books/reservation-book/copies')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ count: 1 })
  assert.equal(addCopy.status, 201)

  const readyReservation = await Reservation.findOne({ bookId: 'reservation-book', studentId }).lean()
  assert.equal(readyReservation.status, 'ready')
  assert.ok(readyReservation.reservedCopyId)
  assert.equal(await BookCopy.countDocuments({ bookId: 'reservation-book', status: 'reserved' }), 1)

  const issued = await request(app)
    .post('/api/v1/library/transactions/issue')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ studentId, bookId: 'reservation-book' })
  assert.equal(issued.status, 201)
  const fulfilled = await Reservation.findById(readyReservation._id).lean()
  assert.equal(fulfilled.status, 'fulfilled')
  assert.equal(fulfilled.active, false)
  assert.equal(await BookCopy.countDocuments({ bookId: 'reservation-book', status: 'borrowed' }), 1)
})

test('staff can generate a print-ready A4 QR label PDF for registered physical copies', async () => {
  const admin = await User.create({
    email: 'qr-label-admin@example.test',
    passwordHash: await bcrypt.hash('Test-only-Password-123!', 12),
    role: 'admin',
  })
  const token = createAccessToken(admin)
  await Book.create({ bookId: 'qr-label-book', title: 'Printable QR Label Book', stock: 1 })
  await BookCopy.create({ copyId: 'qr-label-copy-1', barcode: 'qr-label-barcode-1', bookId: 'qr-label-book' })
  const result = await request(app)
    .post('/api/v1/qr/books/labels.pdf')
    .set('Authorization', `Bearer ${token}`)
    .send({ bookId: 'qr-label-book', limit: 24 })
  assert.equal(result.status, 200)
  assert.match(result.headers['content-type'], /application\/pdf/)
  assert.ok(result.body.length > 1000)
})

test('Open Library search normalizes work IDs and keeps source URLs on the server side', async () => {
  const admin = await User.create({
    email: 'open-library-search-admin@example.test',
    passwordHash: await bcrypt.hash('Test-only-Password-123!', 12),
    role: 'admin',
  })
  const token = createAccessToken(admin)
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, options) => {
    assert.match(String(url), /^https:\/\/openlibrary\.org\/search\.json/)
    assert.equal(options.headers.Accept, 'application/json')
    return {
      ok: true,
      json: async () => ({
        numFound: 1,
        docs: [{
          key: 'OL98765W',
          title: 'Real Search Result',
          author_name: ['Example Author'],
          cover_i: 123456,
          first_publish_year: 2022,
        }],
      }),
    }
  }
  try {
    const response = await request(app)
      .get('/api/v1/library/books/open-library/search?q=example')
      .set('Authorization', `Bearer ${token}`)
    assert.equal(response.status, 200)
    assert.equal(response.body.data[0].key, '/works/OL98765W')
    assert.equal(response.body.data[0].openLibraryUrl, 'https://openlibrary.org/works/OL98765W')
    assert.equal(response.body.data[0].coverId, 123456)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('source-linked Open Library records are imported as catalogue metadata without physical copies', async () => {
  const admin = await User.create({
    email: 'open-library-import-admin@example.test',
    passwordHash: await bcrypt.hash('Test-only-Password-123!', 12),
    role: 'admin',
  })
  const token = createAccessToken(admin)
  const response = await request(app)
    .post('/api/v1/library/books/open-library/import')
    .set('Authorization', `Bearer ${token}`)
    .send({ books: [{
      key: '/works/OL123456W',
      title: 'A Verified Open Library Work',
      authors: ['Ada Example'],
      publishedYear: 2020,
      isbns: ['9781234567890'],
      publisher: 'Open Example Press',
      subjects: ['Computer science'],
      language: 'eng',
      coverId: 7654321,
      editionKey: 'OL123456M',
      openLibraryUrl: 'https://openlibrary.org/works/OL123456W',
    }] })
  assert.equal(response.status, 201)
  assert.equal(response.body.data.imported, 1)
  const book = await Book.findOne({ bookId: 'OL-OL123456W' }).lean()
  assert.equal(book.externalSource, 'Open Library')
  assert.equal(book.coverUrl, 'https://covers.openlibrary.org/b/id/7654321-L.jpg?default=false')
  assert.equal(book.language, 'en')
  assert.equal(book.displayLanguage, 'English')
  assert.equal(book.stock, 0)
  assert.equal(await BookCopy.countDocuments({ bookId: book.bookId }), 0)
})


test('anonymous and student accounts cannot perform staff-only inventory or circulation actions', async () => {
  const studentId = 'security-role-student'
  const student = await User.create({
    email: 'security-role-student@example.test',
    passwordHash: await bcrypt.hash('Test-only-Password-123!', 12),
    role: 'student',
    studentId,
  })
  await Student.create({ studentId, name: 'Security Role Student', email: student.email })
  await Book.create({ bookId: 'security-role-book', title: 'Access Control Test Book', stock: 0 })
  const studentToken = createAccessToken(student)

  const anonymousAttempts = await Promise.all([
    request(app).get('/api/v1/library/reservations'),
    request(app).post('/api/v1/library/transactions/issue').send({ studentId, bookId: 'security-role-book' }),
    request(app).post('/api/v1/qr/books/labels.pdf').send({ bookId: 'security-role-book' }),
  ])
  assert.deepEqual(anonymousAttempts.map(({ status }) => status), [401, 401, 401])

  const studentAttempts = await Promise.all([
    request(app).get('/api/v1/library/reservations').set('Authorization', `Bearer ${studentToken}`),
    request(app).post('/api/v1/library/books/security-role-book/copies')
      .set('Authorization', `Bearer ${studentToken}`).send({ count: 1 }),
    request(app).post('/api/v1/library/transactions/issue')
      .set('Authorization', `Bearer ${studentToken}`).send({ studentId, bookId: 'security-role-book' }),
    request(app).post('/api/v1/qr/books/labels.pdf')
      .set('Authorization', `Bearer ${studentToken}`).send({ bookId: 'security-role-book' }),
  ])
  assert.deepEqual(studentAttempts.map(({ status }) => status), [403, 403, 403, 403])
  assert.equal(await BookCopy.countDocuments({ bookId: 'security-role-book' }), 0)
})
