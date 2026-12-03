import 'dotenv/config'
import mongoose from 'mongoose'
import { chatWithLibraryAssistant } from '../services/aiService.js'

if (!process.env.OPENAI_API_KEY) {
  throw new Error('Set OPENAI_API_KEY in backend/.env before running npm run test:ai-live.')
}

const mongoUri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/libracore'

try {
  await mongoose.connect(mongoUri)
  const result = await chatWithLibraryAssistant({
    message: 'Summarize current active and overdue borrowing counts. If the database has no records, state that clearly.',
    user: { role: 'librarian', email: 'live-ai-smoke-test@libracore.invalid' },
  })
  if (!result.answer || result.answer.trim().length < 2) {
    throw new Error('The AI provider returned an empty answer.')
  }
  console.log('Live OpenAI Responses API smoke test passed.')
  console.log(`Model: ${process.env.OPENAI_MODEL || 'gpt-6-luna'}`)
  console.log(`Database: ${mongoose.connection.name}`)
  console.log(`Response: ${result.answer}`)
} finally {
  await mongoose.disconnect()
}
