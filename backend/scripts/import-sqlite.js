import { readFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import initSqlJs from 'sql.js'
import mongoose from 'mongoose'
import { AttendanceEvent, Book, Loan, Student } from '../models.js'

const sourcePath = resolve(process.argv[2] || resolve('..', 'library_django.sqlite3'))
const sourceName = basename(sourcePath).toLowerCase()
const localOffset = process.env.SQLITE_TIME_ZONE_OFFSET || '+05:30'
const mongoUri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/libracore'

function tableExists(database, tableName) {
  const statement = database.prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
  )
  statement.bind([tableName])
  const exists = statement.step()
  statement.free()
  return exists
}

function readRows(database, tableName) {
  if (!tableExists(database, tableName)) return []
  const statement = database.prepare(`SELECT * FROM "${tableName}" ORDER BY id`)
  const rows = []
  while (statement.step()) rows.push(statement.getAsObject())
  statement.free()
  return rows
}

function parseDateTime(value, separateTime = '') {
  if (!value) return null
  let text = String(value).trim().replace(' ', 'T')
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    text += `T${separateTime || '00:00:00'}`
  }
  if (!/(Z|[+-]\d{2}:\d{2})$/i.test(text)) text += localOffset
  const result = new Date(text)
  if (Number.isNaN(result.getTime())) {
    throw new Error(`Unsupported SQLite date/time value: ${value}`)
  }
  return result
}

function bool(value, defaultValue = false) {
  return value == null ? defaultValue : Boolean(Number(value))
}

function sourceKey(table, id) {
  return `sqlite:${sourceName}:${table}:${id}`
}

function updateOperations(rows, filterField, mapRow) {
  return rows.map((row) => {
    const data = mapRow(row)
    return {
      updateOne: {
        filter: { [filterField]: data[filterField] },
        update: { $set: data },
        upsert: true,
      },
    }
  })
}

async function writeIfNotEmpty(model, operations, options) {
  if (operations.length) await model.bulkWrite(operations, options)
}

async function main() {
  const SQL = await initSqlJs()
  const bytes = await readFile(sourcePath)
  const database = new SQL.Database(bytes)
  const studentRows = readRows(database, 'students')
  const bookRows = readRows(database, 'books')
  const loanTable = tableExists(database, 'library_loans') ? 'library_loans' : 'issued'
  const eventTable = tableExists(database, 'attendance_events') ? 'attendance_events' : 'attendance'
  const loanRows = readRows(database, loanTable)
  const eventRows = readRows(database, eventTable)
  database.close()

  await mongoose.connect(mongoUri)
  try {
    await Promise.all([
      Student.init(),
      Book.init(),
      Loan.init(),
      AttendanceEvent.init(),
    ])
    const students = studentRows.map((row) => ({
      studentId: String(row.id),
      name: String(row.name || ''),
      ...(row.mobile ? { mobile: String(row.mobile) } : {}),
      email: String(row.email || ''),
      isActive: bool(row.is_active, true),
    }))
    await writeIfNotEmpty(
      Student,
      updateOperations(students, 'studentId', (row) => row),
      { ordered: true },
    )

    const books = bookRows.map((row) => ({
      bookId: String(row.id),
      title: String(row.title || ''),
      author: String(row.author || ''),
      isbn: String(row.isbn || ''),
      category: String(row.category || ''),
      description: String(row.description || ''),
      publishedYear: row.published_year ? Number(row.published_year) : null,
      stock: Math.max(0, Number(row.stock || 0)),
      isActive: bool(row.is_active, true),
    }))
    await writeIfNotEmpty(
      Book,
      updateOperations(books, 'bookId', (row) => row),
      { ordered: true },
    )

    const loans = loanRows.map((row) => ({
      sourceKey: sourceKey(loanTable, row.id),
      bookId: row.book_id == null ? null : String(row.book_id),
      studentId: row.student_id == null ? null : String(row.student_id),
      issueDate: parseDateTime(row.issue_date),
      dueDate: parseDateTime(row.due_date),
      returned: bool(row.returned),
      returnedAt: parseDateTime(row.returned_at),
      fine: Math.max(0, Number(row.fine || 0)),
    }))
    await writeIfNotEmpty(
      Loan,
      updateOperations(loans, 'sourceKey', (row) => row),
      { ordered: true },
    )

    const studentsById = new Map(students.map((student) => [student.studentId, student]))
    const attendanceEvents = eventRows.map((row) => {
      const direction = ['IN', 'OUT'].includes(row.direction) ? row.direction : null
      return {
        sourceKey: sourceKey(eventTable, row.id),
        studentId: row.student_id == null ? null : String(row.student_id),
        studentName: studentsById.get(String(row.student_id))?.name || '',
        direction,
        scannedAt: parseDateTime(row.date, row.time || ''),
        scannedDay: row.date ? String(row.date).slice(0, 10) : '',
      }
    })
    await writeIfNotEmpty(AttendanceEvent,
      updateOperations(attendanceEvents, 'sourceKey', (row) => row),
      { ordered: true },
    )

    const activeLoans = await Loan.aggregate([
      { $match: { returned: false, bookId: { $ne: null } } },
      { $group: { _id: '$bookId', count: { $sum: 1 } } },
    ])
    const activeByBook = new Map(activeLoans.map((item) => [item._id, item.count]))
    await writeIfNotEmpty(Book,
      books.map((book) => ({
        updateOne: {
          filter: { bookId: book.bookId },
          update: { $set: { activeLoans: activeByBook.get(book.bookId) || 0 } },
        },
      })),
      { ordered: true },
    )

    console.log(
      `Imported ${students.length} students, ${books.length} books, ` +
      `${loans.length} loans, and ${attendanceEvents.length} attendance events.`,
    )
  } finally {
    await mongoose.disconnect()
  }
}

main().catch((error) => {
  console.error(`SQLite import failed: ${error.message}`)
  process.exitCode = 1
})
