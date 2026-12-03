import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import QRCode from 'qrcode'
import PDFDocument from 'pdfkit'
import { AuditLog, Book, BookCopy, BorrowTransaction } from '../models.js'
import { authenticate, authorize } from '../middleware/auth.js'
import { getStudentQrToken, resolveStudentQr } from '../services/qrService.js'

const router = Router()

function apiError(status, message) {
  const error = new Error(message)
  error.status = status
  return error
}

router.get('/books/:barcode', authenticate, authorize('admin', 'librarian'), async (request, response, next) => {
  try {
    const copy = await BookCopy.findOne({ barcode: request.params.barcode, status: { $ne: 'lost' } }).lean()
    if (!copy) throw apiError(404, 'Book copy not found')
    response.type('png').send(await QRCode.toBuffer(copy.barcode, { type: 'png' }))
  } catch (error) {
    next(error)
  }
})

router.post('/books/resolve', authenticate, authorize('admin', 'librarian'), async (request, response, next) => {
  try {
    const barcode = typeof request.body?.barcode === 'string' ? request.body.barcode.trim() : ''
    if (!barcode || barcode.length > 200) throw apiError(422, 'A valid book-copy barcode is required')
    const copy = await BookCopy.findOne({ barcode }).lean()
    if (!copy) throw apiError(404, 'Book copy not found')
    const book = await Book.findOne({ bookId: copy.bookId, isActive: true }).select('bookId title author category').lean()
    if (!book) throw apiError(404, 'The book for this copy is unavailable')
    response.json({ data: { barcode: copy.barcode, copy_id: copy.copyId, status: copy.status, available: copy.status === 'available', book } })
  } catch (error) {
    next(error)
  }
})

router.post('/books/:barcode/regenerate', authenticate, authorize('admin'), async (request, response, next) => {
  try {
    const copy = await BookCopy.findOne({ barcode: request.params.barcode })
    if (!copy) throw apiError(404, 'Book copy not found')
    const previousBarcode = copy.barcode
    copy.barcode = `${copy.bookId}-${randomUUID()}`
    await copy.save()
    await AuditLog.create({
      actorId: request.user._id,
      action: 'library.book_copy.qr_regenerated',
      entityType: 'book_copy',
      entityId: copy.copyId,
      metadata: { previousBarcode, barcode: copy.barcode },
      ipAddress: request.ip,
    })
    response.json({ data: { copy_id: copy.copyId, barcode: copy.barcode } })
  } catch (error) {
    next(error)
  }
})

router.post('/books/labels.pdf', authenticate, authorize('admin', 'librarian'), async (request, response, next) => {
  try {
    const bookId = typeof request.body?.bookId === 'string' ? request.body.bookId.trim() : ''
    const rawLimit = request.body?.limit ?? 300
    const limit = Number(rawLimit)
    if (!bookId || bookId.length > 100) throw apiError(422, 'A valid book ID is required')
    if (!Number.isInteger(limit) || limit < 1 || limit > 300) throw apiError(422, 'Label count must be between 1 and 300')
    const book = await Book.findOne({ bookId, isActive: true }).select('bookId title author').lean()
    if (!book) throw apiError(404, 'Book not found')
    const copies = await BookCopy.find({ bookId, status: { $ne: 'lost' } })
      .select('copyId barcode status shelfLocation')
      .sort({ createdAt: 1 })
      .limit(limit)
      .lean()
    if (!copies.length) throw apiError(404, 'No physical copies are registered for this book yet')

    const document = new PDFDocument({ size: 'A4', margins: { top: 0, right: 0, bottom: 0, left: 0 }, autoFirstPage: true })
    response.setHeader('Content-Type', 'application/pdf')
    response.setHeader('Content-Disposition', `attachment; filename="${bookId.replace(/[^a-zA-Z0-9_-]/g, '_')}-qr-labels.pdf"`)
    document.pipe(response)

    const pageWidth = document.page.width
    const pageHeight = document.page.height
    const marginX = 24
    const marginY = 24
    const columns = 3
    const rows = 8
    const gutterX = 7
    const gutterY = 6
    const cellWidth = (pageWidth - (marginX * 2) - (gutterX * (columns - 1))) / columns
    const cellHeight = (pageHeight - (marginY * 2) - (gutterY * (rows - 1))) / rows
    const qrSize = 58

    for (let index = 0; index < copies.length; index += 1) {
      if (index > 0 && index % (columns * rows) === 0) document.addPage({ size: 'A4', margins: { top: 0, right: 0, bottom: 0, left: 0 } })
      const pageIndex = index % (columns * rows)
      const column = pageIndex % columns
      const row = Math.floor(pageIndex / columns)
      const x = marginX + column * (cellWidth + gutterX)
      const y = marginY + row * (cellHeight + gutterY)
      const copy = copies[index]
      const qr = await QRCode.toBuffer(copy.barcode, { type: 'png', errorCorrectionLevel: 'H', margin: 1, width: 240 })

      document.save()
      document.roundedRect(x, y, cellWidth, cellHeight, 5).lineWidth(0.6).strokeColor('#c8d4cc').stroke()
      document.image(qr, x + 8, y + 15, { fit: [qrSize, qrSize] })
      document.fillColor('#263b33').font('Helvetica-Bold').fontSize(8)
        .text(book.title.slice(0, 72), x + 74, y + 17, { width: cellWidth - 82, height: 30, ellipsis: true })
      document.fillColor('#52645b').font('Helvetica').fontSize(7)
        .text(`COPY: ${copy.copyId}`, x + 74, y + 52, { width: cellWidth - 82, height: 12, ellipsis: true })
      document.fillColor('#52645b').fontSize(7)
        .text(`STATUS: ${copy.status.toUpperCase()}`, x + 74, y + 66, { width: cellWidth - 82 })
      if (copy.shelfLocation) document.text(`SHELF: ${copy.shelfLocation}`, x + 74, y + 77, { width: cellWidth - 82 })
      document.restore()
    }
    document.end()
  } catch (error) {
    if (!response.headersSent) next(error)
    else response.destroy(error)
  }
})

router.get('/students/:studentId', authenticate, authorize('admin', 'librarian', 'student'), async (request, response, next) => {
  try {
    const { studentId } = request.params
    if (request.user.role === 'student' && request.user.studentId !== studentId) {
      return response.status(403).json({ error: { code: 'FORBIDDEN', message: 'You can only view your own student ID.' } })
    }
    const token = await getStudentQrToken(studentId)
    response.type('png').send(await QRCode.toBuffer(token, { type: 'png' }))
  } catch (error) {
    next(error)
  }
})

router.post('/resolve', authenticate, authorize('admin', 'librarian'), async (request, response, next) => {
  try {
    const student = await resolveStudentQr(request.body?.token)
    const transactions = await BorrowTransaction.find({ studentId: student.studentId, status: 'active' })
      .select('bookId bookCopyId issueDate dueDate status fineAmountMinor').lean()
    response.json({
      data: {
        student: {
          student_id: student.studentId,
          name: student.name,
          email: student.email || '',
          phone: student.mobile || '',
          department: student.department,
          course: student.course,
          year: student.year,
          is_active: student.isActive,
        },
        current_borrowings: transactions,
      },
    })
  } catch (error) {
    next(error)
  }
})

router.post('/students/:studentId/regenerate', authenticate, authorize('admin'), async (request, response, next) => {
  try {
    const { studentId } = request.params
    const token = await getStudentQrToken(studentId, { rotate: true })
    await AuditLog.create({
      actorId: request.user._id,
      action: 'student.qr.regenerated',
      entityType: 'student',
      entityId: studentId,
      ipAddress: request.ip,
    })
    response.json({ data: { student_id: studentId, qr_token: token } })
  } catch (error) {
    next(error)
  }
})

export default router
