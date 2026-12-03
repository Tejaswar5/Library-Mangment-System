import { useState } from 'react'
import { addBookCopies } from '../api'

export default function AddPhysicalCopiesPanel() {
  const [bookId, setBookId] = useState('')
  const [count, setCount] = useState('1')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  async function submit(event) {
    event.preventDefault()
    const quantity = Number(count)
    if (!bookId.trim() || !Number.isInteger(quantity) || quantity < 1 || quantity > 2000 || busy) return
    setBusy(true)
    setNotice('')
    setError('')
    try {
      const result = await addBookCopies(bookId.trim(), quantity)
      setNotice(`${result.data.copies_added} physical copy/copies registered. Total inventory: ${result.data.stock}.`)
      setBookId('')
      setCount('1')
      window.dispatchEvent(new Event('libracore:catalog-updated'))
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <article className="panel physical-copy-panel" id="physical-copies">
      <div className="panel-heading">
        <div><p className="eyebrow">TURN A CATALOGUE RECORD INTO INVENTORY</p><h2>Register physical copies</h2></div>
        <span className="live-pill">REAL STOCK ONLY</span>
      </div>
      <p className="panel-copy">Use the Library ID shown in the book details. Register only copies that your library physically owns; each copy receives its own barcode and QR identity.</p>
      <form className="physical-copy-form" onSubmit={submit}>
        <label htmlFor="physical-copy-book-id">Library book ID</label>
        <input id="physical-copy-book-id" autoComplete="off" onChange={(event) => setBookId(event.target.value)} placeholder="e.g. OL-OL123456W or your catalogue ID" required value={bookId} />
        <label htmlFor="physical-copy-count">Number of real copies</label>
        <input id="physical-copy-count" max="2000" min="1" onChange={(event) => setCount(event.target.value)} required type="number" value={count} />
        <button className="button button-primary" disabled={busy || !bookId.trim()} type="submit">{busy ? 'Registering copies…' : 'Register physical copies'}</button>
      </form>
      {notice && <p className="alert alert-success" role="status">{notice}</p>}
      {error && <p className="alert alert-error" role="alert">{error}</p>}
    </article>
  )
}
