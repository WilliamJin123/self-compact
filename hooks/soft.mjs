// Soft search for Recall: the texts closest to some words, best first. Not every word must match, and typos are allowed.
// BM25 comes from the word index that chat-index.mjs fills (SQLite's FTS5). This file ranks: it writes nothing.
import { PER } from './chat-index.mjs'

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

// The words of the user's messages long enough to hold a typo: a typo of theirs is looked for even when the word itself is common.
export const typedWords = text => [...new Set(text.toLowerCase().match(WORD) ?? [])].filter(w => w.length > 4 && w.length < 30)

// { hits, seen, total, spelled }. scope: { all: FTS query for its texts, in: q => the same for a query inside it }.
// visible(doc): the chat still has that text in view. skip(doc): never shown (the message that asks, a fenced chat).
export const search = (db, query, scope, { limit, width, visible = () => false, skip = () => false }) => {
  const words = wordsOf(query)
  const total = scope.all ? db.prepare('select count(*) n from word where word match ?').get(scope.all).n : db.prepare('select count(*) n from word_docsize').get().n
  if (!words.length || !total) return { hits: [], seen: [], total: 0 }
  const find = db.prepare('select rowid r from word where word match ?')
  const rowsOf = q => find.all(scope.in(q)).map(x => x.r)
  const idf = n => Math.log(1 + (total - n + 0.5) / (n + 0.5))
  const starting = (table, col, w) => db.prepare(`select ${col} w from ${table} where ${col} >= ? and ${col} < ?`).all(w[0], String.fromCodePoint(w.codePointAt(0) + 1)).map(x => x.w)
  const spelled = {}
  const terms = words.map(w => {
    const q = `"${w}"${w.length > 3 ? '*' : ''}`
    const rows = new Set(rowsOf(q))
    const near = []
    if (w.length > 3 && !/\d/.test(w)) {
      const max = w.length > 7 ? 2 : 1
      const off = x => x === w || x.startsWith(w) ? 9 : Math.min(edits(w, x, max), edits(stem(w), x, 1))
      const pick = (list, most, ok) => {
        for (const [x] of list.map(x => [x, off(x)]).filter(x => x[1] <= max).sort((a, b) => a[1] - b[1]).slice(0, 60)) {
          if (near.length >= most) break
          const got = rowsOf(`"${x}"`)
          if (got.length && ok(got.length)) { near.push(x); for (const r of got) rows.add(r) }
        }
      }
      if (rows.size < RARE) pick(starting('vocab', 'term', w), 12, () => true)
      else if (w.length > 4) pick(starting('typed', 'w', w), 6, n => n < RARE)
      if (near.length) spelled[w] = near
    }
    return { w, q: [q, ...near.map(x => `"${x}"`)], rows, idf: idf(rows.size) }
  })
  // a name such as test-board.json or PORT=3055 also counts as a whole
  const names = list(query, NAME).map(n => ({ w: n, rows: new Set(rowsOf(`"${n.replace(/[^\p{L}\p{N}]+/gu, ' ')}"*`)) }))
    .filter(n => n.rows.size).map(n => ({ ...n, idf: idf(n.rows.size) }))
  const all = [...terms, ...names]
  const sum = all.reduce((s, t) => s + t.idf, 0)
  const docOf = db.prepare('select d.id, d.uuid, d.at, d.chapter, d.kind, d.off, d.file, f.source, f.chat, f.path from doc d join file f on f.id = d.file where d.id = ?')
  const docs = new Map(), top = new Map() // top: each text's best piece
  for (const { r, s } of db.prepare('select rowid r, -bm25(word, 1, 0) s from word where word match ? order by s desc limit 3000').all(scope.in(terms.flatMap(t => t.q).join(' OR ')))) {
    const id = Math.floor(r / PER)
    if (!docs.has(id)) docs.set(id, docOf.get(id))
    const doc = docs.get(id)
    const part = all.reduce((n, t) => n + (t.rows.has(r) ? t.idf : 0), 0) / sum
    const score = (s + names.reduce((n, t) => n + (t.rows.has(r) ? t.idf : 0), 0)) * (0.3 + 0.7 * part) * (KIND[doc.kind.split(':')[0]] ?? 1)
    if (!(top.get(id)?.score >= score)) top.set(id, { doc, r, part, score, missing: terms.filter(t => !t.rows.has(r)).map(t => t.w) })
  }
  const ranked = [...top.values()].sort((a, b) => b.score - a.score || String(b.doc.at).localeCompare(String(a.doc.at)))
  // a text with few of the words is noise, and more so beside one that has them all
  const floor = Math.max(0.34, 0.5 * ranked.reduce((m, x) => Math.max(m, x.part), 0))
  const good = ranked.filter(x => x.part >= floor)
  const textOf = db.prepare('select text from doc where id = ?')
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
      const { text } = textOf.get(x.doc.id)
      const piece = pieces(text)[x.r % PER] ?? text
      if (!skip(x.doc) && fresh(piece)) out.push({ doc: x.doc, size: text.length, ...(x.missing.length ? { missing: x.missing } : {}), text: best(piece, marks, size) })
    }
    return out
  }
  const seen = take(good.filter(x => visible(x.doc) && x.part >= 0.6), 3, 160)
  const older = good.filter(x => !visible(x.doc))
  return { hits: take(older, limit, width), seen, total: older.length, ...(Object.keys(spelled).length ? { spelled } : {}) }
}
