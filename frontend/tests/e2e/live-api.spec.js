
import { test, expect } from '@playwright/test'

// This suite requires the disposable MongoDB fixture and live API
// started by CI or scripts/run-live-e2e.ps1.
test.skip(
  process.env.LIVE_API_E2E !== 'true',
  'Live MongoDB browser tests are enabled only in the integration workflow.'
)

const studentEmail = 'libracore-e2e-student@example.test'
const librarianEmail = 'libracore-e2e-librarian@example.test'
const testPassword = 'E2e-LibraCore-Test-Password-2026!'
const bookId = 'E2E-LIVE-CATALOGUE-001'

const publicHeading = 'Explore the live book catalogue'

// --------------------------------------------------
// Open the sign-in screen reliably on desktop and mobile
// --------------------------------------------------

async function openSignIn(page) {
  const landingHeading = page.getByRole('heading', {
    name: publicHeading,
  })

  // Reuse the public page if logout has already returned there.
  // Otherwise, navigate to the application homepage.
  if (!(await landingHeading.isVisible())) {
    await page.goto('/')
  }

  await expect(landingHeading).toBeVisible()

  const navigation = page.getByRole('navigation', {
    name: 'Primary navigation',
  })

  await expect(navigation).toBeVisible()

  // On mobile, the navigation is collapsed initially.
  // This is the same accessible control used by library.spec.js.
  const openMenuButton = navigation.getByRole('button', {
    name: 'Open library navigation',
  })

  if (await openMenuButton.isVisible()) {
    await openMenuButton.click()

    // Wait for React to finish opening the mobile menu.
    await expect(
      navigation.locator('.lc-nav-menu')
    ).toHaveClass(/is-open/)
  }

  // On desktop, My Pass is already visible.
  // On mobile, it becomes visible after the menu opens.
  const myPass = navigation.getByRole('button', {
    name: 'My Pass',
  })

  await expect(myPass).toBeVisible()
  await myPass.click()

  await expect(
    page.getByRole('heading', { name: 'Sign in' })
  ).toBeVisible()
}

// --------------------------------------------------
// Wait for logout before switching user accounts
// --------------------------------------------------

async function signOutAndWaitForPublicPage(page) {
  const logoutResponsePromise = page.waitForResponse(
    (response) => {
      const url = new URL(response.url())

      return (
        url.pathname === '/api/v1/auth/logout' &&
        response.request().method() === 'POST'
      )
    }
  )

  await page.getByRole('button', {
    name: 'Sign out',
  }).click()

  const logoutResponse = await logoutResponsePromise

  // The backend logout endpoint returns HTTP 204.
  expect(logoutResponse.status()).toBe(204)

  // Wait until React has returned to the public landing page.
  await expect(
    page.getByRole('heading', { name: publicHeading })
  ).toBeVisible()
}

// --------------------------------------------------
// Find the real MongoDB test catalogue book
// --------------------------------------------------

async function findLiveTestBook(page) {
  const search = page.getByRole('searchbox', {
    name: 'Search title, author or ISBN',
  })

  await expect(search).toBeVisible()

  await search.fill('LibraCore Live MongoDB Test Book')

  const book = page.getByRole('button', {
    name: /LibraCore Live MongoDB Test Book/i,
  })

  await expect(book).toBeVisible()

  return book
}

// --------------------------------------------------
// Test 1: Public catalogue and physical-copy availability
// --------------------------------------------------

test(
  'browser displays a live MongoDB-backed book and its physical-copy availability',
  async ({ page }) => {
    await page.goto('/')

    await expect(
      page.getByRole('heading', {
        name: publicHeading,
      })
    ).toBeVisible()

    const book = await findLiveTestBook(page)

    await expect(book).toContainText('1 available')

    await book.click()

    const details = page.getByRole('dialog')

    await expect(details).toContainText(
      'Integration Test Author'
    )

    await expect(details).toContainText('1 of 1')
  }
)

// --------------------------------------------------
// Test 2: Student reservation, librarian issue and return
// --------------------------------------------------

test(
  'student reserves a real copy, librarian issues it, and the return restores availability',
  async ({ page }) => {
    // ----------------------------------------------
    // Student sign-in
    // ----------------------------------------------

    await openSignIn(page)

    await page.getByLabel('Email').fill(studentEmail)

    await page.getByLabel('Password').fill(testPassword)

    await page.getByRole('button', {
      name: 'Sign in',
    }).click()

    await expect(
      page.getByRole('heading', {
        name: /welcome, libracore-e2e-student/i,
      })
    ).toBeVisible()

    await expect(
      page.locator('.student-header')
    ).toHaveCSS('position', 'sticky')

    // ----------------------------------------------
    // Student reserves a physical book copy
    // ----------------------------------------------

    await page.getByRole('link', {
      name: 'Catalogue',
    }).click()

    const book = await findLiveTestBook(page)

    await expect(book).toContainText('1 available')

    await book.click()

    const details = page.getByRole('dialog')

    await details.getByRole('button', {
      name: 'Reserve / join waitlist',
    }).click()

    await expect(details).toContainText(
      'A copy is ready for collection.'
    )

    // ----------------------------------------------
    // Complete logout before switching accounts
    // ----------------------------------------------

    await signOutAndWaitForPublicPage(page)

    // ----------------------------------------------
    // Librarian sign-in
    // ----------------------------------------------

    await openSignIn(page)

    await page.getByLabel('Email').fill(librarianEmail)

    await page.getByLabel('Password').fill(testPassword)

    await page.getByRole('button', {
      name: 'Sign in',
    }).click()

    await expect(
      page.getByRole('heading', {
        name: 'Circulation workspace',
      })
    ).toBeVisible()

    await expect(
      page.locator('.topbar')
    ).toHaveCSS('position', 'sticky')

    // ----------------------------------------------
    // Librarian issues the physical book copy
    // ----------------------------------------------

    await page.locator('#book-id').fill(bookId)

    await page.locator('#issue-student-id').fill(
      'E2E-STUDENT-001'
    )

    await page.getByRole('button', {
      name: 'Record book issue',
    }).click()

    await expect(
      page.getByRole('status')
    ).toContainText(/Book issue recorded/)

    // ----------------------------------------------
    // Verify active borrowing
    // ----------------------------------------------

    const activeBorrowings = page.locator('#transactions')

    await expect(activeBorrowings).toContainText(
      'LibraCore Browser Test Student'
    )

    // ----------------------------------------------
    // Return the book
    // ----------------------------------------------

    await activeBorrowings.getByRole('button', {
      name: 'Return',
    }).click()

    await expect(
      page.getByRole('status')
    ).toContainText('Book returned successfully.')

    // ----------------------------------------------
    // Verify MongoDB-backed catalogue availability
    // ----------------------------------------------

    const catalogueResponse = await page.request.get(
      'http://127.0.0.1:8000/api/v1/library/books?search=LibraCore%20Live%20MongoDB'
    )

    expect(catalogueResponse.ok()).toBeTruthy()

    const catalogue = await catalogueResponse.json()

    expect(Array.isArray(catalogue.data)).toBe(true)

    const returnedBook = catalogue.data.find(
      (item) => item.bookId === bookId
    )

    expect(returnedBook).toBeDefined()
    expect(returnedBook.availableCopies).toBe(1)
    expect(returnedBook.borrowedCopies).toBe(0)
  }
)
