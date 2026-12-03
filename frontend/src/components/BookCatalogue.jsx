import { useCallback, useEffect, useRef, useState } from 'react'
import { createBookReservation, getBookCategories, getBooks } from '../api'

const PAGE_SIZE = 12

function getSafeImageUrl(value) {
  if (!value) return ''
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return ''
    return url.href
  } catch {
    return ''
  }
}

function getAvailabilityLabel(book) {
  const available = Math.max(0, Number(book.availableCopies ?? ((book.stock || 0) - (book.activeLoans || 0))))
  const physical = Math.max(0, Number(book.physicalCopies ?? book.stock ?? 0))
  const reserved = Math.max(0, Number(book.reservedCopies || 0))
  const borrowed = Math.max(0, Number(book.borrowedCopies || 0))

  if (available > 0) return `${available} available`
  if (physical === 0) return 'No physical copies'

  const statuses = []
  if (reserved > 0) statuses.push(`${reserved} reserved`)
  if (borrowed > 0) statuses.push(`${borrowed} borrowed`)
  if (statuses.length === 0) statuses.push('currently unavailable')
  return `${physical} ${physical === 1 ? 'copy' : 'copies'} · ${statuses.join(' · ')}`
}

function BookCover({ book, className = '' }) {
  const imageUrl = getSafeImageUrl(book.coverUrl)
  const [failedImageUrl, setFailedImageUrl] = useState('')

  if (!imageUrl || failedImageUrl === imageUrl) {
    return (
      <div className={`book-cover book-cover--placeholder ${className}`} aria-label={`No cover image for ${book.title}`}>
        <span aria-hidden="true">{book.title?.slice(0, 1) || 'L'}</span>
        <small>LIBRACORE</small>
      </div>
    )
  }

  const synthetic = book.catalogRecordType?.toUpperCase().includes('SYNTHETIC')
  return (
    <img
      alt={`${synthetic ? 'Illustrative image' : 'Cover image'} for ${book.title}`}
      className={`book-cover ${className}`}
      decoding="async"
      loading="lazy"
      onError={() => setFailedImageUrl(imageUrl)}
      src={imageUrl}
    />
  )
}

function BookDetails({ book, onClose, user, onReserved }) {
  const [closing, setClosing] = useState(false)
  const [reserving, setReserving] = useState(false)
  const [reservationMessage, setReservationMessage] = useState('')
  const [reservationError, setReservationError] = useState('')
  const closeTimer = useRef(null)

  const closeDetails = useCallback(() => {
    setClosing(true)
    closeTimer.current = window.setTimeout(onClose, 180)
  }, [onClose])

  useEffect(() => {
    function closeOnEscape(event) {
      if (event.key === 'Escape') closeDetails()
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => {
      window.removeEventListener('keydown', closeOnEscape)
      window.clearTimeout(closeTimer.current)
    }
  }, [closeDetails])

  const synthetic = book.catalogRecordType?.toUpperCase().includes('SYNTHETIC')
  const available = Math.max(0, book.availableCopies ?? ((book.stock || 0) - (book.activeLoans || 0)))

  return (
    <div className="book-dialog-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget) closeDetails()
    }}>
      <section aria-labelledby="book-details-title" aria-modal="true" className={`book-dialog${closing ? ' is-closing' : ''}`} role="dialog">
        <button aria-label="Close book details" className="book-dialog__close" onClick={closeDetails} type="button">×</button>
        <div className="book-dialog__cover">
          <BookCover book={book} />
          <span className="book-dialog__spine" aria-hidden="true" />
          <span className="book-dialog__pages" aria-hidden="true" />
        </div>
        <div className="book-dialog__content">
          {synthetic && <p className="catalog-badge">SYNTHETIC SAMPLE · ILLUSTRATIVE IMAGE</p>}
          <p className="eyebrow">BOOK DETAILS</p>
          <h2 id="book-details-title">{book.title}</h2>
          <p className="book-details__author">{book.author || 'Author not listed'}</p>
          <p>{book.description || 'No description is available for this catalogue record.'}</p>
          <dl className="book-details__facts">
            <div><dt>Category</dt><dd>{book.category || 'General'}</dd></div>
            <div><dt>Publisher</dt><dd>{book.publisher || 'Not listed'}</dd></div>
            <div><dt>Published</dt><dd>{book.publishedYear || 'Not listed'}</dd></div>
            <div><dt>Language</dt><dd>{book.displayLanguage || ({ en: 'English', da: 'Danish', nl: 'Dutch', fi: 'Finnish', fr: 'French', de: 'German', hu: 'Hungarian', it: 'Italian', nb: 'Norwegian', pt: 'Portuguese', ro: 'Romanian', ru: 'Russian', es: 'Spanish', sv: 'Swedish', tr: 'Turkish' }[book.language] || 'Not listed')}</dd></div>
            <div><dt>ISBN / ID</dt><dd>{book.isbn || book.bookId}</dd></div>
            <div><dt>Available copies</dt><dd>{available} of {Math.max(0, book.physicalCopies ?? book.stock ?? 0)}</dd></div>
            {book.catalogStock > 0 && (
              <div><dt>CSV stock (unverified)</dt><dd>{book.catalogStock}</dd></div>
            )}
          </dl>
          {synthetic && <p className="book-details__notice">This synthetic record and its generic image are for testing; the ISBN and image are not verified as belonging to this title.</p>}
          {book.externalUrl && <p className="book-details__source"><a href={book.externalUrl} rel="noreferrer" target="_blank">View bibliographic source ↗</a></p>}
          {user?.role === 'student' && <div className="book-reservation-action">
            {reservationMessage && <p className="alert alert-success" role="status">{reservationMessage}</p>}
            {reservationError && <p className="alert alert-error" role="alert">{reservationError}</p>}
            <button className="button button-primary" disabled={reserving} onClick={async () => {
              setReserving(true); setReservationError(''); setReservationMessage('')
              try {
                const result = await createBookReservation(book.bookId)
                setReservationMessage(result.data.message)
                onReserved?.()
              } catch (error) { setReservationError(error.message) }
              finally { setReserving(false) }
            }} type="button">{reserving ? 'Reserving…' : 'Reserve / join waitlist'}</button>
          </div>}
        </div>
      </section>
    </div>
  )
}

export default function BookCatalogue({ id = 'catalog', title = 'Explore the catalogue', user = null }) {
  const [searchText, setSearchText] = useState('')
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('')
  const [sort, setSort] = useState('title_asc')
  const [page, setPage] = useState(1)
  const [books, setBooks] = useState([])
  const [categories, setCategories] = useState([])
  const [pagination, setPagination] = useState({ page: 1, pages: 1, total: 0 })
  const [selectedBook, setSelectedBook] = useState(null)
  const [loadedQuery, setLoadedQuery] = useState('')
  const [error, setError] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const queryKey = `${search}\u0000${category}\u0000${sort}\u0000${page}`
  const loading = loadedQuery !== queryKey

  useEffect(() => {
    const refreshCatalogue = () => setRefreshKey((value) => value + 1)
    window.addEventListener('libracore:catalog-updated', refreshCatalogue)
    return () => window.removeEventListener('libracore:catalog-updated', refreshCatalogue)
  }, [])

  useEffect(() => {
    let active = true
    getBookCategories()
      .then(({ data }) => {
        if (active) setCategories(data)
      })
      .catch((requestError) => {
        if (active) setError(requestError.message)
      })
    return () => { active = false }
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearch(searchText.trim())
      setPage(1)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [searchText])

  useEffect(() => {
    let active = true
    getBooks({ search, category, sort, page, limit: PAGE_SIZE })
      .then((result) => {
        if (!active) return
        setBooks(result.data)
        setPagination(result.pagination)
        setError('')
      })
      .catch((requestError) => {
        if (active) setError(requestError.message)
      })
      .finally(() => {
        if (active) setLoadedQuery(queryKey)
      })
    return () => { active = false }
  }, [search, category, sort, page, queryKey, refreshKey])

  return (
    <section className="panel catalogue-panel" id={id}>
      <div className="panel-heading catalogue-heading">
        <div>
          <p className="eyebrow">DISCOVER SOMETHING GOOD</p>
          <h2>{title}</h2>
          <p className="panel-copy">Search books and metadata from the library catalogue.</p>
        </div>
        <span className="live-pill">{pagination.total.toLocaleString()} TITLES</span>
      </div>
      <div className="catalogue-filters">
        <label className="catalogue-search">
          <span className="visually-hidden">Search title, author or ISBN</span>
          <input
            onChange={(event) => setSearchText(event.target.value)}
            placeholder="Search title, author or ISBN"
            type="search"
            value={searchText}
          />
        </label>
        <label>
          <span className="visually-hidden">Filter by category</span>
          <select onChange={(event) => { setCategory(event.target.value); setPage(1) }} value={category}>
            <option value="">All categories</option>
            {categories.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </label>
        <label>
          <span className="visually-hidden">Sort catalogue</span>
          <select onChange={(event) => { setSort(event.target.value); setPage(1) }} value={sort}>
            <option value="title_asc">Title A–Z</option>
            <option value="title_desc">Title Z–A</option>
            <option value="author_asc">Author A–Z</option>
            <option value="year_desc">Newest publication</option>
          </select>
        </label>
      </div>
      {error && <div className="alert alert-error" role="alert">{error}</div>}
      {loading ? <p className="empty-state" role="status">Finding books…</p> : books.length === 0 ? (
        <p className="empty-state">
          {pagination.total === 0 && !search && !category
            ? 'The catalogue is ready, but no books have been imported yet. Ask your library administrator to use Discover genuine books or Catalogue CSV import.'
            : 'No titles match those filters.'}
        </p>
      ) : (
        <div className="book-grid">
          {books.map((book) => {
            const available = Math.max(0, book.availableCopies ?? ((book.stock || 0) - (book.activeLoans || 0)))
            const synthetic = book.catalogRecordType?.toUpperCase().includes('SYNTHETIC')
            return (
              <button className="book-card" key={book.bookId} onClick={() => setSelectedBook(book)} type="button">
                <span className="book-card__visual">
                  <BookCover book={book} />
                  {synthetic && <span className="catalog-badge">SAMPLE</span>}
                </span>
                <span className="book-card__copy">
                  <span className="book-card__category">{book.category || 'General'}</span>
                  <strong>{book.title}</strong>
                  <span className="book-card__author">{book.author || 'Author not listed'}</span>
                  <span className={`availability ${available > 0 ? 'availability--yes' : 'availability--no'}`}>
                    {getAvailabilityLabel(book)}
                  </span>
                </span>
              </button>
            )
          })}
        </div>
      )}
      <div className="catalogue-pagination">
        <span>Page {pagination.page || page} of {Math.max(1, pagination.pages || 1)}</span>
        <div>
          <button className="button button-secondary" disabled={page <= 1 || loading} onClick={() => setPage((value) => value - 1)} type="button">Previous</button>
          <button className="button button-secondary" disabled={page >= (pagination.pages || 1) || loading} onClick={() => setPage((value) => value + 1)} type="button">Next</button>
        </div>
      </div>
      {selectedBook && <BookDetails book={selectedBook} onClose={() => setSelectedBook(null)} user={user} onReserved={() => { window.dispatchEvent(new Event('libracore:reservation-updated')); setRefreshKey((value) => value + 1) }} />}
    </section>
  )
}
