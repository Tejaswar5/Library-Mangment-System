# LibraCore implementation and verification status

This package includes the previously delivered LibraCore source plus corrections for the three failures in the user's local verification output.

## Corrected tests
- Recommendation fixtures now create registered available physical `BookCopy` records; an unavailable candidate is represented by a borrowed copy.
- CSV import tests assert the intended language-field contract: normalized `language` (`en`) and reader-facing `displayLanguage` (`English`).
- The 100,000-row import test uses the same language-field contract.

## Verification evidence
- User's uploaded local run installed backend and frontend dependencies and reported zero npm audit vulnerabilities for both installs.
- User's backend `npm run check` passed.
- User's test run showed 26 passing tests and 3 failing assertions before these test-fixture/expectation corrections.
- The two corrected test files pass Node syntax checks in the packaging environment.
- A live MongoDB instance was not available in the packaging environment, so the database-backed test suite and 100K import test were not rerun here.

## Run locally
From the project root in PowerShell:

```powershell
.\scripts\verify-local.ps1
```

To include the 100K CSV import stress test:

```powershell
.\scripts\verify-local.ps1 -Run100KImport
```

To include the separate live browser/API workflow:

```powershell
.\scripts\verify-local.ps1 -RunLiveE2E
```

Use only a disposable MongoDB database whose name ends in `_test`, `_ci`, or `_e2e`. The test setup drops its test database.
