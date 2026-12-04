
import 'dotenv/config'
import mongoose from 'mongoose'
import cookieParser from 'cookie-parser'
import cors from 'cors'
import rateLimit from 'express-rate-limit'
import express from 'express'
import helmet from 'helmet'
import QRCode from 'qrcode'

import aiRouter from './routes/ai.js'
import authRouter from './routes/auth.js'
import libraryRouter from './routes/library.js'
import qrRouter from './routes/qr.js'

import { authenticate, authorize } from './middleware/auth.js'

import {
  AttendanceEvent,
  Book,
  Loan,
  Student,
} from './models.js'

import { getStudentQrToken } from './services/qrService.js'

// --------------------------------------------------
// Application initialization
// --------------------------------------------------

const app = express()

// Trust only explicitly configured reverse proxies.
// Leave TRUST_PROXY unset for direct local development.
// Do not use app.set('trust proxy', true).
const trustedProxy = process.env.TRUST_PROXY?.trim()

if (trustedProxy) {
  app.set('trust proxy', trustedProxy)
}

// --------------------------------------------------
// Application configuration
// --------------------------------------------------

const capacity = Number(process.env.LIBRARY_CAPACITY || 100)

const corsOrigins = (
  process.env.CORS_ORIGINS ||
  'http://localhost:5173,http://127.0.0.1:5173'
)
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean)

const libraryTimeZone =
  process.env.TIME_ZONE || 'Asia/Kolkata'

const dayFormatter = new Intl.DateTimeFormat('en', {
  timeZone: libraryTimeZone,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

// --------------------------------------------------
// Configuration validation
// --------------------------------------------------

if (!Number.isInteger(capacity) || capacity < 1) {
  throw new Error(
    'LIBRARY_CAPACITY must be a positive integer'
  )
}

if (corsOrigins.includes('*')) {
  throw new Error(
    'CORS_ORIGINS must contain explicit trusted origins. Wildcard CORS is not allowed.'
  )
}

if (corsOrigins.length === 0) {
  throw new Error(
    'CORS_ORIGINS must contain at least one trusted origin'
  )
}

// --------------------------------------------------
// General API rate limiting
// --------------------------------------------------

// Maximum 600 requests per IP per 15 minutes.
// Specialized authentication, AI and import limits
// should remain configured in their respective routers.

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 600,
  standardHeaders: 'draft-8',
  legacyHeaders: false,

  skip: (request) => request.method === 'OPTIONS',

  handler: (_request, response) => {
    response.status(429).json({
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many requests. Please try again later.',
      },
    })
  },
})

// --------------------------------------------------
// Application queues
// --------------------------------------------------

let scanQueue = Promise.resolve()
let registrationQueue = Promise.resolve()

// --------------------------------------------------
// Middleware
// --------------------------------------------------

app.disable('x-powered-by')

app.use(helmet())

app.use(
  cors({
    origin: corsOrigins,
    credentials: true,
  })
)

app.use(
  express.json({
    limit: '1mb',
  })
)

app.use(cookieParser())

// --------------------------------------------------
// Request logging
// --------------------------------------------------

app.use((request, response, next) => {
  const startedAt = process.hrtime.bigint()

  response.on('finish', () => {
    const durationMs =
      Number(process.hrtime.bigint() - startedAt) / 1e6

    if (!request.path.startsWith('/health')) {
      console.info(
        JSON.stringify({
          level: 'info',
          event: 'http_request',
          method: request.method,
          path: request.path,
          status: response.statusCode,
          durationMs: Number(durationMs.toFixed(2)),
          timestamp: new Date().toISOString(),
        })
      )
    }
  })

  next()
})

// --------------------------------------------------
// Health check endpoints
// These endpoints are not subject to the general API limit.
// --------------------------------------------------

app.get('/health/live', (_request, response) => {
  response.json({
    status: 'ok',
    service: 'libracore-api',
    uptimeSeconds: Math.floor(process.uptime()),
  })
})

app.get('/health/ready', async (_request, response) => {
  try {
    if (
      mongoose.connection.readyState !== 1 ||
      !mongoose.connection.db
    ) {
      return response.status(503).json({
        status: 'not_ready',
        database: 'disconnected',
      })
    }

    await mongoose.connection.db.admin().ping()

    return response.json({
      status: 'ready',
      database: 'connected',
    })
  } catch {
    return response.status(503).json({
      status: 'not_ready',
      database: 'unavailable',
    })
  }
})

// Apply general rate limiting after health checks
// and before application routes.
app.use(apiLimiter)

// --------------------------------------------------
// Error handling utilities
// --------------------------------------------------

class ApiError extends Error {
  constructor(status, detail) {
    super(detail)
    this.status = status
    this.detail = detail
  }
}

function getValue(request, key) {
  return request.body?.[key] ?? request.query[key] ?? ''
}

function requiredText(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(422, `${label} is required`)
  }

  return value.trim()
}

function localDay(date) {
  const parts = dayFormatter.formatToParts(date)

  const values = Object.fromEntries(
    parts.map(({ type, value }) => [type, value])
  )

  return `${values.year}-${values.month}-${values.day}`
}

// --------------------------------------------------
// Serialized operations
// --------------------------------------------------

function serializeScan(operation) {
  const result = scanQueue.then(operation)

  scanQueue = result.then(
    () => undefined,
    () => undefined
  )

  return result
}

function serializeRegistration(operation) {
  const result = registrationQueue.then(operation)

  registrationQueue = result.then(
    () => undefined,
    () => undefined
  )

  return result
}

// --------------------------------------------------
// Standardized API errors
// --------------------------------------------------

function sendError(response, error, duplicateDetail) {
  const status =
    Number.isInteger(error?.status) &&
    error.status >= 400 &&
    error.status < 600
      ? error.status
      : error?.code === 11000
        ? 409
        : 500

  const code =
    status === 401
      ? 'UNAUTHENTICATED'
      : status === 403
        ? 'FORBIDDEN'
        : status === 404
          ? 'NOT_FOUND'
          : status === 409
            ? 'CONFLICT'
            : status === 422
              ? 'VALIDATION_ERROR'
              : status === 429
                ? 'RATE_LIMITED'
                : 'INTERNAL_ERROR'

  const message =
    status === 500
      ? 'Request could not be completed.'
      : error instanceof ApiError
        ? error.detail
        : error?.code === 11000
          ? duplicateDetail ||
            'A record with that identifier already exists'
          : error.message

  if (status === 500) {
    console.error(error)
  }

  return response.status(status).json({
    error: {
      code,
      message,
    },
  })
}

// --------------------------------------------------
// Root endpoint
// --------------------------------------------------

app.get('/', (_request, response) => {
  response.json({
    system: 'LibraCore',
    features: [
      'Student QR Entry / Exit',
      'Live Library Occupancy',
      'Book Issue',
    ],
  })
})

// --------------------------------------------------
// API routers
// --------------------------------------------------

app.use('/api/v1/auth', authRouter)

app.use('/ai', authenticate, aiRouter)

app.use('/api/v1/ai', authenticate, aiRouter)

app.use('/api/v1/library', libraryRouter)

app.use('/api/v1/qr', qrRouter)

// --------------------------------------------------
// Add student
// Administrator only
// --------------------------------------------------

app.post(
  '/students/add',
  authenticate,
  authorize('admin'),
  async (request, response) => {
    try {
      const studentId = requiredText(
        getValue(request, 'id'),
        'ID'
      )

      const name = requiredText(
        getValue(request, 'name'),
        'Name'
      )

      const mobile = requiredText(
        getValue(request, 'mobile'),
        'Mobile'
      )

      await serializeRegistration(async () => {
        if (await Student.exists({ mobile })) {
          throw new ApiError(
            409,
            'Student ID or mobile already exists'
          )
        }

        await Student.create({
          studentId,
          name,
          mobile,
        })
      })

      response.status(201).json({
        status: 'student added',
        student_id: studentId,
        qr_url: `/attendance/qr/${encodeURIComponent(studentId)}`,
      })
    } catch (error) {
      sendError(
        response,
        error,
        'Student ID or mobile already exists'
      )
    }
  }
)

// --------------------------------------------------
// Student attendance scan
// Administrator and librarian only
// --------------------------------------------------

app.post(
  ['/attendance/scan', '/attendance/mark'],
  authenticate,
  authorize('admin', 'librarian'),
  async (request, response) => {
    try {
      const studentId = requiredText(
        getValue(request, 'student_id'),
        'student_id'
      )

      const result = await serializeScan(async () => {
        const student = await Student.findOne({
          studentId,
          isActive: true,
        })

        if (!student) {
          throw new ApiError(404, 'Student not found')
        }

        const previousEvent = await AttendanceEvent.findOne({
          studentId,
          direction: { $in: ['IN', 'OUT'] },
        })
          .sort({ createdAt: -1, _id: -1 })
          .lean()

        const direction =
          previousEvent?.direction === 'IN' ? 'OUT' : 'IN'

        const latestEvents = await AttendanceEvent.aggregate([
          {
            $match: {
              direction: { $in: ['IN', 'OUT'] },
            },
          },
          {
            $sort: {
              createdAt: -1,
              _id: -1,
            },
          },
          {
            $group: {
              _id: '$studentId',
              direction: { $first: '$direction' },
            },
          },
          {
            $match: {
              direction: 'IN',
            },
          },
          {
            $count: 'occupancy',
          },
        ])

        const occupancy = latestEvents[0]?.occupancy || 0

        if (direction === 'IN' && occupancy >= capacity) {
          throw new ApiError(
            409,
            'Library capacity reached'
          )
        }

        const scannedAt = new Date()

        await AttendanceEvent.create({
          studentId,
          studentName: student.name,
          direction,
          scannedAt,
          scannedDay: localDay(scannedAt),
        })

        return {
          status: 'attendance marked',
          student_id: studentId,
          direction,
          scanned_at: scannedAt.toISOString(),
          occupancy:
            occupancy + (direction === 'IN' ? 1 : -1),
          capacity,
        }
      })

      response.json(result)
    } catch (error) {
      sendError(response, error)
    }
  }
)

// --------------------------------------------------
// Student QR code
// Students can access only their own QR code.
// --------------------------------------------------

app.get(
  '/attendance/qr/:studentId',
  authenticate,
  authorize('admin', 'librarian', 'student'),
  async (request, response) => {
    try {
      const studentId = requiredText(
        request.params.studentId,
        'student_id'
      )

      if (
        request.user.role === 'student' &&
        request.user.studentId !== studentId
      ) {
        throw new ApiError(
          403,
          'You can only view your own student ID.'
        )
      }

      const student = await Student.findOne({
        studentId,
        isActive: true,
      }).lean()

      if (!student) {
        throw new ApiError(404, 'Student not found')
      }

      const token = await getStudentQrToken(studentId)

      const image = await QRCode.toBuffer(token, {
        type: 'png',
      })

      response.type('png').send(image)
    } catch (error) {
      sendError(response, error)
    }
  }
)

// --------------------------------------------------
// Library attendance status
// Administrator and librarian only
// --------------------------------------------------

app.get(
  '/attendance/status',
  authenticate,
  authorize('admin', 'librarian'),
  async (_request, response) => {
    try {
      const latestEvents = await AttendanceEvent.aggregate([
        {
          $match: {
            direction: { $in: ['IN', 'OUT'] },
          },
        },
        {
          $sort: {
            createdAt: -1,
            _id: -1,
          },
        },
        {
          $group: {
            _id: '$studentId',
            direction: { $first: '$direction' },
          },
        },
        {
          $group: {
            _id: null,
            occupancy: {
              $sum: {
                $cond: [
                  { $eq: ['$direction', 'IN'] },
                  1,
                  0,
                ],
              },
            },
          },
        },
      ])

      const occupancy =
        latestEvents[0]?.occupancy || 0

      const today = localDay(new Date())

      const [entries, exits] = await Promise.all([
        AttendanceEvent.countDocuments({
          direction: 'IN',
          scannedDay: today,
        }),
        AttendanceEvent.countDocuments({
          direction: 'OUT',
          scannedDay: today,
        }),
      ])

      response.json({
        occupancy,
        capacity,
        available: Math.max(0, capacity - occupancy),
        entries_today: entries,
        exits_today: exits,
      })
    } catch (error) {
      sendError(response, error)
    }
  }
)

// --------------------------------------------------
// Attendance event history
// Administrator and librarian only
// --------------------------------------------------

app.get(
  '/attendance/events',
  authenticate,
  authorize('admin', 'librarian'),
  async (request, response) => {
    const rawLimit = request.query.limit ?? '100'
    const limit = Number(rawLimit)

    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 500
    ) {
      return response.status(422).json({
        detail: 'limit must be between 1 and 500',
      })
    }

    try {
      const events = await AttendanceEvent.find({
        direction: { $in: ['IN', 'OUT'] },
      })
        .sort({ createdAt: -1, _id: -1 })
        .limit(limit)
        .lean()

      response.json({
        events: events.map((event) => ({
          student_id: event.studentId,
          name: event.studentName,
          direction: event.direction,
          scanned_at:
            event.scannedAt?.toISOString() || null,
        })),
      })
    } catch (error) {
      sendError(response, error)
    }
  }
)

// --------------------------------------------------
// Book issue
// Administrator and librarian only
// --------------------------------------------------

app.post(
  '/books/issue',
  authenticate,
  authorize('admin', 'librarian'),
  async (request, response) => {
    let reservedBookId

    try {
      const bookId = requiredText(
        getValue(request, 'book_id'),
        'Book ID'
      )

      const studentId = requiredText(
        getValue(request, 'student_id'),
        'Student ID'
      )

      const student = await Student.findOne({
        studentId,
        isActive: true,
      }).lean()

      if (!student) {
        throw new ApiError(404, 'Student not found')
      }

      const book = await Book.findOneAndUpdate(
        {
          bookId,
          isActive: true,
          $expr: {
            $gt: ['$stock', '$activeLoans'],
          },
        },
        {
          $inc: {
            activeLoans: 1,
          },
        },
        {
          new: true,
        }
      ).lean()

      if (!book) {
        const exists = await Book.exists({
          bookId,
          isActive: true,
        })

        if (!exists) {
          throw new ApiError(404, 'Book not found')
        }

        throw new ApiError(
          409,
          'No copies are currently available'
        )
      }

      reservedBookId = bookId

      const issueDate = new Date()

      const dueDate = new Date(
        issueDate.getTime() + 7 * 24 * 60 * 60 * 1000
      )

      await Loan.create({
        bookId,
        studentId,
        issueDate,
        dueDate,
      })

      reservedBookId = undefined

      response.json({
        status: 'book issued',
        due: dueDate.toISOString(),
      })
    } catch (error) {
      if (reservedBookId) {
        await Book.updateOne(
          { bookId: reservedBookId },
          { $inc: { activeLoans: -1 } }
        )
      }

      sendError(response, error)
    }
  }
)

// --------------------------------------------------
// Not found handler
// --------------------------------------------------

app.use((_request, response) => {
  response.status(404).json({
    error: {
      code: 'NOT_FOUND',
      message: 'The requested resource was not found.',
    },
  })
})

// --------------------------------------------------
// Global error handler
// --------------------------------------------------

app.use((error, _request, response, _next) => {
  sendError(response, error)
})

// --------------------------------------------------
// Export application
// --------------------------------------------------

export default app
