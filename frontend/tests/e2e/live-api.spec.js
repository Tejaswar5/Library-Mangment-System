import { test, expect } from '@playwright/test'

// This suite needs the disposable MongoDB fixture and live API started by CI or run-live-e2e.ps1.
test.skip(process.env.LIVE_API_E2E !== 'true', 'Live MongoDB browser tests are enabled only in the integration workflow.')

const studentEmail = 'libracore-e2e-student@example.test'
const librarianEmail = 'libracore-e2e-librarian@example.test'
const testPassword = 'E2e-LibraCore-Test-Password-2026!'
const bookId = 'E2E-LIVE-CATALOGUE-001'

async function openSignIn(page) {
  await page.goto('/')
  const navigation = page.getByRole('navigation', { name: 'Primary navigation' })
  const toggle = navigation.getByRole('button', { name: 'Open library navigation' })
  if (await toggle.isVisible()) await toggle.click()
  const myPass = navigation.getByRole('button', { name: 'My Pass' })
  await expect(myPass).toBeVisible()
  await myPass.click()
}

async function findLiveTestBook(page) {
  await page.getByRole('searchbox', { name: 'Search title, author or ISBN' }).fill('LibraCore Live MongoDB Test Book')
  const book = page.getByRole('button', { name: /LibraCore Live MongoDB Test Book/i })
  await expect(book).toBeVisible()
  return book
}

test('browser displays a live MongoDB-backed book and its physical-copy availability', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Explore the live book catalogue' })).toBeVisible()

  const book = await findLiveTestBook(page)
  await expect(book).toContainText('1 available')
  await book.click()

  const details = page.getByRole('dialog')
  await expect(details).toContainText('Integration Test Author')
  await expect(details).toContainText('1 of 1')
})


test('student reserves a real copy, librarian issues it, and the return restores availability', async ({ page }) => {
  await openSignIn(page)
  await page.getByLabel('Email').fill(studentEmail)
  await page.getByLabel('Password').fill(testPassword)
  await page.getByRole('button', { name: 'Sign in' }).click()

  await expect(page.getByRole('heading', { name: /welcome, libracore-e2e-student/i })).toBeVisible()
  await expect(page.locator('.student-header')).toHaveCSS('position', 'sticky')
  await page.getByRole('link', { name: 'Catalogue' }).click()

  const book = await findLiveTestBook(page)
  await expect(book).toContainText('1 available')
  await book.click()
  const details = page.getByRole('dialog')
  await details.getByRole('button', { name: 'Reserve / join waitlist' }).click()
  await expect(details).toContainText('A copy is ready for collection.')
  await page.getByRole('button', { name: 'Sign out' }).click()

  await openSignIn(page)
  await page.getByLabel('Email').fill(librarianEmail)
  await page.getByLabel('Password').fill(testPassword)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { name: 'Circulation workspace' })).toBeVisible()
  await expect(page.locator('.topbar')).toHaveCSS('position', 'sticky')

  await page.locator('#book-id').fill(bookId)
  await page.locator('#issue-student-id').fill('E2E-STUDENT-001')
  await page.getByRole('button', { name: 'Record book issue' }).click()
  await expect(page.getByRole('status')).toContainText(/Book issue recorded/)

  const activeBorrowings = page.locator('#transactions')
  await expect(activeBorrowings).toContainText('LibraCore Browser Test Student')
  await activeBorrowings.getByRole('button', { name: 'Return' }).click()
  await expect(page.getByRole('status')).toContainText('Book returned successfully.')

  const catalogueResponse = await page.request.get('http://127.0.0.1:8000/api/v1/library/books?search=LibraCore%20Live%20MongoDB')
  expect(catalogueResponse.ok()).toBeTruthy()
  const catalogue = await catalogueResponse.json()
  expect(catalogue.data[0].availableCopies).toBe(1)
  expect(catalogue.data[0].borrowedCopies).toBe(0)
})
