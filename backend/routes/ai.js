import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { z } from 'zod'
import { authorize } from '../middleware/auth.js'
import { chatWithLibraryAssistant, getForecast, getRecommendations } from '../services/aiService.js'

const router = Router()
const assistantLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 12,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
})
const assistantSchema = z.object({
  message: z.string().trim().min(2).max(1000),
  history: z.array(z.object({
    role: z.enum(['user', 'assistant']),
    content: z.string().max(1000),
  }).strict()).max(6).optional(),
}).strict()

router.post('/assistant/chat', assistantLimiter, async (request, response, next) => {
  const parsed = assistantSchema.safeParse(request.body)
  if (!parsed.success) {
    return response.status(422).json({ error: { code: 'VALIDATION_ERROR', message: 'Enter a message of up to 1,000 characters.' } })
  }
  try {
    const result = await chatWithLibraryAssistant({
      ...parsed.data,
      user: request.user,
    })
    response.json({ data: result })
  } catch (error) {
    next(error)
  }
})

router.get('/forecast', authorize('admin', 'librarian'), async (request, response, next) => {
  try {
    const days = Number(request.query.days ?? 7)
    const forecast = await getForecast(request.query.metric || 'attendance', days)
    response.json(forecast)
  } catch (error) {
    next(error)
  }
})

router.get('/recommendations/:studentId', async (request, response, next) => {
  try {
    if (request.user.role === 'student' && request.user.studentId !== request.params.studentId) {
      return response.status(403).json({
        error: { code: 'FORBIDDEN', message: 'You can only view your own recommendations.' },
      })
    }
    const limit = Number(request.query.limit ?? 6)
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
      return response.status(422).json({ detail: 'limit must be between 1 and 20' })
    }
    const recommendations = await getRecommendations(request.params.studentId, limit)
    response.json({ student_id: request.params.studentId, recommendations })
  } catch (error) {
    next(error)
  }
})

router.get('/predict', authorize('admin', 'librarian'), async (_request, response, next) => {
  try {
    const forecast = await getForecast('attendance', 3)
    response.json({
      prediction: forecast.prediction,
      insufficient_data: forecast.insufficient_data,
      message: forecast.message,
    })
  } catch (error) {
    next(error)
  }
})

export default router
