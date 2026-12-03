import 'dotenv/config'
import bcrypt from 'bcryptjs'
import mongoose from 'mongoose'
import { User } from '../models.js'

const email = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase()
const password = process.env.BOOTSTRAP_ADMIN_PASSWORD

if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  throw new Error('Set BOOTSTRAP_ADMIN_EMAIL to a valid email address')
}
if (!password || password.length < 12 || password.length > 128) {
  throw new Error('Set BOOTSTRAP_ADMIN_PASSWORD to a password between 12 and 128 characters')
}

try {
  await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/libracore')
  if (await User.exists({ email })) {
    throw new Error('An account already exists for BOOTSTRAP_ADMIN_EMAIL; refusing to overwrite it')
  }
  await User.create({
    email,
    passwordHash: await bcrypt.hash(password, 12),
    role: 'admin',
    mustChangePassword: false,
  })
  console.log(`Administrator account created for ${email}`)
} finally {
  await mongoose.disconnect()
}
