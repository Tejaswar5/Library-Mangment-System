# LibraCore live E2E fixes

This update addresses the local Playwright failures observed in the live MongoDB run:

1. The circulation Book ID field is selected by its unique `#book-id` ID; the previous `getByLabel('Book ID')` matched multiple inventory/QR forms.
2. The public mobile navigation keeps the Sign in action visible at narrow widths, enabling mobile users and mobile E2E tests to authenticate.
3. Catalogue cards distinguish zero available copies from zero registered physical copies. Reserved and borrowed copies are now described accurately.
4. Vitest is configured to run only `src/**/*.test.js` and `src/**/*.test.jsx`, with Testing Library cleanup after each test.
5. Playwright starts its own Vite server instead of attaching to a possibly stale frontend instance.

Run `npm test`, `npm run lint`, `npm run build`, then `npx playwright test`. For database-backed tests, start from the project root and run `scripts/run-live-e2e.ps1`; it seeds only a disposable MongoDB database whose name ends in `_e2e`.
