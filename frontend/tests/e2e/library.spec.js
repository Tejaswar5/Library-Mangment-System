import { test, expect } from '@playwright/test'

async function mockPublicApi(page) {
  await page.route('**/api/v1/auth/refresh', (route) => route.fulfill({
    status: 401,
    contentType: 'application/json',
    body: JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'Sign in required.' } }),
  }))
  await page.route('**/api/v1/library/books/categories', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ data: ['Fiction', 'Technology'] }),
  }))
  await page.route('**/api/v1/library/books?*', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      data: [{
        bookId: 'E2E-BOOK-001',
        title: 'The Example Library Book',
        author: 'A. Test Author',
        category: 'Fiction',
        publisher: 'Test Press',
        publishedYear: 2025,
        isbn: '9780000000002',
        stock: 2,
        activeLoans: 0,
        physicalCopies: 2,
        availableCopies: 2,
        coverUrl: '',
      }],
      pagination: { page: 1, pages: 1, total: 1 },
    }),
  }))
}

test.beforeEach(async ({ page }) => {
  await mockPublicApi(page)
})

test('public catalogue displays a book and opens its metadata panel', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Explore the live book catalogue' })).toBeVisible()
  const book = page.getByRole('button', { name: /the example library book/i })
  await expect(book).toBeVisible()
  await book.click()
  await expect(page.getByRole('dialog')).toContainText('A. Test Author')
  await expect(page.getByRole('dialog')).toContainText('Available copies')
})

test('catalogue search and category controls stay usable at desktop and mobile widths', async ({ page }) => {
  await page.goto('/')
  const search = page.getByRole('searchbox', { name: 'Search title, author or ISBN' })
  await expect(search).toBeVisible()
  await search.fill('Example')
  await expect(page.getByRole('button', { name: /the example library book/i })).toBeVisible()
  await expect(page.getByRole('combobox', { name: 'Filter by category' })).toBeVisible()
})


test('public top navigation remains visible while browsing the long landing page', async ({ page }) => {
  await page.goto('/')
  const navigation = page.getByRole('navigation', { name: 'Primary navigation' })
  await expect(navigation).toBeVisible()
  await expect(navigation).toHaveCSS('position', 'sticky')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  await expect.poll(async () => navigation.evaluate((element) => Math.round(element.getBoundingClientRect().top))).toBe(0)
})

test('public navigation links to library sections and collapses accessibly on mobile', async ({ page }) => {
  await page.goto('/')
  const navigation = page.getByRole('navigation', { name: 'Primary navigation' })
  const toggle = navigation.locator('.lc-nav-toggle')
  const servicesLink = navigation.locator('.lc-nav-links a[href="#collections"]')

  await expect(servicesLink).toHaveAttribute('href', '#collections')
  await expect(navigation.locator('.lc-nav-links a[href="#catalog"]')).toHaveAttribute('href', '#catalog')

  if (page.viewportSize().width <= 860) {
    await expect(toggle).toBeVisible()
    await expect(toggle).toHaveAccessibleName('Open library navigation')
    await expect(servicesLink).not.toBeVisible()
    await toggle.click()
    await expect(servicesLink).toBeVisible()
  } else {
    await expect(toggle).not.toBeVisible()
    await expect(servicesLink).toBeVisible()
  }

  await servicesLink.click()
  if (page.viewportSize().width <= 860) {
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  }
  await expect(page.locator('#collections')).toBeInViewport()
})

test('My Pass remains reachable from the expanded mobile navigation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')

  const navigation = page.getByRole('navigation', { name: 'Primary navigation' })
  const toggle = navigation.getByRole('button', { name: 'Open library navigation' })
  await toggle.click()

  const myPass = navigation.getByRole('button', { name: 'My Pass' })
  await expect(myPass).toBeVisible()
  await myPass.click()
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
})
