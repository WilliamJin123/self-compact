// Soft search for Recall: the texts closest to some words, best first. Not every word must match, and typos are allowed.
// BM25 comes from SQLite's FTS5, which Node holds (node:sqlite). The index is made for one search, in a temp file that SQLite removes.

// null: this host has no SQLite with FTS5. The caller then searches for the exact words.
export const open = () => {
  const warn = process.emitWarning
  try {
    process.emitWarning = () => {} // Node calls node:sqlite experimental on stderr, which is pi's screen
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
    const db = new DatabaseSync('')
    db.exec(`pragma journal_mode = off; pragma synchronous = off;
      create virtual table t using fts5(text, doc unindexed, tokenize = 'porter unicode61');
      create virtual table v using fts5vocab(t, row); begin`)
    return db
  } catch { return null } finally { process.emitWarning = warn }
}

const WORD = /[\p{L}\p{N}]+/gu
const NAME = /[\p{L}\p{N}]+(?:[-._/@:=][\p{L}\p{N}]+)+/gu
const STOP = new Set('the an of to in on and or for is it this that with was you we my me at be do so if'.split(' '))
const list = (s, re) => [...new Set(s.toLowerCase().match(re) ?? [])]
export const wordsOf = q => list(q, WORD).filter(w => w.length > 1 && !STOP.has(w))

// A long text is ranked in pieces, so one good paragraph in a big output still wins.
const PIECE = 900
export const pieces = text => {
  if (text.length <= PIECE * 1.4) return [text]
  const out = []
  let cur = ''
  for (const line of text.split('\n'))
    for (let i = 0; i < Math.max(1, line.length); i += PIECE) {
      const p = line.slice(i, i + PIECE)
      if (cur && cur.length + p.length > PIECE) { out.push(cur); cur = '' }
      cur += (cur ? '\n' : '') + p
    }
  if (cur) out.push(cur)
  return out
}

// Edits between two words (a swap of neighbours is one), or 9 once over max.
export const edits = (a, b, max) => {
  if (Math.abs(a.length - b.length) > max) return 9
  let old = [], prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) {
      let n = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] !== b[j - 1]))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) n = Math.min(n, old[j - 2] + 1)
      row.push(n)
    }
    if (Math.min(...row) > max) return 9
    old = prev; prev = row
  }
  return prev[b.length]
}
const stem = w => (w.length > 4 ? w.replace(/(?:ing|ed|es|s)$/, '').replace(/e$/, '') : w)

// The user's words count most, then the model's; a recap repeats what a message says better.
const KIND = { user: 1.6, assistant: 1.15, tool: 1, result: 0.9, summary: 0.7, notice: 0.6 }
const RARE = 3 // a word in fewer pieces than this may be a typo, here or there
const kindOf = d => d.kind.split(':')[0]

// The part of a text that holds the most of the words.
const best = (text, words, width) => {
  if (text.length <= width) return text
  const low = text.toLowerCase()
  const at = words.flatMap(w => { const o = []; for (let i = low.indexOf(w); i >= 0 && o.length < 50; i = low.indexOf(w, i + 1)) o.push([i, w]); return o }).sort((a, b) => a[0] - b[0])
  let from = 0, most = 0
  for (const [i] of at) {
    const n = new Set(at.filter(([j]) => j >= i && j < i + width * 0.8).map(x => x[1])).size
    if (n > most) { most = n; from = i }
  }
  const s = Math.max(0, Math.min(text.length - width, from - Math.floor(width / 8)))
  return `${s ? '[…] ' : ''}${text.slice(s, s + width).trim()}${s + width < text.length ? ' […]' : ''}`
}

// add each text, then search once: { hits, seen, total, spelled }.
// visible(doc): the session still has that text in view. skip(doc): never shown (the words of the message that asks).
export const softIndex = db => {
  const put = db.prepare('insert into t values (?, ?)')
  const docs = []
  const typed = new Set() // words of the user's messages: their typos are looked for even when the word itself is common
  const add = (doc, text) => {
    if (!text) return
    if (doc.kind === 'user') for (const w of text.toLowerCase().match(WORD) ?? []) if (w.length > 4 && w.length < 30) typed.add(w)
    for (const p of pieces(text)) put.run(p, docs.length)
    docs.push(doc)
  }
  const search = (query, { limit, width, visible = () => false, skip = () => false }) => {
    db.exec('commit')
    const words = wordsOf(query)
    const total = db.prepare('select count(*) n from t').get().n
    if (!words.length || !total) return { hits: [], seen: [], total: 0 }
    const find = db.prepare('select rowid r from t where t match ?')
    const rowsOf = match => find.all(match).map(x => x.r)
    const idf = n => Math.log(1 + (total - n + 0.5) / (n + 0.5))
    const spelled = {}
    let vocab
    const terms = words.map(w => {
      const q = `"${w}"${w.length > 3 ? '*' : ''}`
      const rows = new Set(rowsOf(q))
      const near = []
      if (w.length > 3 && !/\d/.test(w)) {
        const max = w.length > 7 ? 2 : 1
        const close = x => x !== w && x[0] === w[0] && !x.startsWith(w) && Math.min(edits(w, x, max), edits(stem(w), x, 1)) <= max
        if (rows.size < RARE) {
          vocab ??= db.prepare('select term from v').all().map(x => x.term)
          near.push(...vocab.filter(close).slice(0, 12))
        } else if (w.length > 4) near.push(...[...typed].filter(x => close(x) && rowsOf(`"${x}"`).length < RARE).slice(0, 6))
        if (near.length) { spelled[w] = near; for (const r of rowsOf(near.map(x => `"${x}"`).join(' OR '))) rows.add(r) }
      }
      return { w, q: [q, ...near.map(x => `"${x}"`)], rows, idf: idf(rows.size) }
    })
    // a name such as test-board.json or PORT=3055 also counts as a whole
    const names = list(query, NAME).map(n => ({ w: n, rows: new Set(rowsOf(`"${n.replace(/[^\p{L}\p{N}]+/gu, ' ')}"*`)) }))
      .filter(n => n.rows.size).map(n => ({ ...n, idf: idf(n.rows.size) }))
    const all = [...terms, ...names]
    const sum = all.reduce((s, t) => s + t.idf, 0)
    const top = new Map() // each doc's best piece
    for (const { r, doc, s } of db.prepare('select rowid r, doc, -bm25(t) s from t where t match ? order by bm25(t) limit 3000').all(terms.flatMap(t => t.q).join(' OR '))) {
      const got = all.filter(t => t.rows.has(r))
      const part = got.reduce((n, t) => n + t.idf, 0) / sum
      const score = (s + names.reduce((n, t) => n + (t.rows.has(r) ? t.idf : 0), 0)) * (0.3 + 0.7 * part) * (KIND[kindOf(docs[doc])] ?? 1)
      if (!(top.get(doc)?.score >= score)) top.set(doc, { doc: docs[doc], r, part, score, missing: terms.filter(t => !t.rows.has(r)).map(t => t.w) })
    }
    const ranked = [...top.values()].sort((a, b) => b.score - a.score || String(b.doc.at).localeCompare(String(a.doc.at)))
    // a text with few of the words is noise, and more so beside one that has them all
    const floor = Math.max(0.34, 0.5 * ranked.reduce((m, x) => Math.max(m, x.part), 0))
    const good = ranked.filter(x => x.part >= floor && !skip(x.doc))
    const textOf = db.prepare('select text from t where rowid = ?')
    const marks = terms.flatMap(t => [stem(t.w), ...(spelled[t.w] ?? [])])
    const kept = []
    const fresh = text => { // the same lines come back in later recaps and reads: once is enough
      const set = new Set(text.toLowerCase().match(WORD) ?? [])
      // of about the same length, or a short quote would hide in any long text
      const same = kept.some(k => { let n = 0; for (const w of set) if (k.has(w)) n++; return n > 0.8 * set.size && set.size > 0.5 * k.size })
      if (!same) kept.push(set)
      return !same
    }
    const take = (from, max, size) => {
      const out = []
      for (const x of from) {
        if (out.length >= max) break
        const text = textOf.get(x.r).text
        if (fresh(text)) out.push({ ...x.doc, ...(x.missing.length ? { missing: x.missing } : {}), text: best(text, marks, size) })
      }
      return out
    }
    const seen = take(good.filter(x => visible(x.doc) && x.part >= 0.6), 3, 160)
    const older = good.filter(x => !visible(x.doc))
    return { hits: take(older, limit, width), seen, total: older.length, ...(Object.keys(spelled).length ? { spelled } : {}) }
  }
  return { add, search, close: () => db.close() }
}
