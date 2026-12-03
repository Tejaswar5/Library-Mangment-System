import { useCallback, useEffect, useRef, useState } from 'react'
import {
  downloadCatalogImportErrors,
  getCatalogImport,
  getCatalogImportHistory,
  importCatalog,
  importBundledSampleCatalog,
} from '../api'

const MAX_FILE_SIZE = 256 * 1024 * 1024

function parsePreview(text, maxRecords = 11) {
  const records = []
  let record = []
  let field = ''
  let quoted = false

  function finishRecord() {
    record.push(field)
    if (record.some((value) => value.trim())) records.push(record)
    record = []
    field = ''
  }

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        field += '"'
        index += 1
      } else if (character === '"') {
        quoted = false
      } else {
        field += character
      }
    } else if (character === '"' && !field) {
      quoted = true
    } else if (character === ',') {
      record.push(field)
      field = ''
    } else if (character === '\n' || character === '\r') {
      finishRecord()
      if (character === '\r' && text[index + 1] === '\n') index += 1
      if (records.length >= maxRecords) return records
    } else {
      field += character
    }
  }
  if (quoted) throw new Error('Could not preview the first rows because a quoted CSV field is incomplete.')
  if (field || record.length) finishRecord()
  return records.slice(0, maxRecords)
}

function normalizeHeader(value) {
  return String(value || '').replace(/^\ufeff/, '').trim().toLowerCase().replace(/[\s_-]/g, '')
}

function validatePreview(records) {
  if (!records.length) throw new Error('The selected CSV is empty.')
  const headers = records[0].map(normalizeHeader)
  const titleIndex = headers.findIndex((header) => ['title', 'booktitle'].includes(header))
  if (titleIndex < 0) throw new Error('Required column missing: title (or book_title).')
  const stockIndex = headers.findIndex((header) => ['stock', 'copies'].includes(header))
  const imageIndex = headers.findIndex((header) => ['imageurl', 'coverurl'].includes(header))
  const previewRows = records.slice(1, 11).map((cells, rowIndex) => {
    const row = Object.fromEntries(headers.map((header, index) => [header, (cells[index] || '').trim()]))
    const issues = []
    if (!(row.title || row.booktitle)) issues.push(`Row ${rowIndex + 2}: title is empty`)
    if (stockIndex >= 0 && row.stock !== undefined && row.stock !== '' && (!/^\d+$/.test(row.stock) || Number(row.stock) > 2000)) {
      issues.push(`Row ${rowIndex + 2}: stock must be a whole number from 0 to 2000`)
    }
    if (imageIndex >= 0 && row.imageurl) {
      try {
        const url = new URL(row.imageurl)
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) issues.push(`Row ${rowIndex + 2}: image URL must use HTTP or HTTPS`)
      } catch {
        issues.push(`Row ${rowIndex + 2}: image URL is invalid`)
      }
    }
    return { row, issues }
  })
  return {
    headers,
    rows: previewRows,
    issues: previewRows.flatMap(({ issues }) => issues),
    hasSyntheticRecords: previewRows.some(({ row }) => row.recordtype?.toUpperCase().includes('SYNTHETIC')),
  }
}

function formatBytes(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export default function CatalogImportPanel() {
  const fileInput = useRef(null)
  const [file, setFile] = useState(null)
  const [preview, setPreview] = useState(null)
  const [previewError, setPreviewError] = useState('')
  const [createCopies, setCreateCopies] = useState(false)
  const [job, setJob] = useState(null)
  const [history, setHistory] = useState([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [reportUrl, setReportUrl] = useState('')

  const refreshHistory = useCallback(() => getCatalogImportHistory(), [])

  useEffect(() => {
    let active = true
    refreshHistory()
      .then((result) => {
        if (active) setHistory(result.data)
      })
      .catch((requestError) => {
        if (active) setError(requestError.message)
      })
    return () => { active = false }
  }, [refreshHistory])

  useEffect(() => () => {
    if (reportUrl) URL.revokeObjectURL(reportUrl)
  }, [reportUrl])

  async function selectFile(event) {
    const nextFile = event.target.files?.[0]
    event.target.value = ''
    setFile(null)
    setPreview(null)
    setPreviewError('')
    setError('')
    if (!nextFile) return
    if (!/\.csv$/i.test(nextFile.name)) {
      setPreviewError('Choose a .csv file.')
      return
    }
    if (nextFile.size > MAX_FILE_SIZE) {
      setPreviewError('CSV files must be 256 MB or smaller.')
      return
    }
    try {
      const sample = await nextFile.slice(0, 512 * 1024).text()
      const nextPreview = validatePreview(parsePreview(sample))
      setFile(nextFile)
      setPreview(nextPreview)
    } catch (requestError) {
      setPreviewError(requestError.message)
    }
  }

  async function watchImport(importId) {
    let nextJob
    do {
      await new Promise((resolve) => window.setTimeout(resolve, 900))
      const result = await getCatalogImport(importId)
      nextJob = result.data
      setJob(nextJob)
    } while (nextJob.status === 'queued' || nextJob.status === 'counting' || nextJob.status === 'processing')

    if (nextJob.errorReportReady) setReportUrl(await downloadCatalogImportErrors(importId))
    if (nextJob.status === 'failed') setError(nextJob.failureMessage || 'The import failed. Review the job details and retry the CSV.')
    const historyResult = await refreshHistory()
    setHistory(historyResult.data)
    window.dispatchEvent(new Event('libracore:catalog-updated'))
  }

  async function startImport() {
    if (!file || !preview || preview.issues.length || busy) return
    if (createCopies && !window.confirm(
      'This will create one physical BookCopy for each stock unit in the CSV. Only continue if those quantities represent real, registered library copies.',
    )) return

    setBusy(true)
    setError('')
    setJob(null)
    setReportUrl('')
    try {
      const started = await importCatalog(file, { createCopies })
      await watchImport(started.data.importId)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  async function importBundledSample() {
    if (busy || !window.confirm(
      'Import 100,000 synthetic sample rows as catalogue metadata only? The titles and generic images are test data, and no physical copies will be created.',
    )) return
    setBusy(true)
    setError('')
    setJob(null)
    setReportUrl('')
    try {
      const started = await importBundledSampleCatalog()
      await watchImport(started.data.importId)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  const progress = job?.totalRows
    ? Math.min(100, Math.round((job.processedRows / job.totalRows) * 100))
    : 0

  return (
    <article className="panel import-panel" id="imports">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">ADMIN DATA TOOLS</p>
          <h2>Catalogue CSV import</h2>
        </div>
        <span className="panel-icon" aria-hidden="true">↥</span>
      </div>
      <p className="panel-copy">Stream large UTF-8 catalogue files into MongoDB. Existing catalogue metadata is never overwritten by an import retry.</p>

      <div className="import-actions">
        <input accept=".csv,text/csv" className="visually-hidden" onChange={selectFile} ref={fileInput} type="file" />
        <button className="button button-secondary" disabled={busy} onClick={() => fileInput.current?.click()} type="button">
          Choose CSV file
        </button>
        {file && <span className="import-file">{file.name} · {formatBytes(file.size)}</span>}
      </div>
      <div className="import-actions import-actions--sample">
        <button className="button button-secondary" disabled={busy} onClick={importBundledSample} type="button">
          Import included 100,000-row sample
        </button>
        <span className="panel-copy">Synthetic load-test data only · metadata import · no copies created</span>
      </div>
      {previewError && <p className="import-validation import-validation--error" role="alert">{previewError}</p>}

      {preview && (
        <div className="import-preview">
          <div className="import-validation">
            <strong>Column check</strong>
            <span className="validation-chip validation-chip--ok">Title column found</span>
            <span className="validation-chip">{preview.headers.includes('author') ? 'Author column found' : 'Author is optional'}</span>
            <span className="validation-chip">{preview.headers.includes('category') ? 'Category column found' : 'Category defaults to Reference'}</span>
            <span className="validation-chip">{preview.headers.some((header) => ['stock', 'copies'].includes(header)) ? 'Stock column will be validated' : 'Stock defaults to 0'}</span>
            <span className="validation-chip">{preview.headers.includes('imageurl') ? 'Image URL column found' : 'No image URL column'}</span>
          </div>
          {preview.hasSyntheticRecords && (
            <p className="synthetic-warning">
              This CSV contains synthetic test records. Its ISBN values are not verified real ISBNs and its generic image URLs are illustrative, not verified covers.
            </p>
          )}
          {preview.issues.length > 0 && (
            <div className="import-validation import-validation--error" role="alert">
              <strong>Preview validation found issues</strong>
              {preview.issues.map((issue) => <span key={issue}>{issue}</span>)}
            </div>
          )}
          <div className="import-preview__table">
            <table>
              <thead><tr>{preview.headers.map((header) => <th key={header}>{header || 'Column'}</th>)}</tr></thead>
              <tbody>
                {preview.rows.slice(0, 10).map(({ row }, index) => (
                  <tr key={`preview-${index}`}>
                    {preview.headers.map((header) => <td key={`${index}-${header}`}>{row[header] || '—'}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <label className="copy-confirmation">
            <input checked={createCopies} onChange={(event) => setCreateCopies(event.target.checked)} type="checkbox" />
            <span>
              Create physical copies from CSV stock values.
              <small>Leave unchecked for metadata-only imports. Enable only when the quantities correspond to real copies; each creates a BookCopy record.</small>
            </span>
          </label>
          <button className="button button-primary" disabled={busy || preview.issues.length > 0} onClick={startImport} type="button">
            {busy ? 'Import running…' : 'Confirm and import catalogue'}
          </button>
        </div>
      )}

      {job && (
        <div aria-live="polite" className="import-progress" role="status">
          <div className="import-progress__heading">
            <strong>{job.status === 'counting' ? 'Counting CSV rows…' : `Import ${job.status}`}</strong>
            <span>{job.processedRows.toLocaleString()} / {job.totalRows.toLocaleString()} rows</span>
          </div>
          <progress aria-label="Catalogue import progress" max="100" value={progress} />
          <div className="import-progress__summary">
            <span>{job.importedRows.toLocaleString()} imported</span>
            <span>{job.skippedRows.toLocaleString()} skipped</span>
            <span>{job.failedRows.toLocaleString()} failed</span>
            <span>{job.copiesCreated.toLocaleString()} copies created</span>
          </div>
        </div>
      )}
      {error && <div className="alert alert-error" role="alert">{error}</div>}
      {reportUrl && <a className="button button-secondary import-report" download="catalog-import-errors.csv" href={reportUrl}>Download skipped and failed row report</a>}

      <div className="import-history">
        <div className="panel-heading">
          <div><p className="eyebrow">AUDIT TRAIL</p><h3>Recent imports</h3></div>
          <button className="text-button" onClick={() => refreshHistory().then((result) => setHistory(result.data)).catch((requestError) => setError(requestError.message))} type="button">Refresh</button>
        </div>
        {history.length === 0 ? <p className="empty-state">No catalogue imports yet.</p> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>File</th><th>Imported by</th><th>Date</th><th>Rows</th><th>Status</th></tr></thead>
              <tbody>{history.map((item) => (
                <tr key={item._id}>
                  <td>{item.filename}</td>
                  <td>{item.createdBy?.email || 'Administrator'}</td>
                  <td>{new Date(item.createdAt).toLocaleString()}</td>
                  <td>{item.processedRows.toLocaleString()} / {item.totalRows.toLocaleString()}</td>
                  <td><span className={`import-status import-status--${item.status}`}>{item.status}</span></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </div>
    </article>
  )
}
