import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import bcrypt from 'bcryptjs'
import mongoose from 'mongoose'
import { z } from 'zod'
import { authenticate } from '../middleware/auth.js'
import { AuditLog, Student, User } from '../models.js'
import {
  changePassword,
  login,
  logout,
  refreshCookieOptions,
  rotateRefreshToken,
} from '../services/authService.js'
import { getStudentQrToken } from '../services/qrService.js'

const router = Router()
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
})
const loginSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(1).max(128),
})
const registrationSchema = z.object({
  studentId: z.string().trim().min(1).max(100),
  email: z.string().email().max(254),
  password: z.string().min(12).max(128),
  confirmPassword: z.string().min(12).max(128),
}).strict().refine((value) => value.password === value.confirmPassword, {
  message: 'Passwords do not match',
})
const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(12).max(128),
}).strict()
const createUserSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(12).max(128),
  role: z.enum(['admin', 'librarian', 'student']),
  studentId: z.string().trim().min(1).max(100).optional(),
}).strict().superRefine((data, context) => {
  if (data.role === 'student' && !data.studentId) {
    context.addIssue({ code: 'custom', message: 'A student account must be linked to a student ID.' })
  }
  if (data.role !== 'student' && data.studentId) {
    context.addIssue({ code: 'custom', message: 'Only student accounts may be linked to a student ID.' })
  }
})

function sendError(response, error) {
  if (error.status) {
    return response.status(error.status).json({
      error: { code: error.status === 401 ? 'UNAUTHENTICATED' : 'INVALID_REQUEST', message: error.message },
    })
  }
  console.error(error)
  return response.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Request could not be completed.' } })
}

router.post('/login', loginLimiter, async (request, response) => {
  const input = loginSchema.safeParse(request.body)
  if (!input.success) {
    return response.status(422).json({ error: { code: 'VALIDATION_ERROR', message: 'Enter a valid email and password.' } })
  }
  try {
    const result = await login({ ...input.data, ipAddress: request.ip })
    response.cookie('refreshToken', result.refreshToken, refreshCookieOptions())
    response.json({
      data: {
        accessToken: result.accessToken,
        user: result.user,
      },
    })

  } catch (error) {
    sendError(response, error)
  }
})

router.post('/register', loginLimiter, async (request, response) => {
  const input = registrationSchema.safeParse(request.body)
  if (!input.success) {
    return response.status(422).json({
      error: { code: 'VALIDATION_ERROR', message: input.error.issues[0]?.message || 'Registration details are invalid.' },
    })
  }
  const data = input.data
  const email = data.email.toLowerCase()
  let session
  let userId
  let rosterStudentId
  let previousQr
  try {
    const topology = await mongoose.connection.client.db().admin().command({ hello: 1 })
    const transactionsSupported = Boolean(topology.setName || topology.msg === 'isdbgrid')
    if (transactionsSupported) session = await mongoose.startSession()
    const createStudentAccount = async () => {
      let studentQuery = Student.findOne({
        studentId: data.studentId,
        isActive: true,
      })
      if (session) studentQuery = studentQuery.session(session)
      const rosterStudent = await studentQuery
      if (!rosterStudent) {
        const error = new Error('No active student roster record exists for this Student ID. Contact the library administrator.')
        error.status = 404
        throw error
      }
      if (!rosterStudent.email || rosterStudent.email.toLowerCase() !== email) {
        const error = new Error('The email address does not match the one registered for this Student ID.')
        error.status = 403
        throw error
      }
      rosterStudentId = rosterStudent._id
      previousQr = {
        qrTokenHash: rosterStudent.qrTokenHash,
        qrTokenEncrypted: rosterStudent.qrTokenEncrypted,
      }
      let studentAccountQuery = User.exists({ studentId: data.studentId })
      if (session) studentAccountQuery = studentAccountQuery.session(session)
      if (await studentAccountQuery) {
        const error = new Error('This Student ID already has a registered account.')
        error.status = 409
        throw error
      }
      let emailAccountQuery = User.exists({ email })
      if (session) emailAccountQuery = emailAccountQuery.session(session)
      if (await emailAccountQuery) {
        const error = new Error('This email address is already associated with an account.')
        error.status = 409
        throw error
      }

      const [user] = await User.create([{
        email,
        passwordHash: await bcrypt.hash(data.password, 12),
        role: 'student',
        studentId: data.studentId,
        mustChangePassword: false,
      }], session ? { session } : undefined)
      userId = user._id
      await getStudentQrToken(data.studentId, { session })
      await AuditLog.create([{
        actorId: user._id,
        action: 'auth.student.registered',
        entityType: 'student',
        entityId: data.studentId,
        ipAddress: request.ip,
      }], session ? { session } : undefined)
      return { id: user._id, email: user.email }
    }

    let account
    if (session) {
      await session.withTransaction(async () => {
        account = await createStudentAccount()
      })
    } else {
      try {
        account = await createStudentAccount()
      } catch (error) {
        if (userId) await User.deleteOne({ _id: userId })
        if (rosterStudentId && previousQr) {
          await Student.updateOne({ _id: rosterStudentId }, {
            $set: {
              qrTokenHash: previousQr.qrTokenHash,
              qrTokenEncrypted: previousQr.qrTokenEncrypted,
            },
          })
        }
        throw error
      }
    }
    const result = await login({ email: account.email, password: data.password, ipAddress: request.ip })
    response.cookie('refreshToken', result.refreshToken, refreshCookieOptions())
    response.status(201).json({ data: { accessToken: result.accessToken, user: result.user } })
  } catch (error) {
    if (error.code === 11000) {
      return response.status(409).json({
        error: { code: 'CONFLICT', message: 'This Student ID or email already has a registered account.' },
      })
    }
    sendError(response, error)
  } finally {
    await session?.endSession()
  }
})

router.post('/refresh', async (request, response) => {
  try {
    const result = await rotateRefreshToken(request.cookies.refreshToken, request.ip)
    response.cookie('refreshToken', result.refreshToken, refreshCookieOptions())
    response.json({
      data: {
        accessToken: result.accessToken,
        user: result.user,
      },
    })
  } catch (error) {
    response.clearCookie('refreshToken', refreshCookieOptions())
    sendError(response, error)
  }
})

router.post('/logout', authenticate, async (request, response) => {
  try {
    await logout(request.cookies.refreshToken, request.user._id, request.ip)
    response.clearCookie('refreshToken', refreshCookieOptions())
    response.status(204).end()
  } catch (error) {
    sendError(response, error)
  }
})

router.get('/me', authenticate, (request, response) => {
  response.json({
    data: {
      id: String(request.user._id),
      email: request.user.email,
      role: request.user.role,
      student_id: request.user.studentId || null,
      must_change_password: request.user.mustChangePassword,
    },
  })
})

router.post('/change-password', authenticate, async (request, response) => {
  const input = changePasswordSchema.safeParse(request.body)
  if (!input.success) {
    return response.status(422).json({
      error: { code: 'VALIDATION_ERROR', message: 'New password must contain at least 12 characters.' },
    })
  }
  try {
    await changePassword(
      request.user._id,
      input.data.currentPassword,
      input.data.newPassword,
      request.ip,
    )
    response.clearCookie('refreshToken', refreshCookieOptions())
    response.status(204).end()
  } catch (error) {
    sendError(response, error)
  }
})

router.post('/users', authenticate, async (request, response) => {
  if (request.user.role !== 'admin') {
    return response.status(403).json({ error: { code: 'FORBIDDEN', message: 'Administrator access required.' } })
  }
  const input = createUserSchema.safeParse(request.body)
  if (!input.success) {
    return response.status(422).json({ error: { code: 'VALIDATION_ERROR', message: 'Account details are invalid.' } })
  }
  try {
    if (input.data.role === 'student' && !await Student.exists({ studentId: input.data.studentId })) {
      return response.status(422).json({
        error: { code: 'VALIDATION_ERROR', message: 'The linked student record does not exist.' },
      })
    }
    const user = await User.create({
      email: input.data.email.toLowerCase(),
      passwordHash: await bcrypt.hash(input.data.password, 12),
      role: input.data.role,
      studentId: input.data.studentId || undefined,
      mustChangePassword: true,
    })
    await AuditLog.create({
      actorId: request.user._id,
      action: 'user.created',
      entityType: 'user',
      entityId: String(user._id),
      metadata: { role: user.role },
      ipAddress: request.ip,
    })
    response.status(201).json({
      data: { id: String(user._id), email: user.email, role: user.role, student_id: user.studentId },
    })
  } catch (error) {
    if (error.code === 11000) {
      return response.status(409).json({ error: { code: 'CONFLICT', message: 'Email or student account is already assigned.' } })
    }
    sendError(response, error)
  }
})

export default router
