# LibraCore

Library management app with a React interface and a Node.js/Express API backed
by MongoDB. The API preserves the paths and response fields used by the React
client.

## Run the MERN app

Install and start MongoDB locally, then configure the backend:

```powershell
Copy-Item .\backend\.env.example .\backend\.env
Set-Location .\backend
npm install
npm run dev
```

In another terminal:

```powershell
Set-Location .\frontend
npm install
npm run dev
```

The backend listens on port 8000 by default. Configure `MONGODB_URI`,
`JWT_ACCESS_SECRET`, `QR_ENCRYPTION_KEY`, `LIBRARY_CAPACITY`, `TIME_ZONE`, and
`CORS_ORIGINS` in `backend/.env` as needed. Generate persistent secrets with
`node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`
and keep them out of source control. The QR encryption key must remain stable
because it is used to retrieve existing student QR credentials.

Create the initial administrator through the one-time setup script. Set
`BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD` in the backend
environment, run `npm run bootstrap:admin` from `backend`, then remove those
bootstrap values. The script refuses to overwrite an existing account.
The Vite development server proxies API requests to port 8000. Set
`API_PROXY_TARGET` in `frontend/.env.local` to override it. For a deployed frontend, set
`VITE_API_BASE_URL` to the API's public origin.
If sign-in or registration displays a server-connection message, keep MongoDB
running and start the backend in its own terminal with `npm run dev` from
`backend`; the frontend alone cannot authenticate accounts.

The landing page uses a sticky light-colour top navigation bar. Administrator,
librarian and student workspaces also have a sticky top header and a horizontally
scrollable section navigation bar with the current section highlighted. The
workspace navigation adapts to the signed-in role and remains usable on mobile.
The full-screen landing and account pages use locally bundled library photos
in `frontend/public/images`, so those pages do not depend on an external image
host. CSS adds subtle floating-book and 3D card effects with reduced-motion
support. The photos are sourced from Unsplash under its free-to-use license:
[modern reading area](https://unsplash.com/photos/books-on-shelves-in-a-modern-library-reading-area-kmVR1xWdSxs)
and [library interior](https://unsplash.com/photos/modern-library-interior-with-floor-to-ceiling-bookshelves-TQ8ICns1tgE).

To copy records from either existing SQLite database into MongoDB, stop the API
and run from `backend`:

```powershell
npm run import:sqlite -- ..\library_django.sqlite3
```

Pass `..\library.db` to import the older FastAPI database instead. The importer
can be rerun safely; it updates records by their original IDs. Naive SQLite
timestamps are interpreted using `SQLITE_TIME_ZONE_OFFSET` (default `+05:30`).

The API currently provides:

- `POST /api/v1/auth/register` (public student registration against a pre-verified roster identity)
- `POST /api/v1/auth/login`
- `POST /api/v1/auth/refresh`
- `POST /api/v1/auth/logout`
- `GET /api/v1/auth/me`
- `POST /api/v1/auth/change-password`
- `POST /api/v1/auth/users` (administrator only)
- `POST /students/add`
- `POST /attendance/scan` (also available at `/attendance/mark`)
- `GET /attendance/qr/{student_id}` (PNG containing an opaque credential)
- `GET /api/v1/qr/students/{student_id}` (same credential, versioned route)
- `POST /api/v1/qr/resolve` (administrator/librarian only)
- `POST /api/v1/qr/books/resolve` (administrator/librarian only; resolves a physical-copy barcode)
- `GET /api/v1/qr/books/{barcode}` (administrator/librarian only; copy QR image)
- `POST /api/v1/qr/books/{barcode}/regenerate` (administrator only; revokes the prior copy barcode)
- `POST /api/v1/qr/students/{student_id}/regenerate` (administrator only)
- `GET /api/v1/library/books?search=&page=1&limit=20`
- `POST /api/v1/library/books` (administrator/librarian; creates physical copies)
- `POST /api/v1/library/books/import` (administrator only; streamed metadata import, does not create physical copies)
- `GET /api/v1/library/books/imports` (administrator only; recent import jobs)
- `GET /api/v1/library/books/imports/{import_id}` (administrator only; import progress)
- `GET /api/v1/library/books/imports/{import_id}/errors` (administrator only; downloadable CSV row errors)
- `POST /api/v1/library/books/{book_id}/copies`
- `GET /api/v1/library/students?search=&page=1&limit=20`
- `POST /api/v1/library/students` (administrator only)
- `POST /api/v1/library/students/import` (administrator only; CSV student roster import)
- `POST /api/v1/library/transactions/issue` (administrator/librarian)
- `POST /api/v1/library/transactions/{transaction_id}/return` (administrator/librarian)
- `GET /api/v1/library/transactions` (students can only see their own)
- `GET /api/v1/library/fines` (students can only see their own)
- `POST /api/v1/library/fines/{fine_id}/payments` (administrator/librarian)
- `GET /attendance/status`
- `GET /attendance/events?limit=100`
- `POST /books/issue`
- `GET /api/v1/ai/forecast?metric=attendance&days=7`
- `GET /api/v1/ai/recommendations/{student_id}`
- `POST /api/v1/ai/assistant/chat` (authenticated, role-scoped library assistant)
- `GET /ai/predict` (compatibility route, now data-backed)

Authentication uses short-lived access tokens and rotating HttpOnly refresh
cookies. Create the first administrator through a controlled deployment/setup
process; public administrator registration is not exposed. The legacy
add-student and book-issue endpoints accept JSON request bodies or query
parameters for compatibility with the existing React client. Student QR images
contain random, revocable credentials rather than student IDs. Store a stable
`QR_ENCRYPTION_KEY` in deployment secrets; development can use an ephemeral key.
Book records must exist in MongoDB before they can be issued.
For public student registration, an administrator must first create a roster
record with the student's student ID and email. The registration form must
match both values; an unverified student ID or mismatched email is rejected.
Students can be added in the admin workspace or imported from a CSV with
`student_id,name,email` columns (optional `mobile,department,course,year`).
Roster imports validate duplicate IDs and emails and never create user accounts.
Student account creation and QR issuance use MongoDB
transactions on replica sets/mongos. On standalone MongoDB, the same operation
uses explicit cleanup if a later account-creation step fails because standalone
servers do not support transactions.
Forecasts use a linear regression over actual MongoDB attendance or issue
history, and return an insufficient-data response until there is enough history.
Recommendations rank in-stock titles using borrowing history and aggregate
popularity; they do not call an external AI provider.

The SQLite database files are retained as backups after migration.

### CSV metadata imports

The supplied synthetic dataset is at
`backend/data/libracore_100000_books_synthetic.csv` (100,000 rows). It is test
catalogue metadata: its ISBN-like values and generic image URLs are not verified
ISBNs or individual book covers.

Administrators can upload a CSV in the staff dashboard's **Catalogue import**
panel. Select the file, check the first ten rows and column validation, then
confirm the import. The panel shows progress, imported/skipped/failed counts,
the administrator and timestamp in import history, and a downloadable error
report when rows fail or are skipped. The backend enforces administrator
authorization independently of the UI.

For a quick catalogue demo, the same panel also has **Import included
100,000-row sample**. It imports the bundled synthetic CSV as metadata only,
with physical-copy creation disabled. This makes sample titles appear in the
public catalogue after the job completes, but the generated titles, ISBN-like
values and generic images must remain labelled as test data.

The importer accepts UTF-8 CSV files up to 256 MB. It streams the temporary
upload twice (to count records and then import them), parses records with
bounded memory, and writes configurable batches. Defaults are 500 book rows
per batch and 1,000 physical-copy operations per batch; set
`CATALOG_IMPORT_BATCH_SIZE` (1–2,000) and `CATALOG_COPY_BATCH_SIZE` (1–5,000)
in `backend/.env` to tune these limits. Uploads are limited to five per
administrator IP per hour.

The required CSV header is `title` (the alias `book_title` is also accepted).
Other recognized columns are `author`, `isbn`, `category` (or `subject`),
`publisher`, `publishedYear` (or `published_year`/`year`), `language`,
`description`, `stock` (or `copies`), `imageUrl` (or `image_url`/`coverUrl`),
and `recordType` (or `record_type`). Whitespace is trimmed; missing optional
metadata is stored blank, category defaults to `Reference`, and missing stock
defaults to zero. Title, metadata lengths, numeric stock/year ranges, and
image URLs are validated. Image URLs must be HTTP(S), cannot include embedded
credentials, and are saved in the existing `Book.coverUrl` field; images are
not downloaded during import.

Catalogue stock is stored separately as `catalogStock`. By default, CSV stock
does **not** create circulating inventory: `Book.stock` remains zero and no
`BookCopy` records are created. Only real, registered `BookCopy` records can
be issued. An administrator may explicitly select **Create physical copies**
after reviewing the confirmation warning; deterministic copy identifiers make
retries safe. Copies are only created for catalogue records managed by this
importer, and a retry can safely finish any missing copies.

Stable source identifiers and normalized ISBN values prevent duplicates.
Duplicate rows within a file are skipped; existing catalogue records are
retained and never overwritten by a CSV retry. Failed and skipped rows are
reported with their source row number and reason. Error reports escape
spreadsheet formulas to reduce CSV injection risk. A failed job retains its
status and failure reason in import history; correct the source data and retry
the upload. Imports are asynchronous, so leave the browser open to follow the
live progress (the job remains in history if you navigate away).

Start MongoDB and the backend using the setup commands above before uploading.
For routine backend checks/tests run `npm run check` and `npm test` from
`backend`. The large-file integration test is opt-in and uses the isolated
`libracore_test` database:

```powershell
npm run test:catalog100k
```

Set `MONGODB_TEST_URI` only to a disposable test database if you need a
different test connection. Do not configure it to point at production. The
100,000-row test imports metadata only and verifies that no physical copies
were created; it does not import data into your normal development or
production database.

### Frontend checks

Run the frontend lint, unit test and production build from `frontend`:

```powershell
npm run lint
npm test
npm run build
```

The browser suite includes mocked UI tests and a live API/MongoDB workflow that
checks a public catalogue record, student reservation, librarian issue, return
and restored availability in both desktop and mobile Chromium projects. For a
local live run, use the guarded PowerShell runner from the project root:

```powershell
.\scripts\run-live-e2e.ps1
```

## Jira planning guide

Jira can be used to plan and track future LibraCore improvements. This guide is
a suggested setup; it does not mean Jira was used during the original project
work or that the proposed follow-up items are already complete. Create the
project and issues in your Jira site; issue keys below are examples, since Jira
assigns the actual keys when issues are created.

### Create the project

1. Sign in to [Jira](https://www.atlassian.com/software/jira).
2. Create a **Scrum** project named **Library Management System**. A
   **team-managed** project is a simple choice for an individual or small team.
3. If available, use `LMS` as the project key, then open the project **Backlog**.
   The project key and issue numbers are controlled by Jira.

### Add epics and stories

Create these epics as larger areas of work:

- `LMS-EPIC-1: Registration`
- `LMS-EPIC-2: Book Catalog`
- `LMS-EPIC-3: Book Transactions`
- `LMS-EPIC-4: Quality and Release`

Add these example stories to the backlog and associate them with the relevant
epic. Treat them as review and verification work where the feature already
exists; create implementation work only for a gap confirmed during review.

| Example key | User story | Epic |
| --- | --- | --- |
| LMS-1 | As a library user, I want to register so that I can use the system. | Registration |
| LMS-2 | As a user, I want to view the book catalog so that I can find books. | Book Catalog |
| LMS-3 | As a user, I want to search for a book by title so that I can locate it quickly. | Book Catalog |
| LMS-4 | As a library user, I want to record a book transaction so that borrowing activity is tracked. | Book Transactions |
| LMS-5 | As a developer, I want automated tests so that changes do not break existing functionality. | Quality and Release |

### Acceptance criteria and tasks

For **LMS-2: View Book Catalog**, use criteria that match the current API:

- `GET /api/v1/library/books` returns active catalogue entries and pagination
  metadata.
- Entries include supported book fields and physical-copy counts, including
  `availableCopies`.
- Invalid pagination, search, category, or sort parameters return an
  appropriate client error.
- Tests cover the catalogue response and invalid-request behavior.
- Returned copy-availability counts agree with the corresponding database
  records.

Possible tasks under this story are to review the existing catalogue endpoint,
verify or update retrieval behavior, check request validation and error
responses, add or run relevant API tests, and update this documentation if the
API contract changes. The implementation is in
`backend/routes/library.js`; use the project check and test commands above and
the live end-to-end workflow when appropriate.

Assign tasks to yourself if working solo. Use story points or hours only if
they help your planning. Keep issue acceptance criteria current with the
application; do not mark planned behavior as implemented.

### Suggested future sprint outline

These are optional planning examples, not a record of completed work. Adjust
them after reviewing the backlog and avoid scheduling existing functionality
as new implementation.

**Sprint 1 — Core API and data validation** (for example, two weeks)

- Review registration and catalogue behavior against their API contracts.
- Identify and implement any confirmed input-validation or error-handling gaps.
- Verify database consistency and test the selected workflows.

**Sprint 2 — Transactions and quality** (for example, two weeks)

- Review book issue and return behavior and test valid, invalid, and boundary
  cases.
- Fix defects found during testing and run regression checks.
- Update documentation if behavior or setup instructions change.

**Sprint 3 — Portfolio readiness** (for example, two weeks)

- Review API documentation and setup instructions.
- Check GitHub Actions results and fix any remaining issues.
- Verify the project from a clean setup and add screenshots only if they are
  available and current.

In the Jira backlog, choose **Create sprint**, move in the selected issues, and
start the sprint only when ready. During development, move each issue through
**To Do**, **In Progress**, **In Review**, and **Done**; use **Done** only after
the acceptance criteria have been met. A branch such as
`LMS-2-catalog-validation` and a commit such as `LMS-2 Add catalog validation`
can help associate code changes with an issue. Jira/GitHub integration depends
on the configuration of your accounts.

At the end of a sprint, review which issues met their acceptance criteria,
return unfinished work to the backlog or a future sprint, and record
retrospective notes to guide the next sprint.

### Jira terminology

| Jira term | Meaning for LibraCore |
| --- | --- |
| Project | The overall Library Management System work |
| Epic | A larger feature area, such as Book Catalog |
| User story | A feature described from a user's point of view |
| Task | A specific piece of implementation, review, or testing work |
| Bug | A defect that needs investigation or fixing |
| Sprint | A fixed period of selected work, often one or two weeks |
| Backlog | The prioritized list of work not yet started |
| Board | A visual view of work by status |
| Acceptance criteria | Conditions that must be met before an issue is complete |

It refuses database names that do not end in `_e2e`, refuses to take over port
8000, seeds its own disposable student/librarian/book fixture, starts the API,
waits for `/health/ready`, runs Playwright, and shuts the API process down.
Never point E2E seeding at production. GitHub Actions also runs the browser
workflow against an isolated MongoDB 8 service.

## AI analytics and tests

The forecast and recommendation features use MongoDB data. The conversational
assistant is an optional OpenAI-compatible provider integration; configure
`OPENAI_API_KEY` and optionally `OPENAI_MODEL` in the backend environment. Keys
remain server-side. The assistant sends a small retrieved context to the
provider: matching catalogue metadata and real physical-copy availability;
for availability questions it lists only titles with an available registered
copy. Student prompts receive that student's own loan titles/due state and
fines, and recommendation prompts can include the history-based recommender.
Staff prompts receive aggregate circulation analytics and overdue item details
when requested. It does not expose another student's account records or perform
write operations. Without a configured key, the chat API explicitly returns
503; there is no mock response.

Run backend checks and the data-backed service tests from `backend`:

```powershell
npm run check
npm test
```

Tests use the separate `libracore_test` database by default. Override it with
`MONGODB_TEST_URI` if needed; do not point it at the production database.


## Library catalogue, borrowing and reservations

- The public landing page includes the live, read-only MongoDB catalogue. It
  supports search, category filtering, sorting, pagination and book details.
- Actual availability is computed from registered `BookCopy` records. A CSV
  `stock` value is catalogue metadata and is not proof that the library owns
  that many physical copies.
- Students can reserve an available title or join its FIFO waitlist. When a
  copy is registered or returned, the next active reservation can be promoted
  to a time-limited ready hold. The hold defaults to 48 hours and is configured
  with `RESERVATION_HOLD_HOURS`.
- Staff can see the reservation queue, issue the reserved copy to the matching
  student, and record returns. A physical copy cannot be issued twice because
  its status is atomically changed before the transaction is created.
- Staff can register real physical copies from the **Register physical copies**
  panel. A unique copy ID/barcode is created per copy. Do this only for copies
  that the library physically owns.
- The **Print QR label sheets** panel creates an A4 PDF with 24 labels per page
  (3 columns × 8 rows), up to 300 labels for one book at a time.

## Genuine book metadata and individual covers

The admin workspace includes **Discover genuine books**. Search a title, author
or subject, review the returned source records and select up to 20 per import.
The integration uses Open Library's Search API and stores the Open Library Work
ID, bibliographic metadata, source URL and available cover ID. Cover images are
referenced through the Covers API; some records do not have a cover image.

This is a human-initiated, low-volume lookup workflow. Open Library describes
its public APIs as human-centred discovery/lookup services, asks clients to
identify themselves with a User-Agent, and recommends data dumps or contacting
them for bulk catalog data. Do not run an unattended 100,000-record crawler or
use the Search API as a high-traffic production data backend. See
[Open Library API usage guidance](https://openlibrary.org/developers/api),
[Search API](https://openlibrary.org/dev/docs/api/search), and
[Covers API](https://openlibrary.org/dev/docs/api/covers).

The bundled `backend/data/libracore_100000_books_synthetic.csv` is retained for
load/performance testing. Its book titles, authors, ISBN-like identifiers and
category-based image URLs are generated test values, not 100,000 verified
published books or individual publisher covers. The importer flags rows that
carry `recordType=SYNTHETIC_TEST_DATA`; do not represent this dataset as a real
library collection. Import it with **Create physical copies from stock** left
unchecked. Then use Open Library discovery for genuine bibliographic records
and register only the physical copies your library actually has.

## AI library assistant

The authenticated **Library Assistant** uses the OpenAI Responses API. It
retrieves a small, role-scoped set of library records before asking the model to
answer. Student prompts receive only that student's borrowings/fines; staff
prompts receive aggregate library analytics. The assistant is read-only and
must not invent missing catalogue data or change circulation records.

1. Create an API key in your OpenAI API account.
2. Put it in `backend/.env` as `OPENAI_API_KEY=...` (never in a `VITE_` frontend
   variable, source file, screenshot or Git commit).
3. `OPENAI_MODEL` defaults to `gpt-6-luna`; change it only to a model enabled for
   the Responses API in your API account.
4. Restart the backend. Without a key, the assistant returns a clear 503
   configuration error rather than a fake answer.

The **Recommended for you** section is a separate, data-driven recommender
based on the student's borrowing history, category overlap, popularity and
currently available physical copies. It does not call the LLM for every card.
See the [OpenAI Responses API reference](https://developers.openai.com/api/reference/resources/responses/methods/create)
and [model list](https://developers.openai.com/api/docs/models/all).

## Local development setup (Windows PowerShell)

Extract the project, then copy the backend template and install dependencies:

```powershell
Copy-Item .\backend\.env.example .\backend\.env
Set-Location .\backend
npm ci
npm run dev
```

Open a second PowerShell window for the frontend:

```powershell
Set-Location "$env:USERPROFILE\Downloads\LibraCore_Complete\frontend"
Copy-Item .env.example .env
npm ci
npm run dev
```

For local MongoDB, keep `MONGODB_URI=mongodb://127.0.0.1:27017/libracore` in
`backend/.env`. Set a persistent `QR_ENCRYPTION_KEY` before using student QR
credentials; otherwise development creates an ephemeral key that will not be
able to decrypt existing QR credentials after a restart. Generate and store
secrets with Node (run from the backend directory):

```powershell
node -e "const c=require('crypto'); console.log('JWT_ACCESS_SECRET='+c.randomBytes(48).toString('base64')); console.log('QR_ENCRYPTION_KEY='+c.randomBytes(32).toString('base64'))"
```

Copy those values into `backend/.env`. Keep `.env` private and out of Git.
`frontend/.env` can keep `VITE_API_BASE_URL=` blank while the Vite proxy is in
use; set `API_PROXY_TARGET=http://127.0.0.1:8000` for local development.

## Production deployment with Docker Compose

The repository includes Dockerfiles, an Nginx static frontend/reverse proxy,
MongoDB health checks, backend liveness/readiness checks, JSON request logs,
container log rotation and a persistent MongoDB volume.

1. Install Docker Desktop / Docker Engine with the Compose plugin.
2. From the project root, initialise a production environment file. The helper
   creates random hex/base64 secrets and refuses to overwrite an existing `.env`:

```powershell
.\scripts\initialize-production-env.ps1
notepad .env
```

3. Add the OpenAI API key if you want the AI chat enabled. Review `WEB_PORT`,
   `CORS_ORIGINS`, `TIME_ZONE` and the library-specific settings. The MongoDB
   host port is bound to `127.0.0.1` only and defaults to 27018; it is not
   exposed to the public network.
4. Build and start the stack:

```powershell
docker compose up --build -d
docker compose ps
docker compose logs -f backend
```

5. Open `http://localhost:8080` (or your chosen `WEB_PORT`). Check
   `http://localhost:8080/health/live` and `/health/ready`. Readiness returns
   503 until the MongoDB connection is usable.

For a public HTTPS deployment, configure DNS so your domain points to the
server, set `DOMAIN` to that exact host in the root `.env`, and change
`CORS_ORIGINS` to the public site origin (for example
`https://library.example.com`). Open inbound TCP 80/443 and UDP 443 on the
server firewall, then start the included Caddy TLS reverse proxy profile:

```powershell
docker compose --profile public up --build -d
docker compose ps
docker compose logs -f caddy backend
```

Caddy obtains and renews HTTPS certificates for a correctly configured public
domain. Keep MongoDB bound to localhost/private networking; never expose
27017/27018 to the internet. Provision off-site encrypted backups and an
external alerting destination before production use. The operator must still
provide the domain, DNS, firewall rules, secret storage and external monitoring.

## MongoDB backup and restore

Install MongoDB Database Tools on the host so `mongodump` and `mongorestore`
are available. For the Docker Compose database, set `MONGODB_URI` in the
PowerShell session to the local-only MongoDB endpoint using the root username
and password from the root `.env`:

```powershell
$env:MONGODB_URI = "mongodb://libracore:YOUR_HEX_PASSWORD@127.0.0.1:27018/libracore?authSource=admin"
.\scripts\backup-mongodb.ps1
```

Backups are written to `backups/` as compressed archive files. Store copies in
an encrypted off-site location and regularly test recovery. To restore, use a
known-good archive and type the script's explicit confirmation phrase:

```powershell
.\scripts\restore-mongodb.ps1 -ArchivePath .\backups\libracore-YYYYMMDD-HHMMSS.archive.gz
```

Restore uses `--drop`, which replaces collections in the target database. Take
another backup and verify the connection string before confirming.


### One-command local verification

With MongoDB running and dependencies installed in both workspaces, run from the
project root in PowerShell:

```powershell
.\scripts\verify-local.ps1
```

To install dependencies and Chromium first:

```powershell
.\scripts\verify-local.ps1 -InstallDependencies
```

To opt in to the large 100,000-row import stress test against the disposable
`libracore_test` database:

```powershell
.\scripts\verify-local.ps1 -Run100KImport
```

For the live student-to-librarian workflow, run the guarded live E2E runner:

```powershell
.\scripts\run-live-e2e.ps1
```

The backend tests refuse to drop databases unless their names end in `_test`,
`_ci`, or `_e2e`. The live seed additionally requires `_e2e`. These guards are
safety checks, not a substitute for verifying the connection string yourself.

### Verify a MongoDB backup can be restored

After creating an archive with `backup-mongodb.ps1`, run this command against
the same MongoDB host. It restores into a new disposable database, verifies
that collections exist, and removes the temporary database after success:

```powershell
.\scripts\test-mongodb-restore.ps1 -ArchivePath .\backups\libracore-YYYYMMDD-HHMMSS.archive.gz
```

Install MongoDB Database Tools and `mongosh` first. Use `-KeepRestoredDatabase`
only when you need to inspect the restored copy manually.

## Verification and continuous integration

The GitHub Actions workflows run backend syntax checks and MongoDB-backed
tests, frontend lint/unit/build checks, Playwright desktop/mobile tests, a live
student-reservation-to-librarian-issue/return browser flow, and scheduled
CodeQL analysis for JavaScript/TypeScript. Dependabot checks npm and GitHub
Actions dependencies weekly. Run locally:

```powershell
# backend terminal (MongoDB must be running and MONGODB_TEST_URI must point to a disposable DB)
Set-Location .\backend
npm run check
npm test

# frontend terminal
Set-Location .\frontend
npm run lint
npm test
npm run build
npm run test:e2e
```

The dedicated 100K import test is opt-in (`npm run test:catalog100k`) and must
point at a disposable MongoDB database. The full MongoDB/E2E workflow must be
run on a host with dependencies and MongoDB available before calling a release
production-verified. This source package does not include credentials, a
running database, an OpenAI API key or a cloud deployment account.
