import {
  AttendanceEvent,
  Book,
  BookCopy,
  BorrowTransaction,
  Fine,
  Loan,
  Student,
} from '../models.js'

const DAY_MS = 24 * 60 * 60 * 1000
const HISTORY_DAYS = 28
const MIN_ACTIVITY_DAYS = 3
const MIN_OBSERVATIONS = 7

function assistantError(status, message) {
  const error = new Error(message)
  error.status = status
  return error
}

function escapedRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

async function getAssistantContext(message, user) {
  const terms = [...new Set((message.toLowerCase().match(/[a-z0-9]{3,}/g) || [])
    .filter((term) => !['the', 'and', 'for', 'with', 'show', 'find', 'what', 'which', 'are', 'your', 'from'].includes(term)))]
    .slice(0, 8)
  const asksAvailableBooks = /\b(available|in stock|borrowable|ready for collection)\b/i.test(message)
    && /\b(books?|titles?|catalog(?:ue)?|collection|library)\b/i.test(message)
  const asksOverdueDetails = /\b(overdue|past due|late)\b/i.test(message)
    && /\b(which|list|show|details|names)\b/i.test(message)
  const asksRecommendations = /\b(recommend|recommendation|suggest|similar)\b/i.test(message)

  let books = []
  let availabilityRows = []
  if (asksAvailableBooks) {
    availabilityRows = await BookCopy.aggregate([
      { $match: { status: 'available' } },
      { $group: { _id: '$bookId', availableCopies: { $sum: 1 } } },
      { $sort: { availableCopies: -1, _id: 1 } },
      { $limit: 20 },
    ])
    const availableIds = availabilityRows.map(({ _id }) => _id)
    books = availableIds.length
      ? await Book.find({ isActive: true, bookId: { $in: availableIds } })
        .select('bookId title author category publishedYear isbn displayLanguage language')
        .sort({ title: 1 })
        .limit(20)
        .lean()
      : []
  } else if (terms.length) {
    const bookFilter = {
      isActive: true,
      $or: terms.flatMap((term) => {
        const expression = new RegExp(escapedRegex(term), 'i')
        return [{ title: expression }, { author: expression }, { category: expression }, { isbn: expression }]
      }),
    }
    books = await Book.find(bookFilter)
      .select('bookId title author category publishedYear isbn displayLanguage language')
      .limit(12)
      .lean()
  }

  const bookIds = books.map(({ bookId }) => bookId)
  const copyCounts = bookIds.length
    ? await BookCopy.aggregate([
      { $match: { bookId: { $in: bookIds } } },
      { $group: { _id: { bookId: '$bookId', status: '$status' }, count: { $sum: 1 } } },
    ])
    : []
  const availableByBook = new Map(
    copyCounts.filter(({ _id }) => _id.status === 'available').map(({ _id, count }) => [_id.bookId, count]),
  )
  if (asksAvailableBooks) {
    for (const item of availabilityRows) availableByBook.set(item._id, item.availableCopies)
  }

  const context = {
    books: books.map((book) => ({
      title: book.title,
      author: book.author,
      category: book.category,
      publishedYear: book.publishedYear,
      isbn: book.isbn,
      language: book.displayLanguage || book.language,
      registeredPhysicalCopiesAvailable: availableByBook.get(book.bookId) || 0,
    })),
  }

  if (user.role === 'student' && user.studentId) {
    const [borrowings, fines] = await Promise.all([
      BorrowTransaction.find({ studentId: user.studentId })
        .select('bookId issueDate dueDate status fineAmountMinor')
        .sort({ issueDate: -1 })
        .limit(30)
        .lean(),
      Fine.find({ studentId: user.studentId })
        .select('kind amountMinor outstandingMinor reason createdAt')
        .sort({ createdAt: -1 })
        .limit(20)
        .lean(),
    ])
    const borrowedBookIds = [...new Set(borrowings.map(({ bookId }) => bookId).filter(Boolean))]
    const borrowedBooks = borrowedBookIds.length
      ? await Book.find({ bookId: { $in: borrowedBookIds } }).select('bookId title author').lean()
      : []
    const borrowedBookById = new Map(borrowedBooks.map((book) => [book.bookId, book]))
    const now = new Date()
    context.personalAccount = {
      borrowings: borrowings.map((loan) => ({
        ...loan,
        bookTitle: borrowedBookById.get(loan.bookId)?.title || loan.bookId,
        author: borrowedBookById.get(loan.bookId)?.author || '',
        overdue: loan.status === 'active' && loan.dueDate < now,
      })),
      fines,
    }
    if (asksRecommendations) {
      try {
        context.personalRecommendations = await getRecommendations(user.studentId, 8)
      } catch (error) {
        if (error.status !== 404) throw error
        context.personalRecommendations = []
      }
    }
  } else if (['admin', 'librarian'].includes(user.role)) {
    const [bookCount, activeBorrowings, overdueBorrowings, popular] = await Promise.all([
      Book.countDocuments({ isActive: true }),
      BorrowTransaction.countDocuments({ status: 'active' }),
      BorrowTransaction.countDocuments({ status: 'active', dueDate: { $lt: new Date() } }),
      BorrowTransaction.aggregate([
        { $group: { _id: '$bookId', borrowCount: { $sum: 1 } } },
        { $sort: { borrowCount: -1 } },
        { $limit: 8 },
      ]),
    ])
    const popularBooks = popular.length
      ? await Book.find({ bookId: { $in: popular.map(({ _id }) => _id) } }).select('bookId title category').lean()
      : []
    context.libraryAnalytics = {
      activeTitles: bookCount,
      activeBorrowings,
      overdueBorrowings,
      mostBorrowedBooks: popular.map((item) => ({
        ...popularBooks.find(({ bookId }) => bookId === item._id),
        borrowCount: item.borrowCount,
      })),
    }
    if (asksOverdueDetails) {
      const overdueRows = await BorrowTransaction.find({ status: 'active', dueDate: { $lt: new Date() } })
        .select('studentId bookId dueDate')
        .sort({ dueDate: 1 })
        .limit(20)
        .lean()
      const overdueBookIds = [...new Set(overdueRows.map(({ bookId }) => bookId))]
      const overdueBooks = overdueBookIds.length
        ? await Book.find({ bookId: { $in: overdueBookIds } }).select('bookId title').lean()
        : []
      const overdueTitleById = new Map(overdueBooks.map((book) => [book.bookId, book.title]))
      context.libraryAnalytics.overdueItems = overdueRows.map((row) => ({
        bookTitle: overdueTitleById.get(row.bookId) || row.bookId,
        studentId: row.studentId,
        dueDate: row.dueDate,
      }))
    }
  }
  return context
}

export async function chatWithLibraryAssistant({ message, history = [], user }) {
  const apiKey = process.env.OPENAI_API_KEY
  if (!apiKey) throw assistantError(503, 'The library AI assistant is not configured.')
  if (!user || !['admin', 'librarian', 'student'].includes(user.role)) {
    throw assistantError(403, 'An authenticated library account is required.')
  }

  const context = await getAssistantContext(message, user)
  const priorMessages = history.slice(-6).map(({ role, content }) => ({ role, content }))
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 20000)
  let response
  try {
    response = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: process.env.OPENAI_MODEL || 'gpt-6-luna',
        instructions: 'You are LibraCore Library Assistant. Answer only from the JSON library records provided below. If the records do not answer the question, say so plainly and do not invent titles, availability, dates, fees, or statistics. Available copy counts refer only to registered physical copies. The user role is included for access scope. Never attempt to change records; explain that actions must be completed through the library interface. Library records: ' + JSON.stringify(context),
        input: [
          ...priorMessages,
          { role: 'user', content: message },
        ],
        max_output_tokens: 500,
        store: false,
      }),
    })
  } catch {
    throw assistantError(502, 'The AI provider could not be reached. Please try again.')
  } finally {
    clearTimeout(timeout)
  }

  if (!response.ok) {
    throw assistantError(502, 'The AI provider could not complete this request.')
  }
  let result
  try {
    result = await response.json()
  } catch {
    throw assistantError(502, 'The AI provider returned an invalid response.')
  }
  const answer = (result.output || [])
    .filter((item) => item.type === 'message' && item.role === 'assistant')
    .flatMap((item) => item.content || [])
    .filter((item) => item.type === 'output_text' && typeof item.text === 'string')
    .map((item) => item.text)
    .join('\n')
  if (typeof answer !== 'string' || !answer.trim()) {
    throw assistantError(502, 'The AI provider returned an empty response.')
  }
  return { answer: answer.trim() }
}

function dayString(date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: process.env.TIME_ZONE || 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]))
  return `${values.year}-${values.month}-${values.day}`
}

function shiftDay(day, offset) {
  const date = new Date(`${day}T00:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() + offset)
  return date.toISOString().slice(0, 10)
}

function regress(values, days) {
  const count = values.length
  const meanX = (count - 1) / 2
  const meanY = values.reduce((sum, value) => sum + value, 0) / count
  let numerator = 0
  let denominator = 0

  values.forEach((value, index) => {
    numerator += (index - meanX) * (value - meanY)
    denominator += (index - meanX) ** 2
  })

  const slope = denominator ? numerator / denominator : 0
  const intercept = meanY - slope * meanX
  const residuals = values.map((value, index) => value - (intercept + slope * index))
  const residualDeviation = Math.sqrt(
    residuals.reduce((sum, residual) => sum + residual ** 2, 0) / Math.max(1, count - 2),
  )

  return Array.from({ length: days }, (_, index) => {
    const predicted = Math.max(0, intercept + slope * (count + index))
    const interval = 1.96 * residualDeviation
    return {
      predicted: Number(predicted.toFixed(2)),
      lower_bound: Number(Math.max(0, predicted - interval).toFixed(2)),
      upper_bound: Number((predicted + interval).toFixed(2)),
    }
  })
}

async function dailyCounts(metric, startDay, endDay) {
  if (metric === 'attendance') {
    return AttendanceEvent.aggregate([
      {
        $match: {
          direction: 'IN',
          scannedDay: { $gte: startDay, $lte: endDay },
        },
      },
      { $group: { _id: '$scannedDay', count: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ])
  }

  const groupedIssues = (model) => model.aggregate([
    { $match: { issueDate: { $ne: null } } },
    {
      $project: {
        day: {
          $dateToString: {
            format: '%Y-%m-%d',
            date: '$issueDate',
            timezone: process.env.TIME_ZONE || 'Asia/Kolkata',
          },
        },
      },
    },
    { $match: { day: { $gte: startDay, $lte: endDay } } },
    { $group: { _id: '$day', count: { $sum: 1 } } },
  ])
  const [legacyCounts, transactionCounts] = await Promise.all([
    groupedIssues(Loan),
    groupedIssues(BorrowTransaction),
  ])
  const countsByDay = new Map()
  for (const { _id, count } of [...legacyCounts, ...transactionCounts]) {
    countsByDay.set(_id, (countsByDay.get(_id) || 0) + count)
  }
  return [...countsByDay].map(([_id, count]) => ({ _id, count })).sort((a, b) => a._id.localeCompare(b._id))
}

export async function getForecast(metric = 'attendance', forecastDays = 7) {
  if (!['attendance', 'issues'].includes(metric)) {
    const error = new Error('metric must be attendance or issues')
    error.status = 422
    throw error
  }
  if (!Number.isInteger(forecastDays) || forecastDays < 1 || forecastDays > 30) {
    const error = new Error('days must be between 1 and 30')
    error.status = 422
    throw error
  }

  const today = dayString(new Date())
  const firstDay = shiftDay(today, -(HISTORY_DAYS - 1))
  const counts = await dailyCounts(metric, firstDay, today)
  const countsByDay = new Map(counts.map(({ _id, count }) => [_id, count]))
  const history = Array.from({ length: HISTORY_DAYS }, (_, index) => {
    const date = shiftDay(firstDay, index)
    return { date, value: countsByDay.get(date) || 0 }
  })
  const totalObservations = history.reduce((sum, row) => sum + row.value, 0)
  const activityDays = history.filter((row) => row.value > 0).length
  const insufficientData = totalObservations < MIN_OBSERVATIONS
    || activityDays < MIN_ACTIVITY_DAYS

  if (insufficientData) {
    return {
      metric,
      model: 'linear-regression',
      insufficient_data: true,
      message: `At least ${MIN_OBSERVATIONS} recorded events across ${MIN_ACTIVITY_DAYS} days are needed for a forecast.`,
      training_window: {
        start: firstDay,
        end: today,
        days: HISTORY_DAYS,
        activity_days: activityDays,
        observations: totalObservations,
      },
      historical: history,
      predictions: [],
      prediction: [],
    }
  }

  const predictions = regress(history.map(({ value }) => value), forecastDays)
    .map((item, index) => ({
      date: shiftDay(today, index + 1),
      ...item,
    }))

  return {
    metric,
    model: 'linear-regression',
    insufficient_data: false,
    training_window: {
      start: firstDay,
      end: today,
      days: HISTORY_DAYS,
      activity_days: activityDays,
      observations: totalObservations,
    },
    historical: history,
    predictions,
    prediction: predictions.map(({ predicted }) => predicted),
  }
}

export async function getRecommendations(studentId, limit = 6) {
  const student = await Student.findOne({ studentId, isActive: true }).lean()
  if (!student) {
    const error = new Error('Active student not found')
    error.status = 404
    throw error
  }

  const [legacyLoans, legacyPopularity, circulationTransactions, circulationPopularity] = await Promise.all([
    Loan.find({ studentId }).select('bookId returned').lean(),
    Loan.aggregate([
      { $match: { bookId: { $ne: null } } },
      { $group: { _id: '$bookId', borrowCount: { $sum: 1 } } },
    ]),
    BorrowTransaction.find({ studentId }).select('bookId status').lean(),
    BorrowTransaction.aggregate([
      { $group: { _id: '$bookId', borrowCount: { $sum: 1 } } },
    ]),
  ])
  const loans = [
    ...legacyLoans,
    ...circulationTransactions.map(({ bookId, status }) => ({ bookId, returned: status !== 'active' })),
  ]
  const popularityByBook = new Map()
  for (const { _id, borrowCount } of [...legacyPopularity, ...circulationPopularity]) {
    popularityByBook.set(_id, (popularityByBook.get(_id) || 0) + borrowCount)
  }
  const bookIds = [...new Set(loans.map(({ bookId }) => bookId).filter(Boolean))]
  const previousBooks = bookIds.length
    ? await Book.find({ bookId: { $in: bookIds } }).select('bookId category').lean()
    : []
  const categoryCounts = new Map()
  for (const book of previousBooks) {
    if (book.category) {
      categoryCounts.set(book.category, (categoryCounts.get(book.category) || 0) + 1)
    }
  }

  const currentlyBorrowed = new Set(
    loans.filter(({ returned }) => !returned).map(({ bookId }) => bookId),
  )
  const physicalAvailability = await BookCopy.aggregate([
    { $match: { status: 'available' } },
    { $group: { _id: '$bookId', availableCopies: { $sum: 1 } } },
    { $sort: { availableCopies: -1, _id: 1 } },
    { $limit: 500 },
  ])
  const availabilityByBook = new Map(physicalAvailability.map((item) => [item._id, item.availableCopies]))
  const availableIds = physicalAvailability
    .map((item) => item._id)
    .filter((bookId) => !currentlyBorrowed.has(bookId))
  if (!availableIds.length) return []
  const candidates = await Book.find({
    isActive: true,
    bookId: { $in: availableIds },
  }).select('bookId title author category coverUrl').lean()

  return candidates
    .map((book) => {
      const categoryMatches = categoryCounts.get(book.category) || 0
      const popularity = popularityByBook.get(book.bookId) || 0
      return {
        id: book.bookId,
        title: book.title,
        author: book.author,
        category: book.category,
        coverUrl: book.coverUrl,
        available_copies: availabilityByBook.get(book.bookId) || 0,
        recommendation_reason: categoryMatches
          ? `Based on your borrowing history in ${book.category}.`
          : 'Popular with library borrowers.',
        score: categoryMatches * 2 + popularity,
      }
    })
    .sort((left, right) => right.score - left.score || left.title.localeCompare(right.title))
    .slice(0, limit)
    .map(({ score: _score, ...book }) => book)
}
