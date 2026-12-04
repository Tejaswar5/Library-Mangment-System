import { useCallback, useEffect, useState } from 'react'
import { cancelBookReservation, getStudentReservations } from '../api'

export default function StudentReservations() {
  const [items, setItems] = useState([])
  const [error, setError] = useState('')
  const [busyId, setBusyId] = useState('')

  const refresh = useCallback(async () => {
    try {
      const result = await getStudentReservations()
      setItems(result.data)
      setError('')
    } catch (requestError) {
      setError(requestError.message)
    }
  }, [])


useEffect(() => {
  let isMounted = true

  getStudentReservations()
    .then((result) => {
      if (!isMounted) return
      setItems(result.data)
      setError('')
    })
    .catch((requestError) => {
      if (isMounted) setError(requestError.message)
    })

  const listener = () => {
    void refresh()
  }

  window.addEventListener('libracore:reservation-updated', listener)

  return () => {
    isMounted = false
    window.removeEventListener('libracore:reservation-updated', listener)
  }
}, [refresh])


  async function cancel(id) {
    setBusyId(id)
    try {
      await cancelBookReservation(id)
      await refresh()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusyId('')
    }
  }

  return (
    <article className="panel reservation-panel" id="my-reservations">
      <div className="panel-heading"><div><p className="eyebrow">YOUR READING QUEUE</p><h2>My reservations & waitlist</h2></div><button className="text-button" onClick={refresh} type="button">Refresh</button></div>
      {error && <div className="alert alert-error" role="alert">{error}</div>}
      {!items.length ? <p className="empty-state">You have no active reservations. Reserve a book from the catalogue to join its collection queue.</p> : (
        <div className="reservation-list">
          {items.map((item) => (
            <article className="reservation-item" key={item._id}>
              {item.book?.coverUrl ? <img alt={`Cover for ${item.book.title}`} loading="lazy" src={item.book.coverUrl} /> : <span className="reservation-item__cover">L</span>}
              <div>
                <strong>{item.book?.title || item.bookId}</strong>
                <span>{item.book?.author || 'Author not listed'}</span>
                <small>{item.status === 'ready' ? `Ready for collection · expires ${new Date(item.expiresAt).toLocaleString()}` : `Waitlist position: ${item.queuePosition ?? '—'}`}</small>
              </div>
              <span className={`reservation-status reservation-status--${item.status}`}>{item.status}</span>
              <button className="button button-secondary" disabled={busyId === item._id} onClick={() => cancel(item._id)} type="button">{busyId === item._id ? 'Cancelling…' : 'Cancel'}</button>
            </article>
          ))}
        </div>
      )}
    </article>
  )
}
