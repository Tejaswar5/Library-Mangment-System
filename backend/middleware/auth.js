import { randomBytes } from 'node:crypto'
import jwt from 'jsonwebtoken'
import { User } from '../models.js'

const accessSecret = process.env.JWT_ACCESS_SECRET
  || (process.env.NODE_ENV === 'production' ? '' : randomBytes(48).toString('base64url'))

if (!accessSecret) {
  throw new Error('JWT_ACCESS_SECRET must be set in production')
}
if (!process.env.JWT_ACCESS_SECRET && process.env.NODE_ENV !== 'test') {
  console.warn('JWT_ACCESS_SECRET is not set; development access tokens reset on restart.')
}

export function createAccessToken(user) {
  return jwt.sign(
    { role: user.role },
    accessSecret,
    { subject: String(user._id), expiresIn: '10m', issuer: 'libracore-api' },
  )
}

export async function authenticate(request, response, next) {
  const authorization = request.get('authorization') || ''
  const [scheme, token] = authorization.split(' ')
  if (scheme !== 'Bearer' || !token) {
    return response.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'Sign in required.' } })
  }

  try {
    const claims = jwt.verify(token, accessSecret, { issuer: 'libracore-api' })
    if (typeof claims === 'string' || typeof claims.sub !== 'string') {
      return response.status(401).json({ error: { code: 'INVALID_TOKEN', message: 'Invalid access token.' } })
    }
    const user = await User.findOne({ _id: claims.sub, isActive: true })
      .select('-passwordHash')
      .lean()
    if (!user) {
      return response.status(401).json({ error: { code: 'INACTIVE_ACCOUNT', message: 'Account is unavailable.' } })
    }
    request.user = user
    next()
  } catch (error) {
    if (error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError') {
      return response.status(401).json({ error: { code: 'INVALID_TOKEN', message: 'Sign in again.' } })
    }
    next(error)
  }
}

export function authorize(...roles) {
  return (request, response, next) => {
    if (!request.user || !roles.includes(request.user.role)) {
      return response.status(403).json({ error: { code: 'FORBIDDEN', message: 'You do not have permission.' } })
    }
    next()
  }
}
