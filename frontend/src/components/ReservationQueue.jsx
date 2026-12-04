import { useCallback, useEffect, useState } from 'react'
import { getReservations } from '../api'

export default function ReservationQueue() {
  const [items, setItems] = useState([])
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    try {
      const result = await getReservations()
      setItems(result.data)
      setError('')
    } catch (requestError) {
      setError(requestError.message)
    }
  }, [])


useEffect(() => {
  let isMounted = true

  getReservations()
    .then((result) => {
      if (!isMounted) return
      setItems(result.data)
      setError('')
    })
    .catch((requestError) => {
      if (isMounted) setError(requestError.message)
    })

  return () => {
    isMounted = false
  }
}, [])


  return (
    <article className="panel reservation-panel" id="reservations">
      <div className="panel-heading"><div><p className="eyebrow">CIRCULATION MANAGEMENT</p><h2>Reservations & waitlist</h2></div><button className="text-button" onClick={refresh} type="button">Refresh</button></div>
      {error && <div className="alert alert-error" role="alert">{error}</div>}
      {!items.length ? <p className="empty-state">No active reservations or waitlist entries.</p> : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Student</th><th>Book</th><th>Queue</th><th>Status</th><th>Expiry</th></tr></thead>
            <tbody>{items.map((item) => (
              <tr key={item._id}>
                <td><strong>{item.student?.name || item.studentId}</strong><span className="table-sub">{item.studentId}</span></td>
                <td>{item.book?.title || item.bookId}<span className="table-sub">{item.bookId}</span></td>
                <td>{item.status === 'queued' ? 'Waiting' : 'Allocated'}</td>
                <td><span className={`reservation-status reservation-status--${item.status}`}>{item.status}</span></td>
                <td>{item.expiresAt ? new Date(item.expiresAt).toLocaleString() : '—'}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </article>
  )
}
