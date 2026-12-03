import mongoose from 'mongoose'

const studentSchema = new mongoose.Schema({
  studentId: { type: String, required: true, unique: true, trim: true },
  name: { type: String, required: true, trim: true },
  mobile: { type: String, trim: true },
  email: { type: String, lowercase: true, trim: true },
  department: { type: String, default: '' },
  course: { type: String, default: '' },
  year: { type: String, default: '' },
  section: { type: String, default: '' },
  enrollmentYear: { type: Number, default: null },
  address: { type: String, default: '' },
  profilePhotoUrl: { type: String, default: '' },
  qrTokenHash: { type: String, default: undefined, unique: true, sparse: true },
  qrTokenEncrypted: { type: String, default: '' },
  isActive: { type: Boolean, default: true },
}, { timestamps: true })

const bookSchema = new mongoose.Schema({
  bookId: { type: String, required: true, unique: true, trim: true },
  title: { type: String, required: true, trim: true },
  author: { type: String, default: '' },
  publisher: { type: String, default: '' },
  isbn: { type: String, default: '' },
  category: { type: String, default: '' },
  edition: { type: String, default: '' },
  description: { type: String, default: '' },
  language: { type: String, default: 'english' },
  displayLanguage: { type: String, default: '' },
  catalogStock: { type: Number, min: 0, default: 0 },
  catalogRecordType: { type: String, default: '' },
  catalogSourceKey: { type: String, default: '' },
  publishedYear: { type: Number, default: null },
  shelfLocation: { type: String, default: '' },
  coverUrl: { type: String, default: '' },
  externalSource: { type: String, default: '' },
  externalKey: { type: String, default: '' },
  externalUrl: { type: String, default: '' },
  stock: { type: Number, required: true, min: 0, default: 0 },
  activeLoans: { type: Number, min: 0, default: 0 },
  isActive: { type: Boolean, default: true },
}, { timestamps: true })

bookSchema.index({ isActive: 1, title: 1, _id: 1 })
bookSchema.index({ isActive: 1, category: 1, title: 1 })
bookSchema.index({ isActive: 1, category: 1, author: 1, title: 1 })
bookSchema.index({ isActive: 1, category: 1, publishedYear: -1, _id: 1 })
bookSchema.index({ isbn: 1 })
bookSchema.index({ externalSource: 1, externalKey: 1 })
bookSchema.index(
  { title: 'text', author: 'text', isbn: 'text', bookId: 'text' },
  { default_language: 'english', language_override: 'language' }
)

const loanSchema = new mongoose.Schema({
  bookId: { type: String, default: null, index: true },
  studentId: { type: String, default: null, index: true },
  issueDate: { type: Date, default: null },
  dueDate: { type: Date, default: null },
  returned: { type: Boolean, default: false },
  returnedAt: { type: Date, default: null },
  fine: { type: Number, min: 0, default: 0 },
  sourceKey: { type: String, unique: true, sparse: true },
}, { timestamps: true })

const attendanceEventSchema = new mongoose.Schema({
  studentId: { type: String, default: null, index: true },
  studentName: { type: String, default: '' },
  direction: { type: String, enum: ['IN', 'OUT'], default: null },
  scannedAt: { type: Date, default: null, index: true },
  scannedDay: { type: String, default: '', index: true },
  sourceKey: { type: String, unique: true, sparse: true },
}, { timestamps: true })

attendanceEventSchema.index({ studentId: 1, createdAt: -1 })

const userSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  passwordHash: { type: String, required: true, select: false },
  role: { type: String, enum: ['admin', 'librarian', 'student'], required: true, index: true },
  studentId: { type: String, default: undefined, unique: true, sparse: true },
  isActive: { type: Boolean, default: true, index: true },
  mustChangePassword: { type: Boolean, default: false },
  lastLoginAt: { type: Date, default: null },
}, { timestamps: true })

const refreshSessionSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  tokenHash: { type: String, required: true, unique: true },
  expiresAt: { type: Date, required: true, index: { expires: 0 } },
  revokedAt: { type: Date, default: null },
  replacedBy: { type: String, default: null },
}, { timestamps: true })

const passwordResetSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  tokenHash: { type: String, required: true, unique: true },
  expiresAt: { type: Date, required: true, index: { expires: 0 } },
  usedAt: { type: Date, default: null },
}, { timestamps: true })

const auditLogSchema = new mongoose.Schema({
  actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
  action: { type: String, required: true, index: true },
  entityType: { type: String, required: true },
  entityId: { type: String, default: null },
  metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
  ipAddress: { type: String, default: null },
}, { timestamps: true })

const categorySchema = new mongoose.Schema({
  name: { type: String, required: true, unique: true, trim: true },
  description: { type: String, default: '' },
  isActive: { type: Boolean, default: true },
}, { timestamps: true })

const publisherSchema = new mongoose.Schema({
  name: { type: String, required: true, unique: true, trim: true },
  isActive: { type: Boolean, default: true },
}, { timestamps: true })

const bookCopySchema = new mongoose.Schema({
  copyId: { type: String, required: true, unique: true, trim: true },
  barcode: { type: String, required: true, unique: true, trim: true },
  bookId: { type: String, required: true, index: true },
  status: {
    type: String,
    enum: ['available', 'borrowed', 'reserved', 'damaged', 'lost'],
    default: 'available',
    index: true,
  },
  shelfLocation: { type: String, default: '' },
}, { timestamps: true })

bookCopySchema.index({ bookId: 1, status: 1, createdAt: 1 })

const borrowTransactionSchema = new mongoose.Schema({
  bookCopyId: { type: String, required: true },
  bookId: { type: String, required: true, index: true },
  studentId: { type: String, required: true, index: true },
  issuedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  returnedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  issueDate: { type: Date, required: true },
  dueDate: { type: Date, required: true, index: true },
  returnedAt: { type: Date, default: null },
  status: { type: String, enum: ['active', 'returned', 'lost'], default: 'active', index: true },
  fineAmountMinor: { type: Number, min: 0, default: 0 },
  sourceKey: { type: String, unique: true, sparse: true },
}, { timestamps: true })

borrowTransactionSchema.index(
  { bookCopyId: 1 },
  { unique: true, partialFilterExpression: { status: 'active' } },
)
borrowTransactionSchema.index({ studentId: 1, status: 1, dueDate: 1 })

const reservationSchema = new mongoose.Schema({
  bookId: { type: String, required: true, index: true },
  studentId: { type: String, required: true, index: true },
  status: {
    type: String,
    enum: ['queued', 'ready', 'fulfilled', 'cancelled', 'expired'],
    default: 'queued',
    index: true,
  },
  active: { type: Boolean, default: true },
  queuedAt: { type: Date, default: Date.now },
  expiresAt: { type: Date, default: null },
  reservedCopyId: { type: String, default: '' },
  fulfilledAt: { type: Date, default: null },
}, { timestamps: true })

reservationSchema.index({ bookId: 1, status: 1, active: 1, queuedAt: 1, createdAt: 1 })
reservationSchema.index(
  { bookId: 1, studentId: 1, active: 1 },
  { unique: true, partialFilterExpression: { active: true } },
)

const fineSchema = new mongoose.Schema({
  studentId: { type: String, required: true, index: true },
  transactionId: { type: mongoose.Schema.Types.ObjectId, ref: 'BorrowTransaction', default: null },
  kind: { type: String, enum: ['overdue', 'lost', 'damaged', 'manual'], required: true },
  amountMinor: { type: Number, required: true, min: 0 },
  outstandingMinor: { type: Number, required: true, min: 0 },
  reason: { type: String, required: true, trim: true },
  waivedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  waivedAt: { type: Date, default: null },
}, { timestamps: true })

const finePaymentSchema = new mongoose.Schema({
  fineId: { type: mongoose.Schema.Types.ObjectId, ref: 'Fine', required: true, index: true },
  studentId: { type: String, required: true, index: true },
  amountMinor: { type: Number, required: true, min: 1 },
  recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  paidAt: { type: Date, default: Date.now },
  reference: { type: String, default: '' },
}, { timestamps: true })

const notificationSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
  studentId: { type: String, default: null, index: true },
  kind: { type: String, required: true, index: true },
  title: { type: String, required: true },
  message: { type: String, required: true },
  readAt: { type: Date, default: null },
  metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
}, { timestamps: true })

const librarySettingsSchema = new mongoose.Schema({
  _id: { type: String, default: 'default' },
  finePerDayMinor: { type: Number, default: 500, min: 0 },
  maximumFineMinor: { type: Number, default: 10000, min: 0 },
  lostBookChargeMinor: { type: Number, default: 50000, min: 0 },
  damagedBookChargeMinor: { type: Number, default: 10000, min: 0 },
  borrowingLimit: { type: Number, default: 5, min: 1 },
  loanPeriodDays: { type: Number, default: 14, min: 1 },
  overdueBorrowingBlocked: { type: Boolean, default: true },
  faceVerificationEnabled: { type: Boolean, default: false },
}, { timestamps: true })

const faceConsentSchema = new mongoose.Schema({
  studentId: { type: String, required: true, index: true },
  consentedAt: { type: Date, default: Date.now },
  withdrawnAt: { type: Date, default: null },
  policyVersion: { type: String, required: true },
  recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
}, { timestamps: true })

const catalogImportSchema = new mongoose.Schema({
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  filename: { type: String, required: true },
  status: { type: String, enum: ['queued', 'counting', 'processing', 'completed', 'failed'], default: 'queued', index: true },
  createCopies: { type: Boolean, default: false },
  totalRows: { type: Number, default: 0 },
  processedRows: { type: Number, default: 0 },
  importedRows: { type: Number, default: 0 },
  updatedRows: { type: Number, default: 0 },
  skippedRows: { type: Number, default: 0 },
  failedRows: { type: Number, default: 0 },
  copiesCreated: { type: Number, default: 0 },
  errorReportReady: { type: Boolean, default: false },
  failureMessage: { type: String, default: '' },
}, { timestamps: true })

export const Student = mongoose.model('Student', studentSchema)
export const Book = mongoose.model('Book', bookSchema)
export const Loan = mongoose.model('Loan', loanSchema)
export const AttendanceEvent = mongoose.model('AttendanceEvent', attendanceEventSchema)
export const User = mongoose.model('User', userSchema)
export const RefreshSession = mongoose.model('RefreshSession', refreshSessionSchema)
export const PasswordReset = mongoose.model('PasswordReset', passwordResetSchema)
export const AuditLog = mongoose.model('AuditLog', auditLogSchema)
export const Category = mongoose.model('Category', categorySchema)
export const Publisher = mongoose.model('Publisher', publisherSchema)
export const BookCopy = mongoose.model('BookCopy', bookCopySchema)
export const BorrowTransaction = mongoose.model('BorrowTransaction', borrowTransactionSchema)
export const Reservation = mongoose.model('Reservation', reservationSchema)
export const Fine = mongoose.model('Fine', fineSchema)
export const FinePayment = mongoose.model('FinePayment', finePaymentSchema)
export const Notification = mongoose.model('Notification', notificationSchema)
export const LibrarySettings = mongoose.model('LibrarySettings', librarySettingsSchema)
export const FaceConsent = mongoose.model('FaceConsent', faceConsentSchema)
export const CatalogImport = mongoose.model('CatalogImport', catalogImportSchema)
