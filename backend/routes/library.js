
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { access, mkdir, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { Router } from 'express'
import { z } from 'zod'
import mongoose from 'mongoose'
import multer from 'multer'
import rateLimit from 'express-rate-limit'
import { fileURLToPath } from 'node:url'

import {
  Book,
  BookCopy,
  BorrowTransaction,
  AuditLog,
  CatalogImport,
  Fine,
  FinePayment,
  LibrarySettings,
  Notification,
  Reservation,
  Student,
  User,
} from '../models.js'

import { authenticate, authorize } from '../middleware/auth.js'

const router = Router()

async function withOptionalTransaction(work) {
  const client = mongoose.connection.getClient()
  const topology = await client
    .db()
    .admin()
    .command({ hello: 1 })

  // Standalone MongoDB does not support transactions.
  if (!topology.setName && topology.msg !== 'isdbgrid') {
    return work(null)
  }

  const session = await mongoose.startSession()

  try {
    let result

    await session.withTransaction(async () => {
      result = await work(session)
    })

    return result
  } finally {
    await session.endSession()
  }
}

// --------------------------------------------------
// Configuration
// --------------------------------------------------

function configuredBatchSize(name, fallback, maximum) {
  const raw = process.env[name]

  if (!raw) return fallback

  const value = Number(raw)

  if (
    !Number.isInteger(value) ||
    value < 1 ||
    value > maximum
  ) {
    throw new Error(
      `${name} must be an integer between 1 and ${maximum}`
    )
  }

  return value
}

const catalogBatchSize = configuredBatchSize(
  'CATALOG_IMPORT_BATCH_SIZE',
  500,
  2000
)

const copyBatchSize = configuredBatchSize(
  'CATALOG_COPY_BATCH_SIZE',
  1000,
  5000
)

// CSV upload protection.
// The supplied 100,000-row test dataset fits within 64 MB.
const csvUploadLimitMb = 64

const csvUpload = multer({
  storage: multer.diskStorage({
    destination: tmpdir(),

    filename: (_request, _file, callback) => {
      callback(
        null,
        `libracore-import-${randomUUID()}.csv`
      )
    },
  }),

  limits: {
    fileSize: csvUploadLimitMb * 1024 * 1024,
    files: 1,
  },

  fileFilter: (_request, file, callback) => {
    if (!/\.csv$/i.test(file.originalname)) {
      return callback(
        apiError(422, 'Only CSV files are accepted')
      )
    }

    callback(null, true)
  },
})

// Shared import limit: maximum 5 imports per hour per IP.
const catalogImportLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  skip: () => process.env.NODE_ENV === 'test',
  standardHeaders: 'draft-8',
  legacyHeaders: false,
})

const openLibrarySearchLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
})

// --------------------------------------------------
// Upload middleware
// --------------------------------------------------

function uploadCatalogCsv(request, response, next) {
  csvUpload.single('file')(request, response, (error) => {
    if (!error) return next()

    if (
      error instanceof multer.MulterError &&
      error.code === 'LIMIT_FILE_SIZE'
    ) {
      return next(
        apiError(
          413,
          `CSV file exceeds the ${csvUploadLimitMb} MB upload limit`
        )
      )
    }

    if (error instanceof multer.MulterError) {
      return next(
        apiError(422, 'CSV upload is invalid')
      )
    }

    return next(error)
  })
}

// --------------------------------------------------
// Validation schemas
// --------------------------------------------------

const studentSchema = z.object({
  studentId: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(200),
  email: z.string()
    .trim()
    .email()
    .max(254)
    .transform((value) => value.toLowerCase()),
  mobile: z.string().trim().max(30).optional(),
  department: z.string().trim().max(100).optional(),
  course: z.string().trim().max(100).optional(),
  year: z.string().trim().max(30).optional(),
}).strict()

const bookSchema = z.object({
  bookId: z.string().trim().min(1).max(100),
  title: z.string().trim().min(1).max(300),
  author: z.string().trim().max(200).optional(),
  publisher: z.string().trim().max(200).optional(),
  isbn: z.string().trim().max(30).optional(),
  category: z.string().trim().max(100).optional(),
  edition: z.string().trim().max(100).optional(),
  description: z.string().trim().max(5000).optional(),
  language: z.string().trim().max(100).optional(),

  coverUrl: z.string()
    .trim()
    .max(2048)
    .optional()
    .refine(
      (value) =>
        !value || isSafeImageUrl(value),
      'Image URL must use HTTP or HTTPS and cannot contain credentials'
    )
    .transform((value) =>
      value ? safeImageUrl(value) : ''
    ),

  publishedYear: z.number()
    .int()
    .min(0)
    .max(3000)
    .nullable()
    .optional(),

  shelfLocation: z.string().trim().max(100).optional(),

  copies: z.number()
    .int()
    .min(0)
    .max(2000)
    .default(1),
}).strict()

// --------------------------------------------------
// Common helpers
// --------------------------------------------------

function apiError(status, message) {
  const error = new Error(message)
  error.status = status
  return error
}

function pageOptions(query) {
  const page = Number(query.page || 1)
  const limit = Number(query.limit || 20)

  if (
    !Number.isInteger(page) ||
    page < 1 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100
  ) {
    throw apiError(
      422,
      'page must be positive and limit must be between 1 and 100'
    )
  }

  return {
    page,
    limit,
    skip: (page - 1) * limit,
  }
}

function escapedRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function withValidation(schema, body) {
  const parsed = schema.safeParse(body)

  if (!parsed.success) {
    throw apiError(422, 'Request data is invalid')
  }

  return parsed.data
}

// --------------------------------------------------
// File paths
// --------------------------------------------------

const reportDirectory = fileURLToPath(
  new URL('../data/import-errors/', import.meta.url)
)

const bundledSampleCatalogPath = fileURLToPath(
  new URL('../data/libracore_100000_books_synthetic.csv', import.meta.url)
)

// --------------------------------------------------
// CSV parsing
// --------------------------------------------------

function assertCsvHeaders(
  headers,
  requiredHeaderGroups,
  errorMessage
) {
  if (
    requiredHeaderGroups.some(
      (group) => !group.some((name) => headers.includes(name))
    )
  ) {
    throw apiError(422, errorMessage)
  }
}

async function* streamCsvRecords(filePath, {
  requiredHeaderGroups = [['title', 'book_title']],
  headerError = 'CSV must contain a title column',
} = {}) {
  let headers
  let row = []
  let field = ''
  let quoted = false
  let pendingQuote = false
  let recordLength = 0

  for await (
    const chunk of createReadStream(filePath, {
      encoding: 'utf8',
    })
  ) {
    for (let index = 0; index < chunk.length; index += 1) {
      const character = chunk[index]
      recordLength += 1

      if (
        quoted &&
        (character === '\n' || character === '\r') &&
        recordLength > 65536
      ) {
        if (!headers) {
          throw apiError(422, 'CSV header is malformed')
        }

        row.push(field)

        yield {
          ...Object.fromEntries(
            headers.map((header, column) => [
              header,
              row[column]?.trim() || '',
            ])
          ),
          _csvError:
            'CSV record exceeds 64 KB while a quoted field is open',
        }

        row = []
        field = ''
        quoted = false
        pendingQuote = false
        recordLength = 0

        if (
          character === '\r' &&
          chunk[index + 1] === '\n'
        ) {
          index += 1
        }

        continue
      }

      if (pendingQuote) {
        pendingQuote = false

        if (character === '"') {
          field += '"'
          continue
        }

        quoted = false
      }

      if (character === '"') {
        if (quoted) {
          pendingQuote = true
        } else {
          quoted = true
        }
      } else if (character === ',' && !quoted) {
        row.push(field)
        field = ''
      } else if (
        (character === '\n' || character === '\r') &&
        !quoted
      ) {
        if (
          character === '\r' &&
          chunk[index + 1] === '\n'
        ) {
          index += 1
        }

        row.push(field)

        if (headers) {
          if (row.some((value) => value.trim())) {
            yield Object.fromEntries(
              headers.map((header, column) => [
                header,
                row[column]?.trim() || '',
              ])
            )
          }
        } else {
          headers = row.map((value) =>
            value.replace(/^\ufeff/, '').trim().toLowerCase()
          )

          assertCsvHeaders(
            headers,
            requiredHeaderGroups,
            headerError
          )
        }

        row = []
        field = ''
        recordLength = 0
      } else {
        field += character
      }
    }
  }

  if (quoted && !pendingQuote) {
    if (!headers) {
      throw apiError(
        422,
        'CSV header contains an unterminated quoted field'
      )
    }

    row.push(field)

    if (row.some((value) => value.trim())) {
      yield {
        ...Object.fromEntries(
          headers.map((header, column) => [
            header,
            row[column]?.trim() || '',
          ])
        ),
        _csvError: 'CSV record has an unterminated quoted field',
      }
    }

    return
  }

  row.push(field)

  if (!headers && row.some((value) => value.trim())) {
    headers = row.map((value) =>
      value.replace(/^\ufeff/, '').trim().toLowerCase()
    )

    assertCsvHeaders(
      headers,
      requiredHeaderGroups,
      headerError
    )

    return
  }

  if (headers && row.some((value) => value.trim())) {
    yield Object.fromEntries(
      headers.map((header, column) => [
        header,
        row[column]?.trim() || '',
      ])
    )
  }
}

// --------------------------------------------------
// CSV report generation
// --------------------------------------------------

function csvCell(value) {
  let text = String(value ?? '')

  if (/^[\t\r ]*[=+\-@]/.test(text)) {
    text = `'${text}`
  }

  return `"${text.replace(/"/g, '""')}"`
}

async function writeReportRow(stream, row) {
  await new Promise((resolveWrite, rejectWrite) => {
    stream.write(
      `${row.map(csvCell).join(',')}\r\n`,
      (error) =>
        error
          ? rejectWrite(error)
          : resolveWrite()
    )
  })
}

// --------------------------------------------------
// Catalogue ID and ISBN helpers
// --------------------------------------------------

function stableCatalogId(record, title, author, year) {
  const explicitId = record.bookid || record.id

  const sourceKey = explicitId
    ? `bookid:${explicitId}`
    : record.openlibrary_edition_id
      ? `edition:${record.openlibrary_edition_id}`
      : record.openlibrary_edition
        ? `edition:${record.openlibrary_edition}`
        : record.archive_id
          ? `archive:${record.archive_id}`
          : record.ocaid
            ? `archive:${record.ocaid}`
            : normalizeIsbn(record.isbn)
              ? `isbn:${normalizeIsbn(record.isbn)}`
              : `${title.toLowerCase()}|${author.toLowerCase()}|${year || ''}`

  return `REF-${createHash('sha256')
    .update(sourceKey.trim().toLowerCase())
    .digest('hex')
    .slice(0, 40)}`
}

function normalizeIsbn(value) {
  return String(value || '')
    .replace(/[^0-9Xx]/g, '')
    .toUpperCase()
    .slice(0, 30)
}

// --------------------------------------------------
// Language normalization
// --------------------------------------------------

const textIndexLanguageAliases = new Map([
  ['da', 'da'], ['dan', 'da'], ['danish', 'da'],
  ['nl', 'nl'], ['dut', 'nl'], ['nld', 'nl'], ['dutch', 'nl'],
  ['en', 'en'], ['eng', 'en'], ['english', 'en'],
  ['fi', 'fi'], ['fin', 'fi'], ['finnish', 'fi'],
  ['fr', 'fr'], ['fra', 'fr'], ['fre', 'fr'], ['french', 'fr'],
  ['de', 'de'], ['deu', 'de'], ['ger', 'de'], ['german', 'de'],
  ['hu', 'hu'], ['hun', 'hu'], ['hungarian', 'hu'],
  ['it', 'it'], ['ita', 'it'], ['italian', 'it'],
  ['nb', 'nb'], ['nob', 'nb'], ['nno', 'nb'], ['nor', 'nb'], ['norwegian', 'nb'],
  ['pt', 'pt'], ['por', 'pt'], ['portuguese', 'pt'],
  ['ro', 'ro'], ['ron', 'ro'], ['rum', 'ro'], ['romanian', 'ro'],
  ['ru', 'ru'], ['rus', 'ru'], ['russian', 'ru'],
  ['es', 'es'], ['spa', 'es'], ['spanish', 'es'],
  ['sv', 'sv'], ['swe', 'sv'], ['swedish', 'sv'],
  ['tr', 'tr'], ['tur', 'tr'], ['turkish', 'tr'],
])

const displayLanguageAliases = new Map([
  ['eng', 'English'], ['hin', 'Hindi'], ['tel', 'Telugu'], ['tam', 'Tamil'],
  ['ben', 'Bengali'], ['mar', 'Marathi'], ['urd', 'Urdu'], ['jpn', 'Japanese'],
  ['kor', 'Korean'], ['zho', 'Chinese'], ['chi', 'Chinese'], ['ara', 'Arabic'],
  ['tha', 'Thai'], ['vie', 'Vietnamese'], ['ind', 'Indonesian'], ['msa', 'Malay'],
  ['ell', 'Greek'], ['heb', 'Hebrew'], ['ukr', 'Ukrainian'], ['pol', 'Polish'],
  ['ces', 'Czech'], ['cze', 'Czech'], ['slo', 'Slovak'], ['slk', 'Slovak'],
])

function normalizeTextIndexLanguage(value) {
  const key = String(value || '').trim().toLowerCase()

  return textIndexLanguageAliases.get(key) || 'none'
}

function displayLanguageLabel(value) {
  const raw = String(value || '').trim()

  if (!raw) return ''

  return displayLanguageAliases.get(raw.toLowerCase()) || raw
}

// --------------------------------------------------
// Image URL validation
// --------------------------------------------------

function safeImageUrl(value) {
  const imageUrl = String(value || '').trim()

  if (!imageUrl) return ''

  if (imageUrl.length > 2048) {
    throw new Error('Image URL exceeds 2048 characters')
  }

  let parsed

  try {
    parsed = new URL(imageUrl)
  } catch {
    throw new Error(
      'Image URL must be a valid HTTP or HTTPS URL'
    )
  }

  if (
    !['http:', 'https:'].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password
  ) {
    throw new Error(
      'Image URL must use HTTP or HTTPS and cannot contain credentials'
    )
  }

  return parsed.href
}

function isSafeImageUrl(value) {
  try {
    safeImageUrl(value)
    return true
  } catch {
    return false
  }
}

// --------------------------------------------------
// Catalogue row counting
// --------------------------------------------------

async function countCatalogRows(filePath) {
  let totalRows = 0

  for await (const _record of streamCsvRecords(filePath)) {
    totalRows += 1
  }

  return totalRows
}

// --------------------------------------------------
// Catalogue import processing
// --------------------------------------------------

async function processCatalogImport(
  job,
  filePath,
  ipAddress,
  { removeSourceFile = true } = {}
) {
  const reportPath = resolve(
    reportDirectory,
    `${job._id}.csv`
  )

  let reportStream
  let rows = 0
  let imported = 0
  let skipped = 0
  let failed = 0
  let copiesCreated = 0
  let batch = []

  const seen = new Set()
  const seenIsbns = new Set()

  try {
    await mkdir(dirname(reportPath), {
      recursive: true,
    })

    reportStream = createWriteStream(reportPath, {
      encoding: 'utf8',
    })

    await writeReportRow(reportStream, [
      'row',
      'reason',
      'title',
      'author',
      'isbn',
      'stock',
      'imageUrl',
    ])

    await CatalogImport.updateOne(
      { _id: job._id },
      { $set: { status: 'counting' } }
    )

    const totalRows = await countCatalogRows(filePath)

    await CatalogImport.updateOne(
      { _id: job._id },
      { $set: { status: 'processing', totalRows } }
    )

    async function flushBatch() {
      if (!batch.length) return

      const current = batch
      batch = []

      const recordIds = current.map(
        ({ bookId }) => bookId
      )

      const isbns = [
        ...new Set(
          current
            .map(({ book }) => book.isbn)
            .filter(Boolean)
        ),
      ]

      const existingFilter = [
        { bookId: { $in: recordIds } },
      ]

      if (isbns.length) {
        existingFilter.push({
          isbn: { $in: isbns },
        })
      }

      const existingBooks = await Book.find({
        $or: existingFilter,
      })
        .select('bookId isbn catalogSourceKey')
        .lean()

      const existingById = new Map(
        existingBooks.map((book) => [
          book.bookId,
          book,
        ])
      )

      const existingByIsbn = new Map()

      for (const book of existingBooks) {
        const normalizedIsbn = normalizeIsbn(book.isbn)

        if (
          normalizedIsbn &&
          !existingByIsbn.has(normalizedIsbn)
        ) {
          existingByIsbn.set(normalizedIsbn, book)
        }
      }

      const toInsert = []
      const eligible = []

      for (const item of current) {
        const foundById = existingById.get(item.bookId)

        const foundByIsbn = item.book.isbn
          ? existingByIsbn.get(item.book.isbn)
          : null

        if (
          foundById?.catalogSourceKey === item.bookId &&
          (!foundByIsbn ||
            foundByIsbn.bookId === item.bookId)
        ) {
          skipped += 1

          await writeReportRow(reportStream, [
            item.row,
            'Catalogue record already imported; existing fields were retained',
            item.book.title,
            item.book.author,
            item.book.isbn,
            item.book.catalogStock,
            item.book.coverUrl,
          ])

          eligible.push(item)
        } else if (foundById || foundByIsbn) {
          skipped += 1

          await writeReportRow(reportStream, [
            item.row,
            'Existing catalogue record retained; imported fields were not overwritten',
            item.book.title,
            item.book.author,
            item.book.isbn,
            item.book.catalogStock,
            item.book.coverUrl,
          ])
        } else {
          toInsert.push(item)
        }
      }

      if (toInsert.length) {
        const result = await Book.bulkWrite(
          toInsert.map(({ bookId, book }) => ({
            updateOne: {
              filter: { bookId },
              update: {
                $setOnInsert: {
                  ...book,
                  bookId,
                  catalogSourceKey: bookId,
                  stock: 0,
                  activeLoans: 0,
                  isActive: true,
                },
              },
              upsert: true,
            },
          })),
          { ordered: false }
        )

        imported += result.upsertedCount

        const insertedBooks = await Book.find({
          bookId: {
            $in: toInsert.map(({ bookId }) => bookId),
          },
        })
          .select('bookId catalogSourceKey')
          .lean()

        const insertedById = new Map(
          insertedBooks.map((book) => [
            book.bookId,
            book,
          ])
        )

        for (const item of toInsert) {
          if (
            insertedById.get(item.bookId)?.catalogSourceKey ===
            item.bookId
          ) {
            eligible.push(item)
          } else {
            skipped += 1

            await writeReportRow(reportStream, [
              item.row,
              'A matching catalogue record was added concurrently and was retained',
              item.book.title,
              item.book.author,
              item.book.isbn,
              item.book.catalogStock,
              item.book.coverUrl,
            ])
          }
        }
      }

      if (job.createCopies && eligible.length) {
        let copyOperations = []

        async function flushCopyOperations() {
          if (!copyOperations.length) return

          const copyResult = await BookCopy.bulkWrite(
            copyOperations,
            { ordered: false }
          )

          copiesCreated += copyResult.upsertedCount
          copyOperations = []
        }

        for (const item of eligible) {
          for (
            let copyNumber = 1;
            copyNumber <= item.book.catalogStock;
            copyNumber += 1
          ) {
            const copyId = `${item.bookId}-COPY-${String(copyNumber).padStart(6, '0')}`

            copyOperations.push({
              updateOne: {
                filter: { copyId },
                update: {
                  $setOnInsert: {
                    copyId,
                    barcode: copyId,
                    bookId: item.bookId,
                    status: 'available',
                    shelfLocation: '',
                  },
                },
                upsert: true,
              },
            })

            if (copyOperations.length >= copyBatchSize) {
              await flushCopyOperations()
            }
          }
        }

        await flushCopyOperations()

        await Book.bulkWrite(
          eligible.map((item) => ({
            updateOne: {
              filter: {
                bookId: item.bookId,
                catalogSourceKey: item.bookId,
              },
              update: {
                $max: {
                  stock: item.book.catalogStock,
                },
              },
            },
          })),
          { ordered: false }
        )

        for (const item of eligible) {
          for (
            let copyIndex = 0;
            copyIndex < item.book.catalogStock;
            copyIndex += 1
          ) {
            const promoted = await promoteWaitlist(item.bookId)

            if (!promoted) break
          }
        }
      }

      await CatalogImport.updateOne(
        { _id: job._id },
        {
          $set: {
            processedRows: rows,
            importedRows: imported,
            skippedRows: skipped,
            failedRows: failed,
            copiesCreated,
          },
        }
      )
    }

    for await (const record of streamCsvRecords(filePath)) {
      rows += 1

      if (record._csvError) {
        failed += 1

        await writeReportRow(reportStream, [
          rows + 1,
          record._csvError,
          record.title || record.book_title || '',
          record.author || '',
          record.isbn || '',
          record.stock || record.copies || '',
          record.imageurl || record.image_url || '',
        ])

        if (rows % 250 === 0) {
          await CatalogImport.updateOne(
            { _id: job._id },
            {
              $set: {
                processedRows: rows,
                importedRows: imported,
                skippedRows: skipped,
                failedRows: failed,
                copiesCreated,
              },
            }
          )
        }

        continue
      }

      const title = (
        record.title ||
        record.book_title ||
        ''
      ).trim()

      const author = (record.author || '').trim()
      const publisher = (record.publisher || '').trim()

      const category = (
        record.category ||
        record.subject ||
        'Reference'
      ).trim()

      const rawIsbn = String(record.isbn || '')
      const isbn = normalizeIsbn(rawIsbn)

      const description = (record.description || '').trim()
      const language = (record.language || '').trim()

      const yearRaw = (
        record.publishedyear ||
        record.published_year ||
        record.year ||
        ''
      ).trim()

      const stockRaw = (
        record.stock ??
        record.copies ??
        ''
      ).trim()

      const stock = stockRaw ? Number(stockRaw) : 0
      const year = yearRaw ? Number(yearRaw) : null

      const imageUrlRaw =
        record.imageurl ||
        record.image_url ||
        record.coverurl ||
        ''

      let coverUrl = ''
      let validationError = ''

      if (!title || title.length > 300) {
        validationError =
          'Title is required and must be 300 characters or fewer'
      } else if (author.length > 200) {
        validationError = 'Author must be 200 characters or fewer'
      } else if (publisher.length > 200) {
        validationError = 'Publisher must be 200 characters or fewer'
      } else if (category.length > 100) {
        validationError = 'Category must be 100 characters or fewer'
      } else if (
        rawIsbn.length > 100 ||
        rawIsbn.replace(/[^0-9Xx]/g, '').length > 30
      ) {
        validationError = 'ISBN must be 30 characters or fewer'
      } else if (description.length > 5000) {
        validationError = 'Description must be 5000 characters or fewer'
      } else if (language.length > 100) {
        validationError = 'Language must be 100 characters or fewer'
      } else if (
        !Number.isInteger(stock) ||
        stock < 0 ||
        stock > 2000
      ) {
        validationError =
          'Stock must be a whole number between 0 and 2000'
      } else if (
        yearRaw &&
        (!Number.isInteger(year) || year < 0 || year > 3000)
      ) {
        validationError =
          'Publication year must be a whole number between 0 and 3000'
      } else if (String(imageUrlRaw).length > 2048) {
        validationError = 'Image URL exceeds 2048 characters'
      } else {
        try {
          coverUrl = safeImageUrl(imageUrlRaw)
        } catch (error) {
          validationError = error.message
        }
      }

      if (validationError) {
        failed += 1

        await writeReportRow(reportStream, [
          rows + 1,
          validationError,
          title,
          author,
          isbn,
          stockRaw,
          imageUrlRaw,
        ])
      } else {
        const bookId = stableCatalogId(
          record,
          title,
          author,
          year
        )

        if (
          seen.has(bookId) ||
          (isbn && seenIsbns.has(isbn))
        ) {
          skipped += 1

          await writeReportRow(reportStream, [
            rows + 1,
            'Duplicate ISBN or stable record identifier in this CSV',
            title,
            author,
            isbn,
            stock,
            coverUrl,
          ])
        } else {
          seen.add(bookId)

          if (isbn) seenIsbns.add(isbn)

          batch.push({
            row: rows + 1,
            bookId,
            book: {
              title,
              author,
              publisher,
              isbn,
              category,
              edition: (record.edition || '').trim().slice(0, 100),
              description,
              language: normalizeTextIndexLanguage(language),
              displayLanguage: displayLanguageLabel(language),
              catalogStock: stock,
              catalogRecordType: (
                record.recordtype ||
                record.record_type ||
                ''
              ).trim().slice(0, 100),
              coverUrl,
              publishedYear: year,
              shelfLocation: '',
            },
          })

          if (batch.length >= catalogBatchSize) {
            await flushBatch()
          }
        }
      }

      if (rows % 250 === 0) {
        await CatalogImport.updateOne(
          { _id: job._id },
          {
            $set: {
              processedRows: rows,
              importedRows: imported,
              skippedRows: skipped,
              failedRows: failed,
              copiesCreated,
            },
          }
        )
      }
    }

    await flushBatch()

    await new Promise((resolveFinish, rejectFinish) => {
      reportStream.end((error) =>
        error
          ? rejectFinish(error)
          : resolveFinish()
      )
    })

    await CatalogImport.updateOne(
      { _id: job._id },
      {
        $set: {
          status: 'completed',
          totalRows,
          processedRows: rows,
          importedRows: imported,
          updatedRows: 0,
          skippedRows: skipped,
          failedRows: failed,
          copiesCreated,
          errorReportReady: failed + skipped > 0,
        },
      }
    )

    await AuditLog.create({
      actorId: job.createdBy,
      action: 'library.books.imported',
      entityType: 'catalog',
      entityId: String(job._id),
      metadata: {
        filename: job.filename,
        imported,
        skipped,
        failed,
        copiesCreated,
        processedRows: rows,
      },
      ipAddress,
    })
  } catch (error) {
    reportStream?.destroy()

    await CatalogImport.updateOne(
      { _id: job._id },
      {
        $set: {
          status: 'failed',
          processedRows: rows,
          importedRows: imported,
          skippedRows: skipped,
          failedRows: failed,
          copiesCreated,
          failureMessage: error.message,
        },
      }
    )
  } finally {
    if (removeSourceFile) {
      await unlink(filePath).catch((error) => {
        if (error.code !== 'ENOENT') {
          console.error(
            'Failed to remove catalog upload:',
            error
          )
        }
      })
    }
  }
}

// --------------------------------------------------
// Sample catalogue import
// --------------------------------------------------

router.post(
  '/books/import/sample',
  authenticate,
  authorize('admin'),
  catalogImportLimiter,
  async (request, response, next) => {
    try {
      await access(bundledSampleCatalogPath)

      const job = await CatalogImport.create({
        createdBy: request.user._id,
        filename: 'libracore_100000_books_synthetic.csv',
        status: 'queued',
        createCopies: false,
      })

      void processCatalogImport(
        job,
        bundledSampleCatalogPath,
        request.ip,
        { removeSourceFile: false }
      )

      response.status(202).json({
        data: {
          importId: String(job._id),
          status: job.status,
          synthetic: true,
        },
      })
    } catch (error) {
      next(
        error.code === 'ENOENT'
          ? apiError(404, 'Bundled sample catalogue CSV is not available')
          : error
      )
    }
  }
)

// --------------------------------------------------
// Catalogue CSV import
// --------------------------------------------------

router.post(
  '/books/import',
  authenticate,
  authorize('admin'),
  catalogImportLimiter,
  uploadCatalogCsv,
  async (request, response, next) => {
    try {
      if (!request.file) {
        throw apiError(422, 'A CSV file is required')
      }

      if (!/\.csv$/i.test(request.file.originalname)) {
        await unlink(request.file.path).catch(() => {})

        throw apiError(422, 'Only CSV files are accepted')
      }

      const options = z.object({
        createCopies: z.enum(['true', 'false']).optional(),
      }).safeParse(request.body || {})

      if (!options.success) {
        throw apiError(422, 'createCopies must be true or false')
      }

      const job = await CatalogImport.create({
        createdBy: request.user._id,
        filename: request.file.originalname.slice(0, 255),
        status: 'queued',
        createCopies: options.data.createCopies === 'true',
      })

      void processCatalogImport(
        job,
        request.file.path,
        request.ip
      )

      response.status(202).json({
        data: {
          importId: String(job._id),
          status: job.status,
        },
      })
    } catch (error) {
      if (request.file?.path) {
        await unlink(request.file.path).catch(() => {})
      }

      next(error)
    }
  }
)

// --------------------------------------------------
// Catalogue import history
// --------------------------------------------------

router.get(
  '/books/imports',
  authenticate,
  authorize('admin'),
  async (_request, response, next) => {
    try {
      const imports = await CatalogImport.find()
        .populate('createdBy', 'email')
        .sort({ createdAt: -1 })
        .limit(50)
        .lean()

      response.json({ data: imports })
    } catch (error) {
      next(error)
    }
  }
)

router.get(
  '/books/imports/:importId',
  authenticate,
  authorize('admin'),
  async (request, response, next) => {
    try {
      const job = await CatalogImport.findById(
        request.params.importId
      ).lean()

      if (!job) throw apiError(404, 'Import not found')

      response.json({ data: job })
    } catch (error) {
      next(error)
    }
  }
)

router.get(
  '/books/imports/:importId/errors',
  authenticate,
  authorize('admin'),
  async (request, response, next) => {
    try {
      const job = await CatalogImport.findById(
        request.params.importId
      ).lean()

      if (!job) throw apiError(404, 'Import not found')

      if (!job.errorReportReady) {
        throw apiError(404, 'This import has no row errors')
      }

      response.download(
        resolve(reportDirectory, `${job._id}.csv`),
        `${job._id}-errors.csv`
      )
    } catch (error) {
      next(error)
    }
  }
)

// --------------------------------------------------
// Public catalogue categories
// --------------------------------------------------

router.get(
  '/books/categories',
  async (_request, response, next) => {
    try {
      const data = await Book.distinct('category', {
        isActive: true,
        category: { $ne: '' },
      })

      response.json({
        data: data.sort((left, right) =>
          left.localeCompare(right)
        ),
      })
    } catch (error) {
      next(error)
    }
  }
)

// --------------------------------------------------
// Public book catalogue
// --------------------------------------------------

router.get(
  '/books',
  async (request, response, next) => {
    try {
      const { page, limit, skip } = pageOptions(
        request.query
      )

      const query = z.object({
        search: z.string().trim().max(100).optional().default(''),
        category: z.string().trim().max(100).optional().default(''),
        sort: z.enum([
          'title_asc',
          'title_desc',
          'author_asc',
          'year_desc',
        ]).optional().default('title_asc'),
      }).safeParse(request.query)

      if (!query.success) {
        throw apiError(
          422,
          'Search, category, or sort value is invalid'
        )
      }

      const {
        search,
        category,
        sort: sortKey,
      } = query.data

      const filter = { isActive: true }

      if (search) {
        filter.$text = { $search: search }
      }

      if (category) {
        filter.category = category
      }

      const sort = {
        title_asc: { title: 1, _id: 1 },
        title_desc: { title: -1, _id: -1 },
        author_asc: { author: 1, title: 1, _id: 1 },
        year_desc: { publishedYear: -1, title: 1, _id: 1 },
      }[sortKey]

      const [items, total] = await Promise.all([
        Book.find(filter)
          .sort(sort)
          .skip(skip)
          .limit(limit)
          .lean(),

        Book.countDocuments(filter),
      ])

      const ids = items.map((book) => book.bookId)

      const copyCounts = ids.length
        ? await BookCopy.aggregate([
            {
              $match: {
                bookId: { $in: ids },
              },
            },
            {
              $group: {
                _id: {
                  bookId: '$bookId',
                  status: '$status',
                },
                count: { $sum: 1 },
              },
            },
          ])
        : []

      const counts = new Map()

      for (const row of copyCounts) {
        const current = counts.get(row._id.bookId) || {
          total: 0,
          available: 0,
          reserved: 0,
          borrowed: 0,
        }

        current.total += row.count

        if (row._id.status === 'available') {
          current.available = row.count
        }

        if (row._id.status === 'reserved') {
          current.reserved = row.count
        }

        if (row._id.status === 'borrowed') {
          current.borrowed = row.count
        }

        counts.set(row._id.bookId, current)
      }

      const enriched = items.map((book) => ({
        ...book,
        physicalCopies: counts.get(book.bookId)?.total || 0,
        availableCopies: counts.get(book.bookId)?.available || 0,
        reservedCopies: counts.get(book.bookId)?.reserved || 0,
        borrowedCopies: counts.get(book.bookId)?.borrowed || 0,
      }))

      response.json({
        data: enriched,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit),
        },
      })
    } catch (error) {
      next(error)
    }
  }
)

// --------------------------------------------------
// Authentication for remaining routes
// --------------------------------------------------

router.use(authenticate)

// --------------------------------------------------
// Reservation configuration
// --------------------------------------------------

const reservationHoldHours = Number(
  process.env.RESERVATION_HOLD_HOURS || 48
)

// --------------------------------------------------
// Reservation waitlist promotion
// --------------------------------------------------

async function promoteWaitlist(bookId) {
  let promotedCount = 0

  // Retry after a competing request wins the oldest queue entry.
  // Never strand a later student while a copy remains available.

  while (promotedCount < 2000) {
    const queued = await Reservation.findOne({
      bookId,
      status: 'queued',
      active: true,
    })
      .sort({ queuedAt: 1, createdAt: 1, _id: 1 })
      .lean()

    if (!queued) break

    const copy = await BookCopy.findOneAndUpdate(
      {
        bookId,
        status: 'available',
      },
      {
        $set: {
          status: 'reserved',
        },
      },
      {
        new: true,
        sort: {
          createdAt: 1,
          _id: 1,
        },
      }
    ).lean()

    if (!copy) break

    const ready = await Reservation.findOneAndUpdate(
      {
        _id: queued._id,
        status: 'queued',
        active: true,
      },
      {
        $set: {
          status: 'ready',
          reservedCopyId: copy.copyId,
          expiresAt: new Date(
            Date.now() +
            reservationHoldHours * 60 * 60 * 1000
          ),
        },
      },
      {
        new: true,
      }
    ).lean()

    if (!ready) {
      await BookCopy.updateOne(
        {
          _id: copy._id,
          status: 'reserved',
        },
        {
          $set: {
            status: 'available',
          },
        }
      )

      continue
    }

    promotedCount += 1

    await Notification.create({
      studentId: ready.studentId,
      kind: 'reservation_ready',
      title: 'Your reserved book is ready',
      message: `A copy of ${bookId} is ready for collection. Please collect it before ${ready.expiresAt.toLocaleString()}.`,
      metadata: {
        bookId,
        reservationId: String(ready._id),
        copyId: copy.copyId,
      },
    }).catch((error) =>
      console.warn(
        'Could not create reservation notification:',
        error.message
      )
    )
  }

  return promotedCount
}

// --------------------------------------------------
// Expired reservation handling
// --------------------------------------------------

async function expireReservations(bookId = null) {
  const filter = {
    status: 'ready',
    active: true,
    expiresAt: {
      $ne: null,
      $lte: new Date(),
    },
  }

  if (bookId) {
    filter.bookId = bookId
  }

  const expired = await Reservation.find(filter)
    .select('_id bookId reservedCopyId')
    .lean()

  const touchedBooks = new Set()

  for (const item of expired) {
    const updated = await Reservation.findOneAndUpdate(
      {
        _id: item._id,
        status: 'ready',
        active: true,
        expiresAt: { $lte: new Date() },
      },
      {
        $set: {
          status: 'expired',
          active: false,
        },
      },
      {
        new: true,
      }
    ).lean()

    if (!updated) continue

    if (item.reservedCopyId) {
      await BookCopy.updateOne(
        {
          copyId: item.reservedCopyId,
          status: 'reserved',
        },
        {
          $set: {
            status: 'available',
          },
        }
      )
    }

    touchedBooks.add(item.bookId)
  }

  for (const touchedBookId of touchedBooks) {
    await promoteWaitlist(touchedBookId)
  }

  if (bookId) {
    await promoteWaitlist(bookId)
  }
}

// --------------------------------------------------
// Open Library search
// --------------------------------------------------

async function getOpenLibrarySearch(
  query,
  page = 1,
  limit = 20
) {
  const url = new URL(
    'https://openlibrary.org/search.json'
  )

  url.searchParams.set('q', query)
  url.searchParams.set('page', String(page))
  url.searchParams.set('limit', String(limit))

  url.searchParams.set(
    'fields',
    [
      'key',
      'title',
      'author_name',
      'first_publish_year',
      'isbn',
      'publisher',
      'subject',
      'language',
      'cover_i',
      'edition_key',
    ].join(',')
  )

  const controller = new AbortController()

  const timeout = setTimeout(
    () => controller.abort(),
    12000
  )

  try {
    const upstream = await fetch(url, {
      signal: controller.signal,

      headers: {
        Accept: 'application/json',

        'User-Agent':
          process.env.OPEN_LIBRARY_USER_AGENT ||
          'LibraCore/1.0 (catalogue discovery)',

        ...(process.env.OPEN_LIBRARY_CONTACT_EMAIL
          ? {
              From: process.env.OPEN_LIBRARY_CONTACT_EMAIL,
            }
          : {}),
      },
    })

    if (!upstream.ok) {
      throw apiError(
        502,
        'Open Library catalogue search is temporarily unavailable'
      )
    }

    return await upstream.json()
  } catch (error) {
    if (error.status) throw error

    throw apiError(
      502,
      'Could not connect to Open Library. Please try again.'
    )
  } finally {
    clearTimeout(timeout)
  }
}

// --------------------------------------------------
// Open Library search endpoint
// --------------------------------------------------

router.get(
  '/books/open-library/search',
  authorize('admin'),
  openLibrarySearchLimiter,
  async (request, response, next) => {
    try {
      const input = z.object({
        q: z.string().trim().min(2).max(100),
        page: z.coerce.number().int().min(1).max(10).default(1),
        limit: z.coerce.number().int().min(1).max(20).default(10),
      }).safeParse(request.query)

      if (!input.success) {
        throw apiError(
          422,
          'Search query must contain 2–100 characters; page/limit are invalid'
        )
      }

      const result = await getOpenLibrarySearch(
        input.data.q,
        input.data.page,
        input.data.limit
      )

      const data = (result.docs || [])
        .map((doc) => {
          const rawKey = String(doc.key || '')

          const workId =
            rawKey.match(
              /(?:^|\/)(OL[0-9]+W)(?:$|\/)/
            )?.[1] ||
            rawKey.match(
              /^(OL[0-9]+W)$/
            )?.[1]

          if (!workId || !doc.title) return null

          const key = `/works/${workId}`

          return {
            key,
            title: doc.title || '',
            authors: doc.author_name || [],
            publishedYear:
              Number.isInteger(doc.first_publish_year)
                ? doc.first_publish_year
                : null,
            isbns: Array.isArray(doc.isbn)
              ? doc.isbn.slice(0, 5)
              : [],
            publisher: doc.publisher?.[0] || '',
            subjects: Array.isArray(doc.subject)
              ? doc.subject.slice(0, 8)
              : [],
            language: doc.language?.[0] || '',
            coverId: Number.isInteger(doc.cover_i)
              ? doc.cover_i
              : null,
            editionKey: doc.edition_key?.[0] || '',
            openLibraryUrl:
              `https://openlibrary.org${key}`,
          }
        })
        .filter(Boolean)

      response.json({
        data,
        pagination: {
          page: input.data.page,
          limit: input.data.limit,
          total: result.numFound || 0,
        },
      })
    } catch (error) {
      next(error)
    }
  }
)

// --------------------------------------------------
// Open Library import
// --------------------------------------------------

router.post(
  '/books/open-library/import',
  authorize('admin'),
  catalogImportLimiter,
  async (request, response, next) => {
    try {
      const schema = z.object({
        books: z.array(
          z.object({
            key: z.string().regex(/^\/works\/OL[0-9]+W$/),
            title: z.string().trim().min(1).max(300),
            authors: z.array(
              z.string().trim().max(200)
            ).max(12).default([]),
            publishedYear: z.number()
              .int()
              .min(0)
              .max(3000)
              .nullable()
              .optional(),
            isbns: z.array(
              z.string().trim().max(30)
            ).max(5).default([]),
            publisher: z.string()
              .trim()
              .max(200)
              .optional()
              .default(''),
            subjects: z.array(
              z.string().trim().max(100)
            ).max(8).default([]),
            language: z.string()
              .trim()
              .max(100)
              .optional()
              .default(''),
            coverId: z.number()
              .int()
              .positive()
              .nullable()
              .optional(),
            editionKey: z.string()
              .max(40)
              .optional()
              .default(''),
            openLibraryUrl: z.string()
              .url()
              .max(500),
          }).strict()
        ).min(1).max(20),
      }).strict().safeParse(request.body)

      if (!schema.success) {
        throw apiError(
          422,
          'Choose between 1 and 20 valid Open Library search results'
        )
      }

      let imported = 0
      let skipped = 0

      const importedBooks = []

      for (const record of schema.data.books) {
        const openLibraryId = record.key.split('/').pop()

        const bookId = `OL-${openLibraryId}`

        const isbn = record.isbns.find((value) => {
          const normalized = normalizeIsbn(value)

          return (
            normalized.length === 10 ||
            normalized.length === 13
          )
        }) || ''

        const coverUrl = record.coverId
          ? `https://covers.openlibrary.org/b/id/${record.coverId}-L.jpg?default=false`
          : isbn
            ? `https://covers.openlibrary.org/b/isbn/${normalizeIsbn(isbn)}-L.jpg?default=false`
            : ''

        const book = {
          bookId,
          title: record.title,
          author: record.authors.join(', ').slice(0, 200),
          publisher: record.publisher,
          isbn: normalizeIsbn(isbn),
          category: record.subjects[0] || 'General',
          language: normalizeTextIndexLanguage(record.language),
          displayLanguage: displayLanguageLabel(record.language),
          publishedYear: record.publishedYear ?? null,
          description:
            'Bibliographic metadata imported from Open Library. Visit the source record for additional details.',
          catalogRecordType: 'OPEN_LIBRARY',
          catalogSourceKey: record.key,
          coverUrl,
          externalSource: 'Open Library',
          externalKey: record.key,
          externalUrl: record.openLibraryUrl,
          stock: 0,
          activeLoans: 0,
          isActive: true,
        }

        const result = await Book.updateOne(
          {
            $or: [
              { bookId },
              { externalKey: record.key },
            ],
          },
          {
            $setOnInsert: book,
          },
          {
            upsert: true,
          }
        )

        if (result.upsertedCount) {
          imported += 1
        } else {
          skipped += 1
        }

        importedBooks.push({
          bookId,
          title: record.title,
          imported: Boolean(result.upsertedCount),
          coverUrl,
        })
      }

      await AuditLog.create({
        actorId: request.user._id,
        action: 'library.open_library.imported',
        entityType: 'catalog',
        metadata: {
          imported,
          skipped,
          source: 'Open Library',
        },
        ipAddress: request.ip,
      })

      response.status(201).json({
        data: {
          imported,
          skipped,
          books: importedBooks,
        },
      })
    } catch (error) {
      next(error)
    }
  }
)

// --------------------------------------------------
// Physical book copies
// --------------------------------------------------

router.get(
  '/books/:bookId/copies',
  authorize('admin', 'librarian'),
  async (request, response, next) => {
    try {
      const book = await Book.findOne({
        bookId: request.params.bookId,
        isActive: true,
      })
        .select('bookId title')
        .lean()

      if (!book) {
        throw apiError(404, 'Book not found')
      }

      const copies = await BookCopy.find({
        bookId: book.bookId,
        status: { $ne: 'lost' },
      })
        .select('copyId barcode status shelfLocation createdAt')
        .sort({ createdAt: 1 })
        .limit(500)
        .lean()

      response.json({
        data: {
          book,
          copies,
        },
      })
    } catch (error) {
      next(error)
    }
  }
)

// --------------------------------------------------
// Student reservations
// --------------------------------------------------

router.get(
  '/reservations/mine',
  authorize('student'),
  async (request, response, next) => {
    try {
      await expireReservations()

      const reservations = await Reservation.find({
        studentId: request.user.studentId,
        active: true,
        status: {
          $in: ['queued', 'ready'],
        },
      })
        .sort({ queuedAt: 1 })
        .lean()

      const ids = [
        ...new Set(
          reservations.map((item) => item.bookId)
        ),
      ]

      const books = await Book.find({
        bookId: { $in: ids },
      })
        .select('bookId title author coverUrl category')
        .lean()

      const booksById = new Map(
        books.map((item) => [
          item.bookId,
          item,
        ])
      )

      const data = await Promise.all(
        reservations.map(async (item) => ({
          ...item,
          book: booksById.get(item.bookId) || null,

          queuePosition:
            item.status === 'queued'
              ? await Reservation.countDocuments({
                  bookId: item.bookId,
                  status: 'queued',
                  active: true,
                  queuedAt: { $lte: item.queuedAt },
                })
              : null,
        }))
      )

      response.json({ data })
    } catch (error) {
      next(error)
    }
  }
)

// --------------------------------------------------
// Staff reservation management
// --------------------------------------------------

router.get(
  '/reservations',
  authorize('admin', 'librarian'),
  async (request, response, next) => {
    try {
      await expireReservations()

      const reservations = await Reservation.find({
        active: true,
        status: {
          $in: ['queued', 'ready'],
        },
      })
        .sort({ bookId: 1, queuedAt: 1 })
        .limit(300)
        .lean()

      const bookIds = [
        ...new Set(
          reservations.map((item) => item.bookId)
        ),
      ]

      const studentIds = [
        ...new Set(
          reservations.map((item) => item.studentId)
        ),
      ]

      const [books, students] = await Promise.all([
        Book.find({
          bookId: { $in: bookIds },
        })
          .select('bookId title')
          .lean(),

        Student.find({
          studentId: { $in: studentIds },
        })
          .select('studentId name email')
          .lean(),
      ])

      const bookMap = new Map(
        books.map((item) => [
          item.bookId,
          item,
        ])
      )

      const studentMap = new Map(
        students.map((item) => [
          item.studentId,
          item,
        ])
      )

      response.json({
        data: reservations.map((item) => ({
          ...item,
          book: bookMap.get(item.bookId) || null,
          student: studentMap.get(item.studentId) || null,
        })),
      })
    } catch (error) {
      next(error)
    }
  }
)

// --------------------------------------------------
// Create reservation
// --------------------------------------------------

router.post(
  '/books/:bookId/reservations',
  authorize('student'),
  async (request, response, next) => {
    try {
      const bookId = request.params.bookId
      const studentId = request.user.studentId

      await expireReservations(bookId)

      if (
        !await Student.exists({
          studentId,
          isActive: true,
        })
      ) {
        throw apiError(
          404,
          'Active student record not found'
        )
      }

      const book = await Book.findOne({
        bookId,
        isActive: true,
      })
        .select('bookId title')
        .lean()

      if (!book) {
        throw apiError(404, 'Book not found')
      }

      const result = await withOptionalTransaction(async (session) => {
        const copyOptions = {
          new: true,
          sort: {
            createdAt: 1,
            _id: 1,
          },
        }

        if (session) {
          copyOptions.session = session
        }

        const availableCopy = await BookCopy.findOneAndUpdate(
          {
            bookId,
            status: 'available',
          },
          {
            $set: {
              status: 'reserved',
            },
          },
          copyOptions
        ).lean()

        try {
          const reservationData = {
            bookId,
            studentId,
            status: availableCopy ? 'ready' : 'queued',
            active: true,
            reservedCopyId: availableCopy?.copyId || '',
            expiresAt: availableCopy
              ? new Date(
                  Date.now() +
                  reservationHoldHours * 60 * 60 * 1000
                )
              : null,
          }

          const createOptions = session ? { session } : {}
          const [reservation] = await Reservation.create(
            [reservationData],
            createOptions
          )

          return {
            reservation,
            availableCopy,
          }
        } catch (error) {
          // A transaction rollback restores the claimed copy.
          // Standalone MongoDB needs the original compensation.
          if (!session && availableCopy) {
            await BookCopy.updateOne(
              {
                _id: availableCopy._id,
                status: 'reserved',
              },
              {
                $set: {
                  status: 'available',
                },
              }
            )
          }

          throw error
        }
      })

      response.status(201).json({
        data: {
          reservation: result.reservation,
          message: result.availableCopy
            ? 'A copy is ready for collection.'
            : 'You have joined the waitlist.',
        },
      })
    } catch (error) {
      if (error.code === 11000) {
        return next(
          apiError(
            409,
            'You already have an active reservation for this book'
          )
        )
      }

      next(error)
    }
  }
)

// --------------------------------------------------
// Cancel reservation
// --------------------------------------------------

router.delete(
  '/reservations/:reservationId',
  async (request, response, next) => {
    try {
      if (
        !['student', 'admin', 'librarian'].includes(
          request.user.role
        )
      ) {
        throw apiError(403, 'Not permitted')
      }

      const filter = {
        _id: request.params.reservationId,
        active: true,
      }

      if (request.user.role === 'student') {
        filter.studentId = request.user.studentId
      }

      const reservation = await withOptionalTransaction(async (session) => {
        const reservationOptions = { new: true }

        if (session) {
          reservationOptions.session = session
        }

        const updatedReservation = await Reservation.findOneAndUpdate(
          filter,
          {
            $set: {
              status: 'cancelled',
              active: false,
            },
          },
          reservationOptions
        ).lean()

        if (!updatedReservation) {
          throw apiError(
            404,
            'Active reservation not found'
          )
        }

        if (updatedReservation.reservedCopyId) {
          const copyOptions = {}

          if (session) {
            copyOptions.session = session
          }

          await BookCopy.updateOne(
            {
              copyId: updatedReservation.reservedCopyId,
              status: 'reserved',
            },
            {
              $set: {
                status: 'available',
              },
            },
            copyOptions
          )
        }

        return updatedReservation
      })

      // Promote the waitlist only after the cancellation commits.
      await promoteWaitlist(reservation.bookId)

      response.json({ data: reservation })
    } catch (error) {
      next(error)
    }
  }
)

// --------------------------------------------------
// Create a book
// --------------------------------------------------

// --------------------------------------------------

router.post(
  '/books',
  authorize('admin', 'librarian'),
  async (request, response, next) => {
    let createdBook

    try {
      const input = withValidation(
        bookSchema,
        request.body
      )

      const {
        copies,
        ...bookFields
      } = input

      const displayLanguage =
        displayLanguageLabel(bookFields.language)

      const language =
        normalizeTextIndexLanguage(bookFields.language)

      createdBook = await Book.create({
        ...bookFields,
        language,
        displayLanguage,
        stock: copies,
      })

      if (copies) {
        await BookCopy.insertMany(
          Array.from({ length: copies }, () => {
            const id = randomUUID()

            return {
              copyId: `${input.bookId}-${id}`,
              barcode: `${input.bookId}-${id}`,
              bookId: input.bookId,
              shelfLocation: input.shelfLocation || '',
            }
          })
        )
      }

      response.status(201).json({
        data: createdBook,
      })
    } catch (error) {
      if (createdBook) {
        await Promise.all([
          BookCopy.deleteMany({
            bookId: createdBook.bookId,
          }),

          Book.deleteOne({
            _id: createdBook._id,
          }),
        ])
      }

      next(error)
    }
  }
)

// --------------------------------------------------
// Add physical copies
// --------------------------------------------------

router.post(
  '/books/:bookId/copies',
  authorize('admin', 'librarian'),
  async (request, response, next) => {
    try {
      const input = z.object({
        count: z.number().int().min(1).max(2000),
      }).strict().safeParse(request.body)

      if (!input.success) {
        throw apiError(
          422,
          'count must be between 1 and 2000'
        )
      }

      const book = await Book.findOne({
        bookId: request.params.bookId,
        isActive: true,
      })

      if (!book) {
        throw apiError(404, 'Book not found')
      }

      const copies = Array.from(
        { length: input.data.count },
        () => {
          const id = randomUUID()

          return {
            copyId: `${book.bookId}-${id}`,
            barcode: `${book.bookId}-${id}`,
            bookId: book.bookId,
          }
        }
      )

      await BookCopy.insertMany(copies)

      try {
        book.stock += copies.length
        await book.save()
      } catch (error) {
        await BookCopy.deleteMany({
          copyId: {
            $in: copies.map(({ copyId }) => copyId),
          },
        })

        throw error
      }

      for (
        let index = 0;
        index < copies.length;
        index += 1
      ) {
        await promoteWaitlist(book.bookId).catch(
          (error) =>
            console.warn(
              'Could not promote reservation waitlist:',
              error.message
            )
        )
      }

      response.status(201).json({
        data: {
          book_id: book.bookId,
          copies_added: copies.length,
          stock: book.stock,
        },
      })
    } catch (error) {
      next(error)
    }
  }
)

// --------------------------------------------------
// List students
// --------------------------------------------------

router.get(
  '/students',
  authorize('admin', 'librarian'),
  async (request, response, next) => {
    try {
      const { page, limit, skip } = pageOptions(
        request.query
      )

      const search =
        typeof request.query.search === 'string'
          ? request.query.search.trim()
          : ''

      const filter = { isActive: true }

      if (search) {
        const expression = new RegExp(
          escapedRegex(search),
          'i'
        )

        filter.$or = [
          { studentId: expression },
          { name: expression },
          { email: expression },
        ]
      }

      const [items, total] = await Promise.all([
        Student.find(filter)
          .select('-qrTokenHash -qrTokenEncrypted')
          .sort({ name: 1 })
          .skip(skip)
          .limit(limit)
          .lean(),

        Student.countDocuments(filter),
      ])

      response.json({
        data: items,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit),
        },
      })
    } catch (error) {
      next(error)
    }
  }
)

// --------------------------------------------------
// Student CSV import
// Administrator only
// Five imports per hour per IP.
// --------------------------------------------------

router.post(
  '/students/import',
  authorize('admin'),
  catalogImportLimiter,
  uploadCatalogCsv,
  async (request, response, next) => {
    if (!request.file) {
      return next(apiError(422, 'A CSV file is required'))
    }

    if (!/\.csv$/i.test(request.file.originalname)) {
      await unlink(request.file.path).catch(() => {})

      return next(
        apiError(422, 'Only CSV files are accepted')
      )
    }

    let processedRows = 0
    let importedRows = 0
    let updatedRows = 0
    let failedRows = 0

    const rowErrors = []
    const seenStudentIds = new Set()
    const seenEmails = new Set()

    let batch = []

    function recordError(row, message) {
      failedRows += 1

      if (rowErrors.length < 20) {
        rowErrors.push({
          row,
          message,
        })
      }
    }

    async function flushStudentBatch() {
      if (!batch.length) return

      const records = batch
      batch = []

      const studentIds = records.map(
        ({ student }) => student.studentId
      )

      const emails = records.map(
        ({ student }) => student.email
      )

      const [
        existingStudents,
        existingUsers,
      ] = await Promise.all([
        Student.find({
          $or: [
            {
              studentId: {
                $in: studentIds,
              },
            },
            {
              email: {
                $in: emails,
              },
            },
          ],
        })
          .select('studentId email')
          .lean(),

        User.find({
          $or: [
            {
              studentId: {
                $in: studentIds,
              },
            },
            {
              email: {
                $in: emails,
              },
            },
          ],
        })
          .select('studentId email')
          .lean(),
      ])

      const studentsById = new Map(
        existingStudents.map((student) => [
          student.studentId,
          student,
        ])
      )

      const usersById = new Map(
        existingUsers
          .filter((user) => user.studentId)
          .map((user) => [
            user.studentId,
            user,
          ])
      )

      const eligible = []

      for (const item of records) {
        const {
          student,
          row,
        } = item

        const existingStudent =
          studentsById.get(student.studentId)

        const existingUser =
          usersById.get(student.studentId)

        const emailUsedByOtherStudent =
          existingStudents.some(
            (record) =>
              record.email === student.email &&
              record.studentId !== student.studentId
          )

        const emailUsedByOtherUser =
          existingUsers.some(
            (user) =>
              user.email === student.email &&
              user.studentId !== student.studentId
          )

        if (emailUsedByOtherStudent) {
          recordError(
            row,
            'Email is already assigned to another student roster record'
          )
        } else if (emailUsedByOtherUser) {
          recordError(
            row,
            'Email is already associated with another user account'
          )
        } else if (
          existingUser &&
          existingUser.email !== student.email
        ) {
          recordError(
            row,
            'Student already has an account with a different email'
          )
        } else if (
          existingStudent &&
          existingStudent.email !== student.email &&
          existingUsers.some(
            (user) => user.email === existingStudent.email
          )
        ) {
          recordError(
            row,
            'Cannot change the roster email after a student account has been created'
          )
        } else {
          eligible.push(item)
        }
      }

      if (!eligible.length) return

      try {
        const result = await Student.bulkWrite(
          eligible.map(({ student }) => ({
            updateOne: {
              filter: {
                studentId: student.studentId,
              },

              update: {
                $set: student,
                $setOnInsert: {
                  isActive: true,
                },
              },

              upsert: true,
            },
          })),
          { ordered: false }
        )

        importedRows += result.upsertedCount
        updatedRows += result.modifiedCount
      } catch (error) {
        if (error.code === 11000) {
          for (const item of eligible) {
            recordError(
              item.row,
              'Student ID or email conflicts with an existing roster record'
            )
          }
        } else {
          throw error
        }
      }
    }

    try {
      for await (
        const record of streamCsvRecords(
          request.file.path,
          {
            requiredHeaderGroups: [
              ['studentid', 'student_id'],
              ['name'],
              ['email'],
            ],

            headerError:
              'Student roster CSV must include Student ID, name and email columns',
          }
        )
      ) {
        processedRows += 1

        const parsed = studentSchema.safeParse({
          studentId:
            record.studentid ||
            record.student_id,

          name: record.name,
          email: record.email,

          mobile:
            record.mobile ||
            record.phone ||
            '',

          department: record.department || '',
          course: record.course || '',
          year: record.year || '',
        })

        if (!parsed.success) {
          recordError(
            processedRows + 1,
            parsed.error.issues[0]?.message ||
              'Invalid student record'
          )

          continue
        }

        const student = parsed.data

        if (seenStudentIds.has(student.studentId)) {
          recordError(
            processedRows + 1,
            'Duplicate Student ID in this CSV'
          )

          continue
        }

        if (seenEmails.has(student.email)) {
          recordError(
            processedRows + 1,
            'Duplicate email in this CSV'
          )

          continue
        }

        seenStudentIds.add(student.studentId)
        seenEmails.add(student.email)

        batch.push({
          row: processedRows + 1,
          student,
        })

        if (batch.length >= 500) {
          await flushStudentBatch()
        }
      }

      await flushStudentBatch()

      await AuditLog.create({
        actorId: request.user._id,
        action: 'library.students.imported',
        entityType: 'student_roster',

        metadata: {
          filename: request.file.originalname,
          processedRows,
          importedRows,
          updatedRows,
          failedRows,
        },

        ipAddress: request.ip,
      })

      response.json({
        data: {
          processedRows,
          importedRows,
          updatedRows,
          failedRows,
          rowErrors,
        },
      })
    } catch (error) {
      next(error)
    } finally {
      await unlink(request.file.path).catch((error) => {
        if (error.code !== 'ENOENT') {
          console.error(
            'Failed to remove student roster upload:',
            error
          )
        }
      })
    }
  }
)

// --------------------------------------------------
// Create student roster record
// --------------------------------------------------

router.post(
  '/students',
  authorize('admin'),
  async (request, response, next) => {
    try {
      const input = withValidation(
        studentSchema,
        request.body
      )

      if (
        await Student.exists({
          email: input.email,
        })
      ) {
        throw apiError(
          409,
          'This email address is already assigned to a student roster record.'
        )
      }

      if (
        await User.exists({
          email: input.email,
        })
      ) {
        throw apiError(
          409,
          'This email address is already associated with a user account.'
        )
      }

      const student = await Student.create(input)

      response.status(201).json({
        data: {
          ...student.toObject(),
          qrTokenHash: undefined,
          qrTokenEncrypted: undefined,
        },
      })
    } catch (error) {
      if (error.code === 11000) {
        return next(
          apiError(
            409,
            'This Student ID or email already exists.'
          )
        )
      }

      next(error)
    }
  }
)

// --------------------------------------------------
// Issue transaction
// Administrator and librarian only
// --------------------------------------------------

router.post(
  '/transactions/issue',
  authorize('admin', 'librarian'),
  async (request, response, next) => {
    let copy
    let transaction
    let reservation
    let copyPreviousStatus = 'available'
    let bookLoanCountIncremented = false
    let transactionSupported = false

    try {
      const input = withValidation(
        z.object({
          studentId: z.string().trim().min(1).max(100),
          bookId: z.string().trim().min(1).max(100).optional(),
          copyBarcode: z.string().trim().min(1).max(200).optional(),
        }).strict().refine(
          (value) => value.bookId || value.copyBarcode,
          {
            message:
              'A book ID or physical-copy barcode is required',
          }
        ),
        request.body
      )

      const [
        student,
        copyDetails,
        settings,
      ] = await Promise.all([
        Student.findOne({
          studentId: input.studentId,
          isActive: true,
        }).lean(),

        input.copyBarcode
          ? BookCopy.findOne({
              barcode: input.copyBarcode,
            }).lean()
          : Promise.resolve(null),

        LibrarySettings.findById('default').lean(),
      ])

      if (!student) {
        throw apiError(404, 'Active student not found')
      }

      if (input.copyBarcode && !copyDetails) {
        throw apiError(404, 'Book copy not found')
      }

      const bookId = copyDetails?.bookId || input.bookId

      const book = await Book.findOne({
        bookId,
        isActive: true,
      }).lean()

      if (!book) {
        throw apiError(404, 'Active book not found')
      }

      const policy =
        settings || new LibrarySettings()

      const [
        activeLoans,
        outstandingFines,
        overdueLoans,
      ] = await Promise.all([
        BorrowTransaction.countDocuments({
          studentId: input.studentId,
          status: 'active',
        }),

        Fine.countDocuments({
          studentId: input.studentId,
          outstandingMinor: { $gt: 0 },
        }),

        BorrowTransaction.exists({
          studentId: input.studentId,
          status: 'active',
          dueDate: { $lt: new Date() },
        }),
      ])

      if (activeLoans >= policy.borrowingLimit) {
        throw apiError(
          409,
          'Student has reached the borrowing limit'
        )
      }

      if (outstandingFines) {
        throw apiError(
          409,
          'Student has outstanding fines'
        )
      }

      if (
        policy.overdueBorrowingBlocked &&
        overdueLoans
      ) {
        throw apiError(
          409,
          'Student has overdue books'
        )
      }

      await expireReservations(bookId)

      const issuedTransaction = await withOptionalTransaction(
        async (session) => {
          // Reset captured state in case MongoDB retries the callback.
          copy = null
          transaction = null
          reservation = null
          copyPreviousStatus = 'available'
          bookLoanCountIncremented = false
          transactionSupported = Boolean(session)

          const reservationQuery = Reservation.findOne({
            bookId,
            studentId: input.studentId,
            status: 'ready',
            active: true,
            expiresAt: { $gt: new Date() },
          }).sort({ queuedAt: 1 })

          if (session) {
            reservationQuery.session(session)
          }

          const activeReservation = await reservationQuery.lean()

          if (
            activeReservation?.reservedCopyId &&
            input.copyBarcode &&
            input.copyBarcode !== activeReservation.reservedCopyId
          ) {
            throw apiError(
              409,
              'This student has a reserved copy. Scan the reserved copy QR or issue the reserved copy ID.'
            )
          }

          const copyFilter = activeReservation?.reservedCopyId
            ? {
                copyId: activeReservation.reservedCopyId,
                bookId,
                status: 'reserved',
              }
            : input.copyBarcode
              ? {
                  barcode: input.copyBarcode,
                  bookId,
                  status: 'available',
                }
              : {
                  bookId,
                  status: 'available',
                }

          copyPreviousStatus = activeReservation?.reservedCopyId
            ? 'reserved'
            : 'available'

          const copyOptions = {
            new: true,
            sort: {
              createdAt: 1,
            },
          }

          if (session) {
            copyOptions.session = session
          }

          copy = await BookCopy.findOneAndUpdate(
            copyFilter,
            {
              $set: {
                status: 'borrowed',
              },
            },
            copyOptions
          ).lean()

          if (!copy) {
            throw apiError(
              409,
              activeReservation
                ? 'Reserved copy is no longer available. Refresh and retry.'
                : 'No available copies'
            )
          }

          reservation = activeReservation

          const issueDate = new Date()
          const dueDate = new Date(
            issueDate.getTime() +
            policy.loanPeriodDays * 86400000
          )

          const bookUpdateOptions = session ? { session } : {}

          const updatedBook = await Book.updateOne(
            {
              bookId,
              activeLoans: { $lt: book.stock },
            },
            {
              $inc: {
                activeLoans: 1,
              },
            },
            bookUpdateOptions
          )

          if (!updatedBook.modifiedCount) {
            throw apiError(409, 'No available copies')
          }

          bookLoanCountIncremented = true

          const createOptions = session ? { session } : {}

          const [createdTransaction] = await BorrowTransaction.create(
            [{
              bookCopyId: copy.copyId,
              bookId,
              studentId: input.studentId,
              issuedBy: request.user._id,
              issueDate,
              dueDate,
            }],
            createOptions
          )

          transaction = createdTransaction

          if (activeReservation) {
            const reservationOptions = { new: true }

            if (session) {
              reservationOptions.session = session
            }

            const fulfilledReservation =
              await Reservation.findOneAndUpdate(
                {
                  _id: activeReservation._id,
                  status: 'ready',
                  active: true,
                },
                {
                  $set: {
                    status: 'fulfilled',
                    active: false,
                    fulfilledAt: new Date(),
                  },
                },
                reservationOptions
              ).lean()

            if (!fulfilledReservation) {
              throw apiError(
                409,
                'Reservation changed while issuing this copy. Please retry.'
              )
            }

            reservation = fulfilledReservation
          }

          await AuditLog.create(
            [{
              actorId: request.user._id,
              action: 'library.transaction.issued',
              entityType: 'borrow_transaction',
              entityId: String(transaction._id),
              metadata: {
                studentId: input.studentId,
                bookId,
                bookCopyId: copy.copyId,
              },
              ipAddress: request.ip,
            }],
            createOptions
          )

          return transaction
        }
      )

      response.status(201).json({
        data: issuedTransaction,
      })
    } catch (error) {
      // Transactional writes are rolled back by MongoDB.
      // Keep compensating cleanup only for standalone MongoDB.
      if (!transactionSupported) {
        if (transaction) {
          await BorrowTransaction.deleteOne({
            _id: transaction._id,
          })
        }

        if (
          reservation?._id &&
          reservation.status === 'fulfilled'
        ) {
          await Reservation.updateOne(
            {
              _id: reservation._id,
              status: 'fulfilled',
            },
            {
              $set: {
                status: 'ready',
                active: true,
                fulfilledAt: null,
              },
            }
          )
        }

        if (copy) {
          await BookCopy.updateOne(
            {
              _id: copy._id,
              status: 'borrowed',
            },
            {
              $set: {
                status: copyPreviousStatus,
              },
            }
          )

          if (bookLoanCountIncremented) {
            await Book.updateOne(
              {
                bookId: copy.bookId,
                activeLoans: { $gt: 0 },
              },
              {
                $inc: {
                  activeLoans: -1,
                },
              }
            )
          }
        }
      }

      next(error)
    }
  }
)

// --------------------------------------------------
// --------------------------------------------------
// Return transaction
// --------------------------------------------------

// Administrator and librarian only
// --------------------------------------------------

router.post(
  '/transactions/:transactionId/return',
  authorize('admin', 'librarian'),
  async (request, response, next) => {
    let returned = null
    let copy = null
    let fine = null
    let bookLoanCountDecremented = false
    let transactionSupported = false

    try {
      const result = await withOptionalTransaction(async (session) => {
        // Reset captured values if MongoDB retries the transaction.
        returned = null
        copy = null
        fine = null
        bookLoanCountDecremented = false
        transactionSupported = Boolean(session)

        const queryOptions = session ? { session } : {}

        const active = await BorrowTransaction.findOne({
          _id: request.params.transactionId,
          status: 'active',
        }, null, queryOptions).lean()

        if (!active) {
          throw apiError(
            404,
            'Active borrowing transaction not found'
          )
        }

        const settings =
          await LibrarySettings.findById(
            'default',
            null,
            queryOptions
          ).lean()

        const policy =
          settings || new LibrarySettings()

        const now = new Date()

        const overdueDays = Math.max(
          0,
          Math.ceil(
            (now.getTime() - active.dueDate.getTime()) /
            86400000
          )
        )

        const fineAmountMinor = Math.min(
          overdueDays * policy.finePerDayMinor,
          policy.maximumFineMinor
        )

        const updateOptions = { new: true }
        if (session) updateOptions.session = session

        returned = await BorrowTransaction.findOneAndUpdate(
          {
            _id: active._id,
            status: 'active',
          },
          {
            $set: {
              status: 'returned',
              returnedAt: now,
              returnedBy: request.user._id,
              fineAmountMinor,
            },
          },
          updateOptions
        ).lean()

        if (!returned) {
          throw apiError(
            409,
            'Transaction was already returned'
          )
        }

        copy = await BookCopy.findOneAndUpdate(
          {
            copyId: active.bookCopyId,
            status: 'borrowed',
          },
          {
            $set: {
              status: 'available',
            },
          },
          updateOptions
        ).lean()

        if (!copy) {
          throw apiError(
            409,
            'The issued book copy is not in borrowed status'
          )
        }

        const bookUpdateOptions = {}
        if (session) bookUpdateOptions.session = session

        const bookUpdate = await Book.updateOne(
          {
            bookId: active.bookId,
            activeLoans: { $gt: 0 },
          },
          {
            $inc: {
              activeLoans: -1,
            },
          },
          bookUpdateOptions
        )

        if (!bookUpdate.modifiedCount) {
          throw apiError(
            409,
            'Book loan inventory is inconsistent'
          )
        }

        bookLoanCountDecremented = true

        if (fineAmountMinor > 0) {
          const fineOptions = session ? { session } : {}

          const [createdFine] = await Fine.create(
            [{
              studentId: active.studentId,
              transactionId: active._id,
              kind: 'overdue',
              amountMinor: fineAmountMinor,
              outstandingMinor: fineAmountMinor,
              reason:
                `${overdueDays} overdue day${overdueDays === 1 ? '' : 's'}`,
            }],
            fineOptions
          )

          fine = createdFine
        }

        const auditOptions = session ? { session } : {}

        await AuditLog.create(
          [{
            actorId: request.user._id,
            action: 'library.transaction.returned',
            entityType: 'borrow_transaction',
            entityId: String(returned._id),
            metadata: {
              studentId: active.studentId,
              bookId: active.bookId,
              fineAmountMinor,
            },
            ipAddress: request.ip,
          }],
          auditOptions
        )

        return {
          returned,
          fineAmountMinor,
          overdueDays,
          bookId: active.bookId,
        }
      })

      // Promote the waitlist only after the return has committed.
      await promoteWaitlist(result.bookId).catch(
        (error) =>
          console.warn(
            'Could not promote reservation waitlist:',
            error.message
          )
      )

      response.json({
        data: result.returned,
        fine_amount_minor: result.fineAmountMinor,
        overdue_days: result.overdueDays,
      })
    } catch (error) {
      // Standalone MongoDB fallback needs manual compensation.
      // Replica-set transactions roll back these changes automatically.
      if (!transactionSupported) {
        if (fine) {
          await Fine.deleteOne({
            _id: fine._id,
          })
        }

        if (returned) {
          await BorrowTransaction.updateOne(
            {
              _id: returned._id,
              status: 'returned',
            },
            {
              $set: {
                status: 'active',
                returnedAt: null,
                returnedBy: null,
                fineAmountMinor: 0,
              },
            }
          )
        }

        if (copy) {
          await BookCopy.updateOne(
            {
              _id: copy._id,
              status: 'available',
            },
            {
              $set: {
                status: 'borrowed',
              },
            }
          )

          if (bookLoanCountDecremented) {
            await Book.updateOne(
              {
                bookId: copy.bookId,
              },
              {
                $inc: {
                  activeLoans: 1,
                },
              }
            )
          }
        }
      }

      next(error)
    }
  }
)

// --------------------------------------------------
// Borrowing transactions
// --------------------------------------------------
// --------------------------------------------------

router.get(
  '/transactions',
  async (request, response, next) => {
    try {
      const { page, limit, skip } = pageOptions(
        request.query
      )

      const filter = {}

      if (request.user.role === 'student') {
        filter.studentId = request.user.studentId
      } else if (
        typeof request.query.studentId === 'string'
      ) {
        filter.studentId = request.query.studentId
      }

      if (
        request.query.status === 'active' ||
        request.query.status === 'returned'
      ) {
        filter.status = request.query.status
      }

      const [items, total] = await Promise.all([
        BorrowTransaction.find(filter)
          .sort({ issueDate: -1 })
          .skip(skip)
          .limit(limit)
          .lean(),

        BorrowTransaction.countDocuments(filter),
      ])

      const [
        books,
        students,
      ] = await Promise.all([
        Book.find({
          bookId: {
            $in: [
              ...new Set(
                items.map((item) => item.bookId)
              ),
            ],
          },
        })
          .select('bookId title author coverUrl')
          .lean(),

        Student.find({
          studentId: {
            $in: [
              ...new Set(
                items.map((item) => item.studentId)
              ),
            ],
          },
        })
          .select('studentId name')
          .lean(),
      ])

      const bookMap = new Map(
        books.map((item) => [
          item.bookId,
          item,
        ])
      )

      const studentMap = new Map(
        students.map((item) => [
          item.studentId,
          item,
        ])
      )

      const enriched = items.map((item) => ({
        ...item,
        book: bookMap.get(item.bookId) || null,
        student: studentMap.get(item.studentId) || null,
      }))

      response.json({
        data: enriched,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit),
        },
      })
    } catch (error) {
      next(error)
    }
  }
)

// --------------------------------------------------
// Fines
// --------------------------------------------------

router.get(
  '/fines',
  async (request, response, next) => {
    try {
      const { page, limit, skip } = pageOptions(
        request.query
      )

      const filter = {}

      if (request.user.role === 'student') {
        filter.studentId = request.user.studentId
      } else if (
        typeof request.query.studentId === 'string'
      ) {
        filter.studentId = request.query.studentId
      }

      const [items, total] = await Promise.all([
        Fine.find(filter)
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(limit)
          .lean(),

        Fine.countDocuments(filter),
      ])

      response.json({
        data: items,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit),
        },
      })
    } catch (error) {
      next(error)
    }
  }
)

// --------------------------------------------------
// Fine payments
// Administrator and librarian only
// --------------------------------------------------

router.post(
  '/fines/:fineId/payments',
  authorize('admin', 'librarian'),
  async (request, response, next) => {
    let fine
    let payment
    let appliedAmountMinor = 0

    try {
      const input = withValidation(
        z.object({
          amountMinor: z.number()
            .int()
            .min(1)
            .max(100000000),

          reference: z.string()
            .trim()
            .max(120)
            .optional(),
        }).strict(),

        request.body
      )

      fine = await Fine.findOneAndUpdate(
        {
          _id: request.params.fineId,
          outstandingMinor: {
            $gte: input.amountMinor,
          },
          waivedAt: null,
        },
        {
          $inc: {
            outstandingMinor: -input.amountMinor,
          },
        },
        {
          new: true,
        }
      ).lean()

      if (!fine) {
        if (
          !await Fine.exists({
            _id: request.params.fineId,
          })
        ) {
          throw apiError(404, 'Fine not found')
        }

        throw apiError(
          409,
          'Payment exceeds the outstanding fine balance'
        )
      }

      appliedAmountMinor = input.amountMinor

      payment = await FinePayment.create({
        fineId: fine._id,
        studentId: fine.studentId,
        amountMinor: input.amountMinor,
        recordedBy: request.user._id,
        reference: input.reference || '',
      })

      await AuditLog.create({
        actorId: request.user._id,
        action: 'library.fine.payment_recorded',
        entityType: 'fine',
        entityId: String(fine._id),

        metadata: {
          paymentId: String(payment._id),
          amountMinor: input.amountMinor,
        },

        ipAddress: request.ip,
      })

      response.status(201).json({
        data: payment,
        outstanding_minor: fine.outstandingMinor,
      })
    } catch (error) {
      if (payment) {
        await FinePayment.deleteOne({
          _id: payment._id,
        })
      }

      if (fine && appliedAmountMinor) {
        await Fine.updateOne(
          {
            _id: fine._id,
          },
          {
            $inc: {
              outstandingMinor: appliedAmountMinor,
            },
          }
        )
      }

      next(error)
    }
  }
)

export default router
