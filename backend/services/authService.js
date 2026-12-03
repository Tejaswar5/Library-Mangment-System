import { createHash, randomBytes } from 'node:crypto'
import bcrypt from 'bcryptjs'
import { AuditLog, RefreshSession, User } from '../models.js'
import { createAccessToken } from '../middleware/auth.js'

const refreshLifetimeMs = 30 * 24 * 60 * 60 * 1000

function hashToken(token) {
  return createHash('sha256').update(token).digest('hex')
}

function publicUser(user) {
  return {
    id: String(user._id),
    email: user.email,
    role: user.role,
    student_id: user.studentId || null,
    must_change_password: user.mustChangePassword,
  }
}

function newRefreshToken() {
  return randomBytes(48).toString('base64url')
}

async function createSession(userId) {
  const refreshToken = newRefreshToken()
  const tokenHash = hashToken(refreshToken)
  await RefreshSession.create({
    userId,
    tokenHash,
    expiresAt: new Date(Date.now() + refreshLifetimeMs),
  })
  return refreshToken
}

export function refreshCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/api/v1/auth',
    maxAge: refreshLifetimeMs,
  }
}

export async function login({ email, password, ipAddress }) {
  const user = await User.findOne({ email: email.toLowerCase(), isActive: true })
    .select('+passwordHash')
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    await AuditLog.create({
      action: 'auth.login.failed',
      entityType: 'user',
      metadata: { email },
      ipAddress,
    })
    const error = new Error('Email or password is incorrect.')
    error.status = 401
    throw error
  }

  user.lastLoginAt = new Date()
  await user.save()
  const refreshToken = await createSession(user._id)
  await AuditLog.create({
    actorId: user._id,
    action: 'auth.login.succeeded',
    entityType: 'user',
    entityId: String(user._id),
    ipAddress,
  })
  return {
    accessToken: createAccessToken(user),
    refreshToken,
    user: publicUser(user),
  }
}

export async function rotateRefreshToken(token, ipAddress) {
  if (!token) {
    const error = new Error('Refresh session is missing or expired.')
    error.status = 401
    throw error
  }

  const tokenHash = hashToken(token)
  const session = await RefreshSession.findOne({
    tokenHash,
    revokedAt: null,
    expiresAt: { $gt: new Date() },
  })
  if (!session) {
    const error = new Error('Refresh session is missing or expired.')
    error.status = 401
    throw error
  }
  const user = await User.findOne({ _id: session.userId, isActive: true })
  if (!user) {
    session.revokedAt = new Date()
    await session.save()
    const error = new Error('Account is unavailable.')
    error.status = 401
    throw error
  }

  const refreshToken = newRefreshToken()
  const nextHash = hashToken(refreshToken)
  const rotated = await RefreshSession.findOneAndUpdate(
    { _id: session._id, tokenHash, revokedAt: null, expiresAt: { $gt: new Date() } },
    { $set: { revokedAt: new Date(), replacedBy: nextHash } },
    { new: true },
  )
  if (!rotated) {
    const error = new Error('Refresh session has already been used.')
    error.status = 401
    throw error
  }
  await RefreshSession.create({
    userId: user._id,
    tokenHash: nextHash,
    expiresAt: new Date(Date.now() + refreshLifetimeMs),
  })
  await AuditLog.create({
    actorId: user._id,
    action: 'auth.session.rotated',
    entityType: 'refresh-session',
    entityId: String(session._id),
    ipAddress,
  })
  return {
    accessToken: createAccessToken(user),
    refreshToken,
    user: publicUser(user),
  }
}

export async function logout(token, actorId, ipAddress) {
  if (!token) return
  const tokenHash = hashToken(token)
  await RefreshSession.updateOne(
    { tokenHash, revokedAt: null },
    { $set: { revokedAt: new Date() } },
  )
  await AuditLog.create({
    actorId: actorId || null,
    action: 'auth.logout',
    entityType: 'refresh-session',
    ipAddress,
  })
}

export async function changePassword(userId, currentPassword, newPassword, ipAddress) {
  const user = await User.findOne({ _id: userId, isActive: true }).select('+passwordHash')
  if (!user || !(await bcrypt.compare(currentPassword, user.passwordHash))) {
    const error = new Error('Current password is incorrect.')
    error.status = 422
    throw error
  }
  user.passwordHash = await bcrypt.hash(newPassword, 12)
  user.mustChangePassword = false
  await user.save()
  await RefreshSession.updateMany(
    { userId, revokedAt: null },
    { $set: { revokedAt: new Date() } },
  )
  await AuditLog.create({
    actorId: user._id,
    action: 'auth.password.changed',
    entityType: 'user',
    entityId: String(user._id),
    ipAddress,
  })
}

export async function revokeAllSessions(userId) {
  await RefreshSession.updateMany(
    { userId, revokedAt: null },
    { $set: { revokedAt: new Date() } },
  )
}
