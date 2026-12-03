const configuredBase = import.meta.env.VITE_API_BASE_URL || ''
const API_BASE = configuredBase.replace(/\/$/, '')

let accessToken = null
let refreshInProgress = null

export function apiUrl(path) {
  return `${API_BASE}${path.startsWith('/') ? path : `/${path}`}`
}

function setAccessToken(token) {
  accessToken = token || null
}

async function fetchApi(input, options) {
  try {
    return await fetch(input, options)
  } catch (error) {
    if (error instanceof TypeError) {
      throw new Error('Cannot reach the LibraCore server. Make sure the backend is running on port 8000, then retry.')
    }
    throw error
  }
}

async function responseError(response) {
  if ([502, 503, 504].includes(response.status)) {
    return new Error('Cannot reach the LibraCore server. Make sure the backend is running on port 8000, then retry.')
  }
  let message = `Request failed (${response.status})`
  try {
    const body = await response.json()
    message = body.error?.message || body.detail || body.message || message
  } catch {
    // Keep the HTTP status message when the server does not return JSON.
  }
  return new Error(message)
}

async function refreshSession() {
  if (!refreshInProgress) {
    refreshInProgress = fetchApi(apiUrl('/api/v1/auth/refresh'), {
      method: 'POST',
      credentials: 'include',
    })
      .then(async (response) => {
        if (!response.ok) {
          setAccessToken(null)
          return null
        }
        const body = await response.json()
        setAccessToken(body.data.accessToken)
        return body.data.user
      })
      .finally(() => {
        refreshInProgress = null
      })
  }
  return refreshInProgress
}

async function request(path, options = {}, canRefresh = true) {
  const headers = new Headers(options.headers || {})
  if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`)
  if (options.body && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json')
  }
  const response = await fetchApi(apiUrl(path), {
    ...options,
    headers,
    credentials: 'include',
  })
  if (response.status === 401 && canRefresh && path !== '/api/v1/auth/login') {
    const user = await refreshSession()
    if (user) return request(path, options, false)
  }
  if (!response.ok) throw await responseError(response)
  if (response.status === 204) return null
  return response.json()
}

export async function login(credentials) {
  const result = await request('/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify(credentials),
  }, false)
  setAccessToken(result.data.accessToken)
  return result.data.user
}

export async function restoreSession() {
  return refreshSession()
}

export async function registerStudent(student) {
  const result = await request('/api/v1/auth/register', {
    method: 'POST',
    body: JSON.stringify(student),
  }, false)
  setAccessToken(result.data.accessToken)
  return result.data.user
}

export async function importCatalog(file, { createCopies = false } = {}) {
  const form = new FormData()
  form.append('file', file)
  form.append('createCopies', String(createCopies))
  return request('/api/v1/library/books/import', {
    method: 'POST',
    body: form,
  })
}

export function importBundledSampleCatalog() {
  return request('/api/v1/library/books/import/sample', { method: 'POST' })
}

export function getCatalogImportHistory() {
  return request('/api/v1/library/books/imports')
}

export async function importStudentRoster(file) {
  const form = new FormData()
  form.append('file', file)
  return request('/api/v1/library/students/import', {
    method: 'POST',
    body: form,
  })
}

export function getCatalogImport(importId) {
  return request(`/api/v1/library/books/imports/${encodeURIComponent(importId)}`)
}

export async function downloadCatalogImportErrors(importId) {
  const path = `/api/v1/library/books/imports/${encodeURIComponent(importId)}/errors`
  const send = () => fetchApi(apiUrl(path), {
    credentials: 'include',
    headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
  })
  let response = await send()
  if (response.status === 401 && await refreshSession()) response = await send()
  if (!response.ok) throw await responseError(response)
  return URL.createObjectURL(await response.blob())
}

export async function logout() {
  try {
    await request('/api/v1/auth/logout', { method: 'POST' })
  } finally {
    setAccessToken(null)
  }
}

export async function changePassword(currentPassword, newPassword) {
  await request('/api/v1/auth/change-password', {
    method: 'POST',
    body: JSON.stringify({ currentPassword, newPassword }),
  })
  setAccessToken(null)
}

export function getAttendanceStatus() {
  return request('/attendance/status')
}

export function getAttendanceEvents() {
  return request('/attendance/events?limit=20')
}

export function getAttendanceForecast() {
  return request('/api/v1/ai/forecast?metric=attendance&days=7')
}

export function getStudentRecommendations(studentId) {
  return request(`/api/v1/ai/recommendations/${encodeURIComponent(studentId)}`)
}

export function askLibraryAssistant(message, history) {
  return request('/api/v1/ai/assistant/chat', {
    method: 'POST',
    body: JSON.stringify({ message, history }),
  })
}

export function scanStudent(studentId) {
  return request('/attendance/scan', {
    method: 'POST',
    body: JSON.stringify({ student_id: studentId }),
  })
}

export function addStudent(student) {
  return request('/api/v1/library/students', {
    method: 'POST',
    body: JSON.stringify({
      studentId: student.id,
      name: student.name,
      mobile: student.mobile,
      email: student.email,
    }),
  })
}

export async function getStudentQrImage(studentId) {
  const path = `/api/v1/qr/students/${encodeURIComponent(studentId)}`
  let response = await fetchApi(apiUrl(path), {
    credentials: 'include',
    headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
  })
  if (response.status === 401 && await refreshSession()) {
    response = await fetchApi(apiUrl(path), {
      credentials: 'include',
      headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
    })
  }
  if (!response.ok) throw await responseError(response)
  return URL.createObjectURL(await response.blob())
}

export function resolveStudentQr(token) {
  return request('/api/v1/qr/resolve', {
    method: 'POST',
    body: JSON.stringify({ token }),
  })
}

export function resolveBookCopy(barcode) {
  return request('/api/v1/qr/books/resolve', {
    method: 'POST',
    body: JSON.stringify({ barcode }),
  })
}

export function issueBook(book) {
  return request('/api/v1/library/transactions/issue', {
    method: 'POST',
    body: JSON.stringify({
      bookId: book.bookId || undefined,
      copyBarcode: book.copyBarcode || undefined,
      studentId: book.studentId,
    }),
  })
}


export function getStudentReservations() {
  return request('/api/v1/library/reservations/mine')
}

export function createBookReservation(bookId) {
  return request(`/api/v1/library/books/${encodeURIComponent(bookId)}/reservations`, { method: 'POST' })
}

export function cancelBookReservation(reservationId) {
  return request(`/api/v1/library/reservations/${encodeURIComponent(reservationId)}`, { method: 'DELETE' })
}

export function getReservations() {
  return request('/api/v1/library/reservations')
}

export function searchOpenLibrary(query, page = 1, limit = 10) {
  const params = new URLSearchParams({ q: query, page: String(page), limit: String(limit) })
  return request(`/api/v1/library/books/open-library/search?${params}`)
}

export function importOpenLibraryBooks(books) {
  return request('/api/v1/library/books/open-library/import', {
    method: 'POST',
    body: JSON.stringify({ books }),
  })
}

export function getBookCopies(bookId) {
  return request(`/api/v1/library/books/${encodeURIComponent(bookId)}/copies`)
}

export function addBookCopies(bookId, count) {
  return request(`/api/v1/library/books/${encodeURIComponent(bookId)}/copies`, {
    method: 'POST',
    body: JSON.stringify({ count: Number(count) }),
  })
}

export async function downloadBookQrLabels(bookId, limit = 300) {
  const response = await fetchApi(apiUrl('/api/v1/qr/books/labels.pdf'), {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    body: JSON.stringify({ bookId, limit }),
  })
  if (response.status === 401 && await refreshSession()) {
    return downloadBookQrLabels(bookId, limit)
  }
  if (!response.ok) throw await responseError(response)
  return URL.createObjectURL(await response.blob())
}

export function getStudentBooks() {
  return request('/api/v1/library/books?limit=100')
}

export function getBooks({ search = '', category = '', sort = 'title_asc', page = 1, limit = 12 } = {}) {
  const query = new URLSearchParams({ search, category, sort, page: String(page), limit: String(limit) })
  return request(`/api/v1/library/books?${query}`)
}

export function getBookCategories() {
  return request('/api/v1/library/books/categories')
}

export function getStaffTransactions() {
  return request('/api/v1/library/transactions?status=active&limit=100')
}

export function createBook(book) {
  return request('/api/v1/library/books', {
    method: 'POST',
    body: JSON.stringify({ ...book, copies: Number(book.copies) }),
  })
}

export function returnBook(transactionId) {
  return request(`/api/v1/library/transactions/${encodeURIComponent(transactionId)}/return`, {
    method: 'POST',
  })
}

export function getStudentLoans() {
  return request('/api/v1/library/transactions?status=active&limit=100')
}
