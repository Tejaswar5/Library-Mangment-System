// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App.jsx'
import BookCatalogue from './components/BookCatalogue.jsx'
import { getBookCategories, getBooks } from './api'

vi.mock('./api', () => ({
  addStudent: vi.fn(),
  askLibraryAssistant: vi.fn(),
  addBookCopies: vi.fn(),
  changePassword: vi.fn(),
  createBook: vi.fn(),
  createBookReservation: vi.fn(),
  cancelBookReservation: vi.fn(),
  downloadBookQrLabels: vi.fn(),
  getBookCopies: vi.fn(),
  getReservations: vi.fn(),
  getStudentReservations: vi.fn(),
  importOpenLibraryBooks: vi.fn(),
  searchOpenLibrary: vi.fn(),
  getStaffTransactions: vi.fn(),
  getStudentBooks: vi.fn(),
  getStudentLoans: vi.fn(),
  getStudentQrImage: vi.fn(),
  getStudentRecommendations: vi.fn(),
  getBookCategories: vi.fn(),
  getBooks: vi.fn(),
  getAttendanceForecast: vi.fn(),
  getAttendanceEvents: vi.fn(),
  getAttendanceStatus: vi.fn(),
  getCatalogImport: vi.fn(),
  getCatalogImportHistory: vi.fn(),
  downloadCatalogImportErrors: vi.fn(),
  issueBook: vi.fn(),
  importCatalog: vi.fn(),
  importStudentRoster: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  registerStudent: vi.fn(),
  resolveStudentQr: vi.fn(),
  returnBook: vi.fn(),
  restoreSession: vi.fn().mockResolvedValue(null),
  scanStudent: vi.fn(),
}))

describe('public account experience', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getBookCategories.mockResolvedValue({ data: ['Fiction'] })
    getBooks.mockResolvedValue({
      data: [{
        bookId: 'REF-SYNTHETIC-001',
        title: 'The Sample Catalogue',
        author: 'A. Reader',
        category: 'Fiction',
        publisher: 'Sample Press',
        publishedYear: 2024,
        stock: 0,
        activeLoans: 0,
        catalogRecordType: 'SYNTHETIC_TEST_DATA',
        coverUrl: 'https://images.example.test/generic-cover.jpg',
      }],
      pagination: { page: 1, pages: 1, total: 1 },
    })
  })

  it('shows the public landing page and opens student registration', async () => {
    render(<App />)
    expect(await screen.findByRole('heading', { name: /brighter chapter starts/i })).toBeTruthy()
    expect(await screen.findByRole('heading', { name: /explore the live book catalogue/i })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Create your account' }))

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Create your account' })).toBeTruthy()
    })
    expect(screen.getByLabelText('Student ID')).toBeTruthy()
    expect(screen.getByLabelText('Confirm password')).toBeTruthy()
  })

  it('links public navigation to real sections and supports keyboard dismissal on mobile', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: /brighter chapter starts/i })
    const navigation = screen.getByRole('navigation', { name: 'Primary navigation' })
    const homeLink = within(navigation).getByRole('link', { name: 'Home' })
    const servicesLink = within(navigation).getByRole('link', { name: 'Library services' })
    const catalogueLink = within(navigation).getByRole('link', { name: 'Catalogue' })

    expect(homeLink.getAttribute('href')).toBe('#top')
    expect(servicesLink.getAttribute('href')).toBe('#collections')
    expect(catalogueLink.getAttribute('href')).toBe('#catalog')
    expect(document.querySelector('#top')).not.toBeNull()
    expect(document.querySelector('#collections')).not.toBeNull()
    expect(document.querySelector('#catalog')).not.toBeNull()

    const toggle = within(navigation).getByRole('button', { name: 'Open library navigation' })
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(toggle)
    fireEvent.click(catalogueLink)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
  })
})

describe('catalogue discovery', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getBookCategories.mockResolvedValue({ data: ['Fiction'] })
    getBooks.mockResolvedValue({
      data: [{
        bookId: 'REF-SYNTHETIC-001',
        title: 'The Sample Catalogue',
        author: 'A. Reader',
        category: 'Fiction',
        publisher: 'Sample Press',
        publishedYear: 2024,
        stock: 0,
        activeLoans: 0,
        catalogRecordType: 'SYNTHETIC_TEST_DATA',
        coverUrl: 'https://images.example.test/generic-cover.jpg',
      }],
      pagination: { page: 1, pages: 1, total: 1 },
    })
  })

  it('explains how to populate an empty library catalogue', async () => {
    getBooks.mockResolvedValueOnce({ data: [], pagination: { page: 1, pages: 1, total: 0 } })
    render(<BookCatalogue />)
    expect(await screen.findByText(/no books have been imported yet/i)).toBeTruthy()
    expect(screen.getByText(/Discover genuine books or Catalogue CSV import/i)).toBeTruthy()
  })

  it('filters a paginated catalogue and labels synthetic images as illustrative', async () => {
    render(<BookCatalogue />)
    await screen.findByRole('button', { name: /the sample catalogue/i })
    expect(screen.getByAltText('Illustrative image for The Sample Catalogue')).toBeTruthy()
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by category' }), { target: { value: 'Fiction' } })
    await waitFor(() => {
      expect(getBooks).toHaveBeenLastCalledWith({
        search: '',
        category: 'Fiction',
        sort: 'title_asc',
        page: 1,
        limit: 12,
      })
    })

    fireEvent.click(await screen.findByRole('button', { name: /the sample catalogue/i }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.getByText(/not verified as belonging to this title/i)).toBeTruthy()
  })
})
