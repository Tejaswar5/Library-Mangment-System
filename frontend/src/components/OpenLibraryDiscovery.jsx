import { useState } from 'react'
import { importOpenLibraryBooks, searchOpenLibrary } from '../api'

export default function OpenLibraryDiscovery() {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState([])
  const [selected, setSelected] = useState([])
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  async function search(event) {
    event.preventDefault()
    if (query.trim().length < 2 || busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await searchOpenLibrary(query.trim(), 1, 10)
      setResults(result.data)
      setSelected([])
      if (!result.data.length) setNotice('No matching Open Library records were found.')
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  function toggle(book) {
    setSelected((current) => current.some((item) => item.key === book.key)
      ? current.filter((item) => item.key !== book.key)
      : [...current, book].slice(0, 20))
  }

  async function importSelected() {
    if (!selected.length || busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await importOpenLibraryBooks(selected)
      setNotice(`${result.data.imported} Open Library source record(s) added; ${result.data.skipped} already existed. No physical copies were fabricated.`)
      setSelected([])
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <article className="panel open-library-panel">
      <div className="panel-heading">
        <div><p className="eyebrow">REAL-WORLD CATALOGUE</p><h2>Discover genuine books</h2></div>
        <span className="live-pill">OPEN LIBRARY</span>
      </div>
      <p className="panel-copy">Search Open Library and selectively add source-linked bibliographic records with individual cover identifiers. Records are community-maintained and should be reviewed; search is admin-initiated, with no bulk harvesting.</p>
      <form className="open-library-search" onSubmit={search}>
        <input aria-label="Search Open Library" maxLength={100} minLength={2} onChange={(event) => setQuery(event.target.value)} placeholder="Search a title, author or subject" value={query} />
        <button className="button button-secondary" disabled={busy || query.trim().length < 2} type="submit">{busy ? 'Searching…' : 'Search books'}</button>
      </form>
      {error && <div className="alert alert-error" role="alert">{error}</div>}
      {notice && <div className="alert alert-success" role="status">{notice}</div>}
      {results.length > 0 && (
        <>
          <div className="open-library-results">
            {results.map((book) => {
              const checked = selected.some((item) => item.key === book.key)
              const cover = book.coverId ? `https://covers.openlibrary.org/b/id/${book.coverId}-M.jpg?default=false` : ''
              return (
                <label className={`open-library-result${checked ? ' is-selected' : ''}`} key={book.key}>
                  <input checked={checked} onChange={() => toggle(book)} type="checkbox" />
                  {cover ? <img alt={`Cover for ${book.title}`} loading="lazy" onError={(event) => { event.currentTarget.style.visibility = 'hidden' }} src={cover} /> : <span className="open-library-placeholder">No cover</span>}
                  <span className="open-library-result__copy">
                    <strong>{book.title}</strong>
                    <small>{book.authors?.join(', ') || 'Author not listed'}</small>
                    <small>{book.publishedYear || 'Year unknown'} · {book.subjects?.[0] || 'General'}</small>
                    <a href={book.openLibraryUrl} onClick={(event) => event.stopPropagation()} rel="noreferrer" target="_blank">Open Library record</a>
                    {!book.coverId && <em>Cover unavailable from source</em>}
                  </span>
                </label>
              )
            })}
          </div>
          <div className="open-library-actions">
            <span>{selected.length} selected · maximum 20 per import</span>
            <button className="button button-primary" disabled={busy || selected.length === 0} onClick={importSelected} type="button">{busy ? 'Importing…' : `Import ${selected.length} selected`}</button>
          </div>
        </>
      )}
      <p className="panel-copy open-library-attribution">Bibliographic records and cover images are provided by <a href="https://openlibrary.org/" rel="noreferrer" target="_blank">Open Library</a>. Some records may lack an ISBN or cover. Imported records start with zero physical copies.</p>
    </article>
  )
}
