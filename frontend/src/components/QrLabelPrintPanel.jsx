import { useState } from 'react'
import { downloadBookQrLabels } from '../api'

export default function QrLabelPrintPanel() {
  const [bookId, setBookId] = useState('')
  const [limit, setLimit] = useState('300')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [url, setUrl] = useState('')

  async function generate(event) {
    event.preventDefault()
    if (!bookId.trim() || busy) return
    setBusy(true)
    setError('')
    if (url) URL.revokeObjectURL(url)
    setUrl('')
    try {
      const nextUrl = await downloadBookQrLabels(bookId.trim(), Number(limit))
      setUrl(nextUrl)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <article className="panel qr-label-panel" id="qr-labels">
      <div className="panel-heading"><div><p className="eyebrow">PHYSICAL INVENTORY</p><h2>Print QR label sheets</h2></div><span className="live-pill">A4 · 3 × 8</span></div>
      <p className="panel-copy">Generate an A4 PDF with 24 labels per page. Each label contains a unique physical-copy QR, copy ID, title and status.</p>
      <form className="form-stack" onSubmit={generate}>
        <label htmlFor="qr-book-id">Library book ID</label>
        <input id="qr-book-id" onChange={(event) => setBookId(event.target.value)} placeholder="e.g. OL-OL12345W" required value={bookId} />
        <label htmlFor="qr-label-limit">Maximum labels (1–300)</label>
        <input id="qr-label-limit" max="300" min="1" onChange={(event) => setLimit(event.target.value)} required type="number" value={limit} />
        <button className="button button-primary" disabled={busy || !bookId.trim()} type="submit">{busy ? 'Generating PDF…' : 'Generate QR label PDF'}</button>
      </form>
      {error && <div className="alert alert-error" role="alert">{error}</div>}
      {url && <a className="button button-secondary qr-label-download" download={`${bookId}-qr-labels.pdf`} href={url}>Download print-ready QR labels</a>}
      <p className="panel-copy">Print at 100% scale and test one label with your scanner before applying the full sheet.</p>
    </article>
  )
}
