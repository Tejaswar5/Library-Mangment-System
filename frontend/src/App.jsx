import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  addStudent,
  askLibraryAssistant,
  changePassword,
  createBook,
  getStaffTransactions,
  getStudentLoans,
  getStudentQrImage,
  getStudentRecommendations,
  getAttendanceForecast,
  getAttendanceEvents,
  getAttendanceStatus,
  issueBook,
  importStudentRoster,
  login,
  logout,
  registerStudent,
  resolveStudentQr,
  resolveBookCopy,
  returnBook,
  restoreSession,
  scanStudent,
} from './api'
import BookCatalogue from './components/BookCatalogue'
import AddPhysicalCopiesPanel from './components/AddPhysicalCopiesPanel'
import CatalogImportPanel from './components/CatalogImportPanel'
import OpenLibraryDiscovery from './components/OpenLibraryDiscovery'
import QrLabelPrintPanel from './components/QrLabelPrintPanel'
import ReservationQueue from './components/ReservationQueue'
import StudentReservations from './components/StudentReservations'
import './App.css'
import './premium-library.css'
import './oepl-public.css'

const CURRENT_YEAR = new Date().getFullYear()

const STAFF_NAVIGATION = [
  { href: '#overview', label: 'Overview' },
  { href: '#attendance', label: 'Attendance' },
  { href: '#students', label: 'Students', roles: ['admin'] },
  { href: '#circulation', label: 'Circulation' },
  { href: '#reservations', label: 'Reservations' },
  { href: '#transactions', label: 'Active loans' },
  { href: '#catalog', label: 'Catalogue' },
  { href: '#qr-labels', label: 'QR labels' },
  { href: '#inventory', label: 'Inventory' },
  { href: '#imports', label: 'CSV import', roles: ['admin'] },
  { href: '#insights', label: 'Insights' },
  { href: '#activity', label: 'Activity' },
]

const STUDENT_NAVIGATION = [
  { href: '#identity', label: 'My QR' },
  { href: '#borrowings', label: 'Borrowings' },
  { href: '#recommendations', label: 'Recommendations' },
  { href: '#my-reservations', label: 'Reservations' },
  { href: '#catalog', label: 'Catalogue' },
  { href: '#assistant', label: 'AI assistant' },
]

const PUBLIC_NAVIGATION = [
  { href: '#top', label: 'Home' },
  { href: '#collections', label: 'Library services' },
  { href: '#catalog', label: 'Catalogue' },
  { href: '#spaces', label: 'Library spaces' },
]

function WorkspaceNavigation({ items, label }) {
  const [activeHref, setActiveHref] = useState(items[0]?.href || '')

  useEffect(() => {
    const targets = items
      .map((item) => document.querySelector(item.href))
      .filter(Boolean)
    if (!targets.length || !('IntersectionObserver' in window)) return undefined

    const observer = new IntersectionObserver((entries) => {
      const visible = entries
        .filter((entry) => entry.isIntersecting)
        .sort((left, right) => left.boundingClientRect.top - right.boundingClientRect.top)
      if (visible[0]) setActiveHref(`#${visible[0].target.id}`)
    }, { rootMargin: '-150px 0px -65% 0px', threshold: [0, 0.05, 0.2] })

    targets.forEach((target) => observer.observe(target))
    return () => observer.disconnect()
  }, [items])

  return (
    <nav aria-label={label} className="workspace-nav workspace-nav--top">
      {items.map((item) => (
        <a
          aria-current={activeHref === item.href ? 'location' : undefined}
          href={item.href}
          key={item.href}
          onClick={() => setActiveHref(item.href)}
        >
          {item.label}
        </a>
      ))}
    </nav>
  )
}

function StaffDashboard({ user, onLogout }) {
  const [status, setStatus] = useState(null)
  const [events, setEvents] = useState([])
  const [forecast, setForecast] = useState(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [student, setStudent] = useState({ id: '', name: '', mobile: '', email: '' })
  const [studentQr, setStudentQr] = useState('')
  const [scanId, setScanId] = useState('')
  const [cameraActive, setCameraActive] = useState(false)
  const [copyCameraActive, setCopyCameraActive] = useState(false)
  const [resolvedCopy, setResolvedCopy] = useState(null)
  const [book, setBook] = useState({ bookId: '', studentId: '', copyBarcode: '' })
  const [activeTransactions, setActiveTransactions] = useState([])
  const [newBook, setNewBook] = useState({ bookId: '', title: '', author: '', copies: 1 })
  const studentRosterFileRef = useRef(null)
  const navigationItems = useMemo(() => STAFF_NAVIGATION.filter((item) => !item.roles || item.roles.includes(user.role)), [user.role])

  useEffect(() => () => {
    if (studentQr) URL.revokeObjectURL(studentQr)
  }, [studentQr])

  const loadDashboard = useCallback(() => Promise.all([
    getAttendanceStatus(),
    getAttendanceEvents(),
    getAttendanceForecast(),
    getStaffTransactions(),
  ]), [])

  const refreshDashboard = useCallback(async () => {
    try {
      const [nextStatus, nextEvents, nextForecast, nextTransactions] = await loadDashboard()
      setStatus(nextStatus)
      setEvents(nextEvents.events)
      setForecast(nextForecast)
      setActiveTransactions(nextTransactions.data)
      setError('')
    } catch (requestError) {
      setError(requestError.message)
    }
  }, [loadDashboard])

  useEffect(() => {
    let active = true
    loadDashboard()
      .then(([nextStatus, nextEvents, nextForecast, nextTransactions]) => {
        if (active) {
          setStatus(nextStatus)
          setEvents(nextEvents.events)
          setForecast(nextForecast)
          setActiveTransactions(nextTransactions.data)
        }
      })
      .catch((requestError) => {
        if (active) setError(requestError.message)
      })

    return () => {
      active = false
    }
  }, [loadDashboard])

  async function submitStudentRosterImport(event) {
    const file = event.target.files?.[0]
    if (!file) return
    setBusy(true)
    setNotice('')
    setError('')
    try {
      const result = await importStudentRoster(file)
      const { importedRows, updatedRows, failedRows, rowErrors } = result.data
      const detail = rowErrors?.[0]?.message
      setNotice(`Student roster import complete: ${importedRows} new, ${updatedRows} updated, ${failedRows} rejected.${detail ? ` First error: ${detail}` : ''}`)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      event.target.value = ''
      setBusy(false)
    }
  }

  async function submitScan(event) {
    event.preventDefault()
    setBusy(true)
    setNotice('')
    setError('')
    try {
      const result = await scanStudent(scanId)
      setScanId('')
      await refreshDashboard()
      setNotice(`${result.student_id} checked ${result.direction.toLowerCase()}.`)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  const submitScannedQr = useCallback(async (token) => {
    setCameraActive(false)
    setBusy(true)
    setNotice('')
    setError('')
    try {
      const { data } = await resolveStudentQr(token)
      const result = await scanStudent(data.student.student_id)
      await refreshDashboard()
      setNotice(`${data.student.name} checked ${result.direction.toLowerCase()}.`)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }, [refreshDashboard])

  async function submitStudent(event) {
    event.preventDefault()
    setBusy(true)
    setNotice('')
    setError('')
    try {
      const result = await addStudent(student)
      const studentId = result.data.studentId
      const nextQr = await getStudentQrImage(studentId)
      setStudentQr(nextQr)
      setNotice(`Student ${studentId} was added and their QR is ready.`)
      setStudent({ id: '', name: '', mobile: '', email: '' })
      await refreshDashboard()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  async function submitBookIssue(event) {
    event.preventDefault()
    if (resolvedCopy && !window.confirm(`Issue "${resolvedCopy.book.title}" to student ${book.studentId}?`)) return
    setBusy(true)
    setNotice('')
    setError('')
    try {
      const result = await issueBook(book)
      setNotice(`Book issue recorded. Due ${new Date(result.data.dueDate).toLocaleDateString()}.`)
      setBook({ bookId: '', studentId: '', copyBarcode: '' })
      setResolvedCopy(null)
      await refreshDashboard()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  const submitScannedCopyQr = useCallback(async (barcode) => {
    setCopyCameraActive(false)
    setError('')
    try {
      const { data } = await resolveBookCopy(barcode)
      if (!data.available && data.status !== 'reserved') throw new Error(`This physical copy is ${data.status}.`)
      setResolvedCopy(data)
      setBook((current) => ({ ...current, bookId: data.book.bookId, copyBarcode: data.barcode }))
    } catch (requestError) {
      setError(requestError.message)
    }
  }, [])

  async function submitBookCreate(event) {
    event.preventDefault()
    setBusy(true)
    setNotice('')
    setError('')
    try {
      const result = await createBook(newBook)
      setNotice(`${result.data.title} added with ${result.data.stock} physical copies.`)
      setNewBook({ bookId: '', title: '', author: '', copies: 1 })
      await refreshDashboard()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  async function submitBookReturn(transactionId) {
    setBusy(true)
    setNotice('')
    setError('')
    try {
      const result = await returnBook(transactionId)
      setNotice(result.fine_amount_minor
        ? `Book returned. Overdue fine: ${result.fine_amount_minor} minor currency units.`
        : 'Book returned successfully.')
      await refreshDashboard()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="app-shell">
      <main className="main-content">
        <header className="topbar topbar--workspace">
          <div className="topbar-row">
            <div className="topbar-identity">
              <a className="brand" href="/" aria-label="LibraCore home">
                <span className="brand-mark">L</span>
                <span>LibraCore</span>
              </a>
              <div>
                <p className="eyebrow">{user.role === 'admin' ? 'ADMINISTRATOR' : 'LIBRARIAN'}</p>
                <h1>{user.role === 'admin' ? 'Library overview' : 'Circulation workspace'}</h1>
                <p className="panel-copy">{user.email} · {user.role}</p>
              </div>
            </div>
          <div className="topbar-actions">
            <input
              accept=".csv,text/csv"
              hidden
              onChange={submitStudentRosterImport}
              ref={studentRosterFileRef}
              type="file"
            />
            {user.role === 'admin' && (
              <button
                className="button button-secondary"
                disabled={busy}
                onClick={() => studentRosterFileRef.current?.click()}
                type="button"
              >
                Import student roster
              </button>
            )}
            <button className="button button-secondary" onClick={refreshDashboard} type="button">Refresh data</button>
            <button className="button button-secondary" onClick={onLogout} type="button">Sign out</button>
          </div>
          </div>
          <WorkspaceNavigation items={navigationItems} label="Workspace navigation" />
        </header>

        {error && <div className="alert alert-error" role="alert">{error}</div>}
        {notice && <div className="alert alert-success" role="status">{notice}</div>}

        <section className="stats-grid" id="overview" aria-label="Library overview">
          <article className="stat-card stat-primary">
            <span className="stat-label">Currently inside</span>
            <strong>{status ? status.occupancy : '—'}</strong>
            <span className="stat-foot">
              {status ? `${status.available} places available of ${status.capacity}` : 'Loading occupancy'}
            </span>
          </article>
          <article className="stat-card">
            <span className="stat-label">Entries today</span>
            <strong>{status ? status.entries_today : '—'}</strong>
            <span className="stat-foot">Recorded check-ins</span>
          </article>
          <article className="stat-card">
            <span className="stat-label">Exits today</span>
            <strong>{status ? status.exits_today : '—'}</strong>
            <span className="stat-foot">Recorded check-outs</span>
          </article>
        </section>

        <section className="content-grid">
          <article className="panel" id="attendance">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">ENTRY & EXIT</p>
                <h2>Scan student ID</h2>
              </div>
              <span className="panel-icon" aria-hidden="true">↔</span>
            </div>
            <p className="panel-copy">Enter a student ID for a manual attendance entry. Repeated entries switch between IN and OUT.</p>
            <form className="form-stack" onSubmit={submitScan}>
              <label htmlFor="scan-id">Student ID</label>
              <input
                autoComplete="off"
                id="scan-id"
                onChange={(event) => setScanId(event.target.value)}
                placeholder="e.g. STU-1042"
                required
                value={scanId}
              />
              <button className="button button-primary" disabled={busy} type="submit">
                {busy ? 'Processing…' : 'Record scan'}
              </button>
              <button
                className="button button-secondary"
                disabled={busy}
                onClick={() => setCameraActive((active) => !active)}
                type="button"
              >
                {cameraActive ? 'Close camera' : 'Scan QR with camera'}
              </button>
            </form>
            {cameraActive && <QrCamera onDecoded={submitScannedQr} onError={setError} />}
          </article>

          {user.role === 'admin' && <article className="panel" id="students">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">MEMBERS</p>
                <h2>Register a student</h2>
              </div>
              <span className="panel-icon" aria-hidden="true">＋</span>
            </div>
            <form className="form-stack" onSubmit={submitStudent}>
              <label htmlFor="student-id">Student ID</label>
              <input id="student-id" onChange={(event) => setStudent({ ...student, id: event.target.value })} required value={student.id} />
              <label htmlFor="student-name">Full name</label>
              <input id="student-name" onChange={(event) => setStudent({ ...student, name: event.target.value })} required value={student.name} />
              <label htmlFor="student-mobile">Mobile number</label>
              <input id="student-mobile" onChange={(event) => setStudent({ ...student, mobile: event.target.value })} required value={student.mobile} />
              <label htmlFor="student-email">Institutional email</label>
              <input id="student-email" onChange={(event) => setStudent({ ...student, email: event.target.value })} required type="email" value={student.email} />
              <button className="button button-primary" disabled={busy} type="submit">
                Add student & generate QR
              </button>
            </form>
            {studentQr && (
              <div className="qr-result">
                <img alt="Student QR code" src={studentQr} />
                <a href={studentQr} rel="noreferrer" target="_blank">Open QR image</a>
              </div>
            )}
          </article>}

          <article className="panel" id="circulation">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">CIRCULATION</p>
                <h2>Issue a book</h2>
              </div>
              <span className="panel-icon" aria-hidden="true">▤</span>
            </div>
            <form className="form-stack" onSubmit={submitBookIssue}>
              <label htmlFor="book-id">Book ID</label>
              <input id="book-id" onChange={(event) => { setBook({ ...book, bookId: event.target.value, copyBarcode: '' }); setResolvedCopy(null) }} value={book.bookId} />
              <button
                className="button button-secondary"
                disabled={busy}
                onClick={() => setCopyCameraActive((active) => !active)}
                type="button"
              >
                {copyCameraActive ? 'Close book-copy scanner' : 'Scan physical book QR'}
              </button>
              {copyCameraActive && <QrCamera onDecoded={submitScannedCopyQr} onError={setError} />}
              {resolvedCopy && <p className="panel-copy">Copy verified: {resolvedCopy.book.title} · {resolvedCopy.status}</p>}
              <label htmlFor="issue-student-id">Student ID</label>
              <input id="issue-student-id" onChange={(event) => setBook({ ...book, studentId: event.target.value })} required value={book.studentId} />
              <button className="button button-secondary" disabled={busy || (!book.bookId && !book.copyBarcode)} type="submit">
                Record book issue
              </button>
            </form>
          </article>

          <article className="panel" id="inventory">
            <div className="panel-heading">
              <div><p className="eyebrow">INVENTORY</p><h2>Add book & copies</h2></div>
              <span className="panel-icon" aria-hidden="true">＋</span>
            </div>
            <form className="form-stack" onSubmit={submitBookCreate}>
              <label htmlFor="new-book-id">Book ID</label>
              <input id="new-book-id" onChange={(event) => setNewBook({ ...newBook, bookId: event.target.value })} required value={newBook.bookId} />
              <label htmlFor="new-book-title">Title</label>
              <input id="new-book-title" onChange={(event) => setNewBook({ ...newBook, title: event.target.value })} required value={newBook.title} />
              <label htmlFor="new-book-author">Author</label>
              <input id="new-book-author" onChange={(event) => setNewBook({ ...newBook, author: event.target.value })} value={newBook.author} />
              <label htmlFor="new-book-copies">Number of copies</label>
              <input id="new-book-copies" min="0" onChange={(event) => setNewBook({ ...newBook, copies: event.target.value })} required type="number" value={newBook.copies} />
              <button className="button button-primary" disabled={busy} type="submit">Add inventory</button>
            </form>
          </article>

          <article className="panel events-panel" id="transactions">
            <div className="panel-heading">
              <div><p className="eyebrow">CIRCULATION</p><h2>Active borrowings</h2></div>
              <span className="live-pill">{activeTransactions.length} ACTIVE</span>
            </div>
            {activeTransactions.length === 0 ? <p className="empty-state">No active book issues.</p> : (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Student</th><th>Book</th><th>Due</th><th>Action</th></tr></thead>
                  <tbody>{activeTransactions.map((transaction) => (
                    <tr key={transaction._id}>
                      <td><strong>{transaction.student?.name || transaction.studentId}</strong><span className="table-sub">{transaction.studentId}</span></td>
                      <td><strong>{transaction.book?.title || transaction.bookId}</strong><span className="table-sub">{transaction.bookId} · {transaction.bookCopyId}</span></td>
                      <td>{new Date(transaction.dueDate).toLocaleDateString()}</td>
                      <td><button className="button button-secondary" disabled={busy} onClick={() => submitBookReturn(transaction._id)} type="button">Return</button></td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
          </article>

          <ReservationQueue />
          <BookCatalogue title="Library catalogue" user={user} />
          <AddPhysicalCopiesPanel />
          <QrLabelPrintPanel />
          {user.role === 'admin' && <><CatalogImportPanel /><OpenLibraryDiscovery /></>}

          <article className="panel forecast-panel" id="insights">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">DATA-BASED ESTIMATE</p>
                <h2>Attendance forecast</h2>
              </div>
              <span className="panel-icon" aria-hidden="true">⌁</span>
            </div>
            {forecast?.insufficient_data ? (
              <p className="empty-state">{forecast.message}</p>
            ) : forecast?.predictions?.length ? (
              <>
                <p className="panel-copy">
                  Linear regression on the last {forecast.training_window.days} days of recorded check-ins.
                  This is an estimate, not a guarantee.
                </p>
                <div className="forecast-chart" aria-label="Predicted daily attendance">
                  {forecast.predictions.map((item) => {
                    const maxValue = Math.max(...forecast.predictions.map(({ predicted }) => predicted), 1)
                    const height = Math.max(5, (item.predicted / maxValue) * 100)
                    return (
                      <div className="forecast-column" key={item.date}>
                        <strong>{Math.round(item.predicted)}</strong>
                        <div className="forecast-track">
                          <span className="forecast-bar" style={{ height: `${height}%` }} />
                        </div>
                        <span>{new Date(`${item.date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short' })}</span>
                      </div>
                    )
                  })}
                </div>
              </>
            ) : (
              <p className="empty-state">Loading attendance history…</p>
            )}
          </article>

          <article className="panel events-panel" id="activity">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">LIVE LOG</p>
                <h2>Recent library visits</h2>
              </div>
              <span className="live-pill"><span className="status-dot" />LATEST</span>
            </div>
            {events.length === 0 ? (
              <p className="empty-state">No QR attendance scans have been recorded yet.</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr><th>Student</th><th>Direction</th><th>Time</th></tr>
                  </thead>
                  <tbody>
                    {events.map((item, index) => (
                      <tr key={`${item.student_id}-${item.scanned_at}-${index}`}>
                        <td><strong>{item.name || item.student_id}</strong><span className="table-sub">{item.student_id}</span></td>
                        <td><span className={`direction direction-${item.direction.toLowerCase()}`}>{item.direction}</span></td>
                        <td>{new Date(item.scanned_at).toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </article>
          <LibraryAssistant />
        </section>
      </main>
    </div>
  )
}

function PublicLanding({ onEnter, onLogin }) {
  const [mode, setMode] = useState(null)
  const [navigationOpen, setNavigationOpen] = useState(false)
  const [activeSection, setActiveSection] = useState('#top')
  const navigationToggleRef = useRef(null)

  useEffect(() => {
    const updateActiveSection = () => {
      const navigation = document.querySelector('.lc-nav')
      const activationLine = (navigation?.getBoundingClientRect().bottom || 0) + 32
      const activeItem = PUBLIC_NAVIGATION
        .map((item) => ({ ...item, target: document.querySelector(item.href) }))
        .filter((item) => item.target && item.target.getBoundingClientRect().top <= activationLine)
        .sort((left, right) => right.target.getBoundingClientRect().top - left.target.getBoundingClientRect().top)[0]

      setActiveSection((current) => current === (activeItem?.href || '#top') ? current : activeItem?.href || '#top')
    }

    const handleKeyDown = (event) => {
      if (event.key === 'Escape' && document.querySelector('.lc-nav-menu.is-open')) {
        setNavigationOpen(false)
        navigationToggleRef.current?.focus()
      }
    }
    const handleResize = () => {
      if (window.innerWidth > 860) setNavigationOpen(false)
      updateActiveSection()
    }

    window.addEventListener('scroll', updateActiveSection, { passive: true })
    window.addEventListener('resize', handleResize)
    window.addEventListener('keydown', handleKeyDown)
    updateActiveSection()
    return () => {
      window.removeEventListener('scroll', updateActiveSection)
      window.removeEventListener('resize', handleResize)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [])

  if (mode === 'login') return <LoginScreen onLogin={onLogin} onBack={() => setMode(null)} />
  if (mode === 'register') return <RegistrationScreen onRegistered={onEnter} onBack={() => setMode(null)} />

  return (
    <main className="lc-public oepl-public">
      <nav className="lc-nav oepl-nav" aria-label="Primary navigation">
        <a className="lc-brand oepl-brand" href="#top" aria-label="LibraCore public library home">
          <span className="oepl-brand-mark" aria-hidden="true">
            <i className="oepl-spine oepl-spine--teal" />
            <i className="oepl-spine oepl-spine--cobalt" />
            <i className="oepl-spine oepl-spine--coral" />
            <i className="oepl-spine oepl-spine--citron" />
          </span>
          <span className="oepl-brand-copy"><b>LibraCore</b><small>PUBLIC LIBRARY ATRIUM</small></span>
        </a>
        <button
          aria-controls="lc-public-navigation"
          aria-expanded={navigationOpen}
          aria-label={navigationOpen ? 'Close library navigation' : 'Open library navigation'}
          className="lc-nav-toggle oepl-nav-toggle"
          onClick={() => setNavigationOpen((open) => !open)}
          ref={navigationToggleRef}
          type="button"
        >
          <span className="lc-nav-toggle__icon" aria-hidden="true"><i /><i /><i /></span>
          <span>Menu</span>
        </button>
        <div className={`lc-nav-menu oepl-nav-menu${navigationOpen ? ' is-open' : ''}`} id="lc-public-navigation">
          <div className="lc-nav-links">
            {PUBLIC_NAVIGATION.map((item) => (
              <a
                aria-current={activeSection === item.href ? 'location' : undefined}
                className={activeSection === item.href ? 'is-active' : undefined}
                href={item.href}
                key={item.href}
                onClick={() => {
                  setActiveSection(item.href)
                  setNavigationOpen(false)
                }}
              >
                {item.label}
              </a>
            ))}
          </div>
          <div className="lc-nav-actions oepl-nav-actions">
            <button
              className="lc-button lc-button--ghost oepl-action-button"
              onClick={() => { setNavigationOpen(false); setMode('login') }}
              title="Sign in to manage library volumes"
              type="button"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
              <span>Add Volume</span>
            </button>
            <button
              className="lc-button lc-button--gold oepl-action-button"
              onClick={() => { setNavigationOpen(false); setMode('login') }}
              type="button"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="2" /><path d="M7.5 9h9M7.5 13h5" /></svg>
              <span>My Pass</span>
            </button>
          </div>
        </div>
      </nav>

      <section className="lc-hero oepl-hero" id="top">
        <div className="oepl-hero-copy">
          <p className="oepl-eyebrow"><span className="oepl-status-dot" /> OPEN CIRCULATION <span aria-hidden="true">•</span> PUBLIC LIBRARY ATRIUM</p>
          <h1 className="oepl-hero-title">A brighter chapter starts at your <em>library.</em></h1>
          <p className="oepl-hero-lead">Discover books, check live availability, and connect with your library through one thoughtfully designed space for readers and staff.</p>
          <div className="oepl-hero-actions">
            <a className="lc-button lc-button--gold oepl-hero-primary" href="#catalog">
              <span>Explore catalogue</span>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M5 12h14M13 5l7 7-7 7" /></svg>
            </a>
            <button className="lc-button lc-button--outline oepl-hero-secondary" onClick={() => setMode('register')} type="button">Create your account</button>
          </div>
          <div className="oepl-hero-metrics" aria-label="Library services">
            <article><strong>LIVE</strong><span>Catalogue</span></article>
            <article><strong>QR</strong><span>Student pass</span></article>
            <article><strong>AI</strong><span>Reading guide</span></article>
            <article><strong>STAFF</strong><span>Circulation tools</span></article>
          </div>
        </div>
        <div className="oepl-hero-visual">
          <figure className="oepl-artwork-frame">
            <img
              fetchPriority="high"
              src="/images/oepl/library-hero.jpg"
              alt="Isometric miniature of a contemporary public library with colorful bookshelves, a reading table, and a self-service kiosk"
            />
            <span className="oepl-artwork-stamp">ATRIUM / 01</span>
            <a className="oepl-hotspot oepl-hotspot--stacks" href="#catalog"><i /> Curated stacks</a>
            <a className="oepl-hotspot oepl-hotspot--pass" href="#collections"><i /> Student QR</a>
            <a className="oepl-hotspot oepl-hotspot--assistant" href="#collections"><i /> AI reading guide</a>
          </figure>
          <div className="oepl-artwork-caption"><span>THE LIBRARY ATRIUM</span><span>Curated. Connected. Welcoming.</span></div>
        </div>
      </section>

      <section className="lc-feature oepl-services" id="collections" aria-label="Library services">
        <header className="oepl-section-heading">
          <div>
            <p className="oepl-section-tag">A PLACE FOR EVERY READER</p>
            <h2>Library essentials, in one considered space.</h2>
          </div>
          <p>Explore the collection, use your student identity, and get support from the tools built into your library workspace.</p>
        </header>
        <div className="oepl-service-grid">
          <article className="oepl-service-card">
            <span className="oepl-service-icon oepl-service-icon--teal" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 0 4 22zM4 5.5v14A2.5 2.5 0 0 1 6.5 17H20" /><path d="M8 7h8M8 11h7" /></svg>
            </span>
            <span className="oepl-service-number">01 / COLLECTION</span>
            <h3>Find your next read</h3>
            <p>Search the live catalogue, explore book details, and check availability before visiting the desk.</p>
            <a className="oepl-card-link" href="#catalog">Browse catalogue <span aria-hidden="true">↗</span></a>
          </article>
          <article className="oepl-service-card">
            <span className="oepl-service-icon oepl-service-icon--cobalt" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 14h2v6h-2zM14 18h2v2h-2z" /></svg>
            </span>
            <span className="oepl-service-number">02 / STUDENT ACCESS</span>
            <h3>Your QR library pass</h3>
            <p>Open your secure student identity and library check-in tools from your signed-in workspace.</p>
            <button className="oepl-card-link" onClick={() => setMode('login')} type="button">Open student pass <span aria-hidden="true">↗</span></button>
          </article>
          <article className="oepl-service-card">
            <span className="oepl-service-icon oepl-service-icon--coral" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="m12 3 1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3z" /><path d="m19 15 .9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z" /></svg>
            </span>
            <span className="oepl-service-number">03 / AI SUPPORT</span>
            <h3>Read with a little help</h3>
            <p>Ask the library assistant for recommendations, account guidance, and help finding a book.</p>
            <button className="oepl-card-link" onClick={() => setMode('login')} type="button">Meet the AI assistant <span aria-hidden="true">↗</span></button>
          </article>
          <article className="oepl-service-card">
            <span className="oepl-service-icon oepl-service-icon--citron" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20M6.5 3H20v18H6.5A2.5 2.5 0 0 1 4 18.5v-13A2.5 2.5 0 0 1 6.5 3z" /><path d="M8 7h8M8 11h8" /></svg>
            </span>
            <span className="oepl-service-number">04 / LIBRARY STAFF</span>
            <h3>Keep the shelves moving</h3>
            <p>Manage circulation, inventory, reservations, and catalogue updates in the staff workspace.</p>
            <button className="oepl-card-link" onClick={() => setMode('login')} type="button">Staff sign in <span aria-hidden="true">↗</span></button>
          </article>
        </div>
      </section>

      <section className="oepl-catalogue-section" aria-label="Public book catalogue">
        <div className="oepl-catalogue-intro">
          <div>
            <p className="oepl-section-tag">CURATED COLLECTION</p>
            <h2>A good book is closer than you think.</h2>
            <p>Explore titles from your library and check the details before you borrow.</p>
          </div>
          <figure className="oepl-catalogue-art">
            <img src="/images/oepl/catalog-still.jpg" alt="Colorful hardback books beside an e-reader on a mint display plinth" loading="lazy" />
            <figcaption>CATALOG STILL <span>02 / 04</span></figcaption>
          </figure>
        </div>
        <div className="lc-public-catalogue oepl-live-catalogue">
          <BookCatalogue title="Explore the live book catalogue" />
        </div>
      </section>

      <section className="oepl-gallery-section" id="spaces" aria-label="Library spaces and artwork">
        <header className="oepl-section-heading">
          <div>
            <p className="oepl-section-tag">A LITTLE MORE ROOM FOR WONDER</p>
            <h2>Spaces made for discovery.</h2>
          </div>
          <p>Color-coded stacks, considered details, and a welcoming place to settle into your next chapter.</p>
        </header>
        <div className="oepl-gallery-grid">
          <figure className="oepl-gallery-card oepl-gallery-card--wide">
            <img src="/images/oepl/shelf-wings.jpg" alt="Color-coded library shelves in teal, cobalt, coral, and citron" loading="lazy" />
            <figcaption><span>01</span><div><strong>Shelf wings</strong><small>TEAL · COBALT · CORAL · CITRON</small></div></figcaption>
          </figure>
          <figure className="oepl-gallery-card">
            <img src="/images/oepl/archive-folio.jpg" alt="Open illustrated book on a sunlit reading surface" loading="lazy" />
            <figcaption><span>02</span><div><strong>Archive folio</strong><small>A QUIETER KIND OF FOCUS</small></div></figcaption>
          </figure>
          <figure className="oepl-gallery-card">
            <img src="/images/oepl/patron-pass.jpg" alt="Library pass and books on a mint display plinth" loading="lazy" />
            <figcaption><span>03</span><div><strong>Patron pass</strong><small>YOUR LIBRARY, CLOSE AT HAND</small></div></figcaption>
          </figure>
        </div>
      </section>

      <footer className="lc-footer oepl-footer">
        <div><strong>LibraCore <span>·</span> Public Library Atrium</strong><p>Thoughtful discovery, connected circulation, and room to read.</p></div>
        <nav aria-label="Footer navigation">
          <a href="#top">Back to top</a>
          <a href="#catalog">Catalogue</a>
          <a href="#collections">Library services</a>
        </nav>
        <span className="oepl-copyright">© {CURRENT_YEAR} LibraCore</span>
      </footer>
    </main>
  )
}

function AuthVisual() {
  return (
    <aside className="lc-auth-visual">
      <img src="/images/library-window.jpg" alt="" />
      <div className="lc-auth-visual__caption">
        <p>YOUR QUIET CORNER</p>
        <strong>Find a little more room for wonder.</strong>
        <span>Discover a welcoming space for learning and reading.</span>
      </div>
    </aside>
  )
}

function RegistrationScreen({ onRegistered, onBack }) {
  const [form, setForm] = useState({
    studentId: '', email: '', password: '', confirmPassword: '',
  })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  function update(field, value) {
    setForm((current) => ({ ...current, [field]: value }))
  }

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      onRegistered(await registerStudent(form))
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="lc-auth-page">
      <AuthVisual />
      <section className="lc-auth-card lc-register-card">
        <button className="lc-back" type="button" onClick={onBack}>← Back to LibraCore</button>
        <p className="lc-eyebrow">STUDENT REGISTRATION</p>
        <h1>Create your account</h1>
        <p className="lc-auth-copy">Enter the Student ID and email already registered by your library administrator.</p>
        {error && <div className="lc-alert" role="alert">{error}</div>}
        <form className="lc-auth-form" onSubmit={submit}>
          <label>Student ID<input autoComplete="username" required value={form.studentId} onChange={(e) => update('studentId', e.target.value)} /></label>
          <label>Registered email<input autoComplete="email" required type="email" value={form.email} onChange={(e) => update('email', e.target.value)} /></label>
          <label>Password<input required minLength={12} type="password" value={form.password} onChange={(e) => update('password', e.target.value)} /></label>
          <label>Confirm password<input required minLength={12} type="password" value={form.confirmPassword} onChange={(e) => update('confirmPassword', e.target.value)} /></label>
          <button className="lc-button lc-button--gold lc-form-submit" disabled={busy} type="submit">{busy ? 'Creating account…' : 'Create account'}</button>
        </form>
      </section>
    </main>
  )
}

function LoginScreen({ onLogin, onBack }) {
  const [credentials, setCredentials] = useState({ email: '', password: '' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await onLogin(credentials)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="lc-auth-page">
      <AuthVisual />
      <section className="lc-auth-card">
        {onBack && <button className="lc-back" type="button" onClick={onBack}>← Back to LibraCore</button>}
        <a className="brand auth-brand" href="/" aria-label="LibraCore home">
          <span className="brand-mark">L</span>
          <span>LibraCore</span>
        </a>
        <p className="eyebrow">SECURE LIBRARY PORTAL</p>
        <h1>Sign in</h1>
        <p className="panel-copy">Use the account provided by your library administrator.</p>
        {error && <div className="alert alert-error" role="alert">{error}</div>}
        <form className="form-stack" onSubmit={submit}>
          <label htmlFor="login-email">Email</label>
          <input
            autoComplete="username"
            id="login-email"
            onChange={(event) => setCredentials({ ...credentials, email: event.target.value })}
            required
            type="email"
            value={credentials.email}
          />
          <label htmlFor="login-password">Password</label>
          <input
            autoComplete="current-password"
            id="login-password"
            onChange={(event) => setCredentials({ ...credentials, password: event.target.value })}
            required
            type="password"
            value={credentials.password}
          />
          <button className="button button-primary" disabled={busy} type="submit">
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </section>
    </main>
  )
}

function QrCamera({ onDecoded, onError }) {
  const generatedId = useId().replace(/:/g, '')
  const containerId = `qr-reader-${generatedId}`

  useEffect(() => {
    let active = true
    let handled = false
    let scanner
    let startup = Promise.resolve()
    import('html5-qrcode')
      .then(({ Html5Qrcode }) => {
        if (!active) return
        scanner = new Html5Qrcode(containerId)
        startup = scanner.start(
          { facingMode: 'environment' },
          { fps: 10, qrbox: { width: 240, height: 240 } },
          async (decodedText) => {
            if (handled) return
            handled = true
            try {
              await scanner.stop()
              if (active) onDecoded(decodedText)
            } catch (error) {
              if (active) onError(error.message)
            }
          },
          () => {},
        ).catch((error) => {
          if (active) onError(error.message || 'Camera could not be started.')
        })
      })
      .catch((error) => {
        if (active) onError(error.message || 'QR scanner could not be loaded.')
      })

    return () => {
      active = false
      startup.then(() => {
        if (!scanner) return undefined
        return (scanner.isScanning ? scanner.stop() : Promise.resolve())
          .then(() => scanner.clear())
      })
        .catch(() => {})
    }
  }, [containerId, onDecoded, onError])

  return <div className="qr-camera" id={containerId} aria-label="QR camera scanner" />
}

function PasswordChangeScreen({ onComplete }) {
  const [passwords, setPasswords] = useState({ current: '', next: '' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await changePassword(passwords.current, passwords.next)
      onComplete()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-card">
        <p className="eyebrow">ACCOUNT SECURITY</p>
        <h1>Change your password</h1>
        <p className="panel-copy">Your administrator requires you to set a new password before continuing.</p>
        {error && <div className="alert alert-error" role="alert">{error}</div>}
        <form className="form-stack" onSubmit={submit}>
          <label htmlFor="current-password">Current password</label>
          <input
            autoComplete="current-password"
            id="current-password"
            onChange={(event) => setPasswords({ ...passwords, current: event.target.value })}
            required
            type="password"
            value={passwords.current}
          />
          <label htmlFor="new-password">New password (at least 12 characters)</label>
          <input
            autoComplete="new-password"
            id="new-password"
            minLength={12}
            onChange={(event) => setPasswords({ ...passwords, next: event.target.value })}
            required
            type="password"
            value={passwords.next}
          />
          <button className="button button-primary" disabled={busy} type="submit">
            {busy ? 'Updating…' : 'Update password'}
          </button>
        </form>
      </section>
    </main>
  )
}

function LibraryAssistant({ id = 'assistant' }) {
  const [messages, setMessages] = useState([])
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event) {
    event.preventDefault()
    const message = draft.trim()
    if (!message || busy) return
    const history = messages.slice(-6).map(({ role, content }) => ({ role, content }))
    setMessages((current) => [...current, { role: 'user', content: message }])
    setDraft('')
    setError('')
    setBusy(true)
    try {
      const result = await askLibraryAssistant(message, history)
      setMessages((current) => [...current, { role: 'assistant', content: result.data.answer }])
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <article className="panel lc-assistant" id={id}>
      <div className="panel-heading">
        <div><p className="eyebrow">LIBRACORE AI</p><h2>Library assistant</h2></div>
        <span className="live-pill">DATABASE-GROUNDED</span>
      </div>
      <p className="panel-copy">Ask about catalogue records, availability, your account, or library analytics available to your role.</p>
      <div className="lc-chat-log" aria-live="polite">
        {messages.length === 0 && <p className="empty-state">Try: “Find available books about science”</p>}
        {messages.map((item, index) => (
          <div className={`lc-chat-message lc-chat-message--${item.role}`} key={`${item.role}-${index}`}>
            <b>{item.role === 'user' ? 'You' : 'LibraCore AI'}</b>
            <p>{item.content}</p>
          </div>
        ))}
        {busy && <p className="empty-state">Checking library records…</p>}
      </div>
      {error && <div className="alert alert-error" role="alert">{error}</div>}
      <form className="lc-chat-form" onSubmit={submit}>
        <input aria-label="Ask LibraCore AI" maxLength={1000} onChange={(event) => setDraft(event.target.value)} placeholder="Ask the library assistant…" value={draft} />
        <button className="button button-primary" disabled={busy || !draft.trim()} type="submit">{busy ? 'Asking…' : 'Ask'}</button>
      </form>
    </article>
  )
}

function StudentDashboard({ user, onLogout }) {
  const [loans, setLoans] = useState([])
  const [recommendations, setRecommendations] = useState([])
  const [studentQr, setStudentQr] = useState('')
  const [error, setError] = useState('')

  const fetchStudentData = useCallback(() => Promise.all([
    getStudentLoans(),
    getStudentRecommendations(user.student_id),
  ]), [user.student_id])

  const loadStudentData = useCallback(async () => {
    try {
      const [loanResult, recommendationResult] = await fetchStudentData()
      setLoans(loanResult.data)
      setRecommendations(recommendationResult.recommendations)
      setError('')
    } catch (requestError) {
      setError(requestError.message)
    }
  }, [fetchStudentData])

  useEffect(() => {
    let active = true
    fetchStudentData()
      .then(([loanResult, recommendationResult]) => {
        if (active) {
          setLoans(loanResult.data)
          setRecommendations(recommendationResult.recommendations)
        }
      })
      .catch((requestError) => {
        if (active) setError(requestError.message)
      })
    return () => { active = false }
  }, [fetchStudentData])

  useEffect(() => {
    let active = true
    let objectUrl = ''
    getStudentQrImage(user.student_id)
      .then((nextUrl) => {
        if (!active) {
          URL.revokeObjectURL(nextUrl)
          return
        }
        objectUrl = nextUrl
        setStudentQr(nextUrl)
      })
      .catch((requestError) => setError(requestError.message))
    return () => {
      active = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [user.student_id])

  return (
    <main className="student-page">
      <header className="student-header">
        <div className="student-header__main">
          <div className="student-header__identity">
            <a className="brand" href="/" aria-label="LibraCore home">
              <span className="brand-mark">L</span>
              <span>LibraCore</span>
            </a>
            <div>
              <p className="eyebrow">STUDENT PORTAL</p>
              <h1>Welcome, {user.email}</h1>
              <p className="panel-copy">Student ID: {user.student_id}</p>
            </div>
          </div>
          <div className="student-header__actions topbar-actions">
            <button className="button button-secondary" onClick={loadStudentData} type="button">Refresh</button>
            <button className="button button-secondary" onClick={onLogout} type="button">Sign out</button>
          </div>
        </div>
        <WorkspaceNavigation items={STUDENT_NAVIGATION} label="Student navigation" />
      </header>
      {error && <div className="alert alert-error" role="alert">{error}</div>}
      <section className="student-content">
        <article className="panel" id="identity">
          <div className="panel-heading"><div><p className="eyebrow">DIGITAL IDENTITY</p><h2>Your student QR</h2></div></div>
          {studentQr ? <div className="qr-result"><img alt={`QR credential for ${user.student_id}`} src={studentQr} /><a href={studentQr} rel="noreferrer" target="_blank">Open full-size QR</a></div> : <p className="empty-state">Loading your QR credential…</p>}
        </article>
        <article className="panel" id="borrowings">
          <div className="panel-heading"><div><p className="eyebrow">YOUR ACCOUNT</p><h2>Current borrowings</h2></div></div>
          {loans.length === 0 ? <p className="empty-state">You have no active borrowings.</p> : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Book</th><th>Issued</th><th>Due</th></tr></thead>
                <tbody>{loans.map((loan) => (
                  <tr key={loan._id}>
                    <td>{loan.book?.title || loan.bookId}<span className="table-sub">{loan.bookId} · {loan.bookCopyId}</span></td>
                    <td>{new Date(loan.issueDate).toLocaleDateString()}</td>
                    <td>{new Date(loan.dueDate).toLocaleDateString()}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </article>
        <article className="panel" id="recommendations">
          <div className="panel-heading"><div><p className="eyebrow">AI DISCOVERY</p><h2>Recommended for you</h2></div></div>
          {recommendations.length === 0 ? <p className="empty-state">Borrow books to get personalized recommendations.</p> : (
            <ul className="recommendation-list">{recommendations.map((book) => (
              <li key={book.id}>
                <strong>{book.title}</strong>
                <span>{book.author || 'Author not listed'} · {book.category || 'General'}</span>
                <small>{book.recommendation_reason}</small>
              </li>
            ))}</ul>
          )}
        </article>
        <StudentReservations />
        <BookCatalogue title="Find your next read" user={user} />
        <LibraryAssistant />
      </section>
    </main>
  )
}

function App() {
  const [user, setUser] = useState(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let active = true
    restoreSession()
      .then((sessionUser) => {
        if (active) setUser(sessionUser)
      })
      .catch(() => {
        if (active) setUser(null)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => { active = false }
  }, [])

  async function handleLogin(credentials) {
    setUser(await login(credentials))
  }

  async function handleLogout() {
    await logout()
    setUser(null)
  }

  if (loading) return <main className="auth-page"><p className="empty-state">Loading your secure session…</p></main>
  if (!user) return <PublicLanding onEnter={setUser} onLogin={handleLogin} />
  if (user.must_change_password) return <PasswordChangeScreen onComplete={() => setUser(null)} />
  if (user.role === 'student') return <StudentDashboard user={user} onLogout={handleLogout} />
  return <StaffDashboard user={user} onLogout={handleLogout} />
}

export default App
