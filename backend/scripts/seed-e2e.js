import 'dotenv/config'
import bcrypt from 'bcryptjs'
import mongoose from 'mongoose'
import {
  Book,
  BookCopy,
  BorrowTransaction,
  Fine,
  RefreshSession,
  Reservation,
  Student,
  User,
} from '../models.js'

const mongoUri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/libracore_e2e'
const bookId = 'E2E-LIVE-CATALOGUE-001'
const studentId = 'E2E-STUDENT-001'
const librarianEmail = 'libracore-e2e-librarian@example.test'
const studentEmail = 'libracore-e2e-student@example.test'
export const E2E_PASSWORD = 'E2e-LibraCore-Test-Password-2026!'

try {
  await mongoose.connect(mongoUri)
  if (!mongoose.connection.name.endsWith('_e2e')) {
    throw new Error(`Refusing to seed database "${mongoose.connection.name}". The database name must end with _e2e.`)
  }

  await Promise.all([
    Book.init(), BookCopy.init(), Student.init(), User.init(),
    BorrowTransaction.init(), Reservation.init(), Fine.init(), RefreshSession.init(),
  ])

  const previousUsers = await User.find({ email: { $in: [librarianEmail, studentEmail] } }).select('_id').lean()
  await Promise.all([
    BookCopy.deleteMany({ bookId }),
    Book.deleteOne({ bookId }),
    Student.deleteMany({ studentId }),
    User.deleteMany({ email: { $in: [librarianEmail, studentEmail] } }),
    RefreshSession.deleteMany({ userId: { $in: previousUsers.map((item) => item._id) } }),
    BorrowTransaction.deleteMany({ bookId }),
    Reservation.deleteMany({ bookId }),
    Fine.deleteMany({ studentId }),
  ])

  const passwordHash = await bcrypt.hash(E2E_PASSWORD, 10)
  await Student.create({
    studentId,
    name: 'LibraCore Browser Test Student',
    email: studentEmail,
    mobile: '9000000001',
    department: 'Computer Science',
  })
  await User.create([
    { email: studentEmail, passwordHash, role: 'student', studentId },
    { email: librarianEmail, passwordHash, role: 'librarian' },
  ])

  await Book.create({
    bookId,
    title: 'LibraCore Live MongoDB Test Book',
    author: 'Integration Test Author',
    category: 'Integration Testing',
    publisher: 'LibraCore CI',
    publishedYear: 2026,
    isbn: '9780000000000',
    stock: 1,
    activeLoans: 0,
  })
  await BookCopy.create({
    copyId: `${bookId}-COPY-001`,
    barcode: `${bookId}-COPY-001`,
    bookId,
    status: 'available',
  })
  console.log(`Seeded ${bookId}, one available physical copy, one student, and one librarian into isolated database ${mongoose.connection.name}.`)
} finally {
  await mongoose.disconnect()
}
