// recall: search a Claude Code or pi session's full transcript, compacted parts included. Read only. The Recall tool runs it (register.tsx, pi/main.ts).
// Sources: <project>/<session>.jsonl, its subagents/*.jsonl, its tool-results/* (outputs too big for the transcript).
// pi: the caller passes `file`, its session file; subagents are the .jsonl files in the folder beside it named after the session id.
// Words: a soft search (soft.mjs), best match first. A pattern, a session over SOFT_BYTES and a host without SQLite: an exact scan, newest first.
// The exact scan for words reads raw bytes and parses only a line that can match (a session with images reaches 12 GB).
// What the session still has in view comes back as short pointers (`visible`), so a hit is always text it lost.
// Past the time budget it stops and says what it did not search. Chapter = compactions before the turn.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { open as openIndex, softIndex, wordsOf } from './soft.mjs'

export const PROJECTS = home => join(process.env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'projects')

// the session's transcript, in any project folder
export const transcriptOf = (home, session) => {
  const root = PROJECTS(home)
  if (!existsSync(root)) return null
  for (const d of readdirSync(root)) {
    const f = join(root, d, `${session}.jsonl`)
    if (existsSync(f)) return { file: f, dir: join(root, d, session) }
  }
  return null
}

// a pi session file: subagent sessions sit in <dir>/<session id>/
export const piTranscript = (file, session) => existsSync(file) ? { file, dir: join(dirname(file), session), subs: join(dirname(file), session) } : null

const textOf = c => typeof c === 'string' ? c : (c ?? []).filter(x => x.type === 'text').map(x => x.text).join('\n')
const callText = i => typeof i.command === 'string' ? `${i.description ? `# ${i.description}\n` : ''}${i.command}` : JSON.stringify(i, null, 1)

// one entry of a pi session, as blocks. A compaction entry holds its recap.
const piBlocks = d => {
  if (d.type === 'compaction') return [{ kind: 'compaction', text: '' }, { kind: 'summary', text: d.summary ?? '' }]
  if (d.type === 'custom_message') return [{ kind: 'notice', text: textOf(d.content) }]
  const m = d.message ?? {}
  if (m.role === 'user') return [{ kind: 'user', text: textOf(m.content) }]
  if (m.role === 'toolResult') return m.toolName === 'Recall' ? [] : [{ kind: 'result', text: textOf(m.content) }]
  if (m.role === 'bashExecution') return [{ kind: 'user', text: `!${m.command}\n${m.output ?? ''}` }]
  if (m.role !== 'assistant') return []
  const out = []
  for (const b of m.content ?? []) {
    if (b.type === 'text') out.push({ kind: 'assistant', text: b.text })
    else if (b.type === 'toolCall' && b.name !== 'Recall') out.push({ kind: `tool:${b.name}`, text: callText(b.arguments ?? {}) })
  }
  return out
}
const PI = new Set(['message', 'compaction', 'custom_message'])

// the Recall tool's name in each host
const OWN = new Set(['Recall', 'mcp__self-compact__Recall'])
const OWN_CALL = '"name":"mcp__self-compact__Recall"'

// searchable blocks of one record: [{ kind, text }]; echoes collects Recall's call ids, to skip their results
export const blocksOf = (d, echoes) => {
  if (PI.has(d.type)) return piBlocks(d)
  if (d.type === 'system' && d.subtype === 'compact_boundary') return [{ kind: 'compaction', text: '' }]
  if (d.type !== 'user' && d.type !== 'assistant') return []
  const c = d.message?.content
  if (typeof c === 'string') return [{ kind: d.isCompactSummary ? 'summary' : d.type, text: c }]
  const out = []
  for (const b of c ?? []) {
    if (b.type === 'text') out.push({ kind: d.isCompactSummary ? 'summary' : d.type, text: b.text })
    else if (b.type === 'tool_use') {
      const i = b.input ?? {}
      // a recall call is not a memory: skip it
      if (OWN.has(b.name)) { echoes?.add(b.id); continue }
      if (b.name === 'Bash' && /\b(peers recall|recall\.mjs)\b/.test(i.command ?? '')) continue
      out.push({ kind: `tool:${b.name}`, text: callText(i) })
    }
    else if (b.type === 'tool_result' && !echoes?.has(b.tool_use_id)) {
      out.push({ kind: 'result', text: textOf(b.content) })
    }
  }
  return out
}

// needle: a RegExp that finds candidate lines in the raw bytes; none = every line is a candidate
const matcher = (terms, regex) => {
  if (regex) {
    const re = new RegExp(terms.join(' '), 'i')
    return { raw: () => true, test: t => re.test(t), first: t => t.search(re) }
  }
  const low = terms.map(t => t.toLowerCase())
  // raw JSON bytes: escapes and non-ASCII differ from the text, so only plain terms prefilter
  const plain = low.filter(t => /^[ !#-[\]-~]+$/.test(t)).sort((a, b) => b.length - a.length)
  const res = plain.map(t => new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'))
  return {
    needle: res[0] && new RegExp(res[0].source, 'gi'),
    raw: line => res.every(r => r.test(line)),
    test: t => { const l = t.toLowerCase(); return low.every(x => l.includes(x)) },
    first: t => t.toLowerCase().indexOf(low[0]),
  }
}

const snip = (text, at, width) => {
  if (text.length <= width) return text
  const s = Math.max(0, Math.min(text.length - width, at - Math.floor(width / 3)))
  return `${s ? '[…] ' : ''}${text.slice(s, s + width).trim()}${s + width < text.length ? ' […]' : ''}`
}

// records with no text of the talk (request copies, snapshots): type first on the line
const SKIP = /^\{"type":"(?!(?:user|assistant|system|message|compaction|custom_message)")/
const isBoundary = (line, head) => head.startsWith('{"type":"compaction"') || line.includes('"subtype":"compact_boundary"')
const parse = line => { try { return JSON.parse(line) } catch { return null } }

const CHUNK = 16 << 20
// Whole lines of a file in blocks: { raw: latin1 (one char per byte), at: file offset, buf }. A missing file has none.
async function* blocks(file, late = () => false) {
  const fh = await open(file).catch(() => null)
  if (!fh) return
  try {
    // one buffer per file, no larger than the file: a reader is done with a block before the next read
    const b = Buffer.allocUnsafe(Math.min(CHUNK, (await fh.stat()).size + 1))
    let rest = Buffer.alloc(0), pos = 0
    while (!late()) {
      const { bytesRead } = await fh.read(b, 0, b.length, pos)
      const got = b.subarray(0, bytesRead)
      const all = rest.length ? Buffer.concat([rest, got]) : got
      const at = pos - rest.length
      pos += bytesRead
      const end = bytesRead ? got.lastIndexOf(10) : got.length
      if (bytesRead && end < 0) { rest = rest.length ? all : Buffer.from(all); continue } // a line longer than a chunk; b is written over
      const cut = bytesRead ? all.length - got.length + end + 1 : all.length
      if (cut) yield { buf: all.subarray(0, cut), raw: all.latin1Slice(0, cut), at }
      if (!bytesRead) return
      rest = Buffer.from(all.subarray(cut))
    }
  } finally { await fh.close() }
}
// [start, end] of each line that holds a match of one of the needles, in order
const linesAt = (raw, needles) => {
  const at = new Map()
  for (const re of needles) {
    re.lastIndex = 0
    for (let m; (m = re.exec(raw)); ) {
      const s = raw.lastIndexOf('\n', m.index) + 1
      const e = raw.indexOf('\n', m.index)
      at.set(s, e < 0 ? raw.length : e)
      if (e < 0) break
      re.lastIndex = e + 1
    }
  }
  return [...at].sort((a, b) => a[0] - b[0])
}

// One transcript file: each searchable block, oldest first. m: parse only the lines it can match; none: every line.
// links, when given, gets each entry's parent, for visibleOf.
const STAMP = /"subtype":"compact_boundary"|"name":"mcp__self-compact__Recall"|^\{"type":"compaction"/gm
const tick = () => new Promise(done => setImmediate(done))
async function scan(file, source, m, late, each, links) {
  let chapter = 0, since = 0
  const needles = m?.needle ? [m.needle, STAMP] : [/^./gm]
  const echoes = new Set()
  for await (const { buf, raw } of blocks(file, late)) {
    for (const [s, e] of linesAt(raw, needles)) {
      const head = raw.slice(s, Math.min(e, s + 300))
      if (SKIP.test(head) && !(links && head.startsWith('{"type":"') && links.pi)) continue
      const line = raw.slice(s, e)
      // a Recall call is read even with no match: its id names the result to skip
      if (m && !isBoundary(line, head) && !line.includes(OWN_CALL) && !m.raw(line)) continue
      const d = parse(buf.toString('utf8', s, e))
      if (!d) continue
      links?.add(d)
      for (const b of blocksOf(d, echoes)) {
        if (b.kind === 'compaction') { chapter++; continue }
        each({ source, uuid: d.uuid ?? d.id, at: d.timestamp, chapter, kind: b.kind, size: b.text.length }, b.text)
        // pi runs this in its own process: let it draw
        if ((since += b.text.length) > 2e6) { since = 0; await tick() }
      }
    }
  }
  return chapter
}

// What the session can still see: from its last entry back to the last compaction, and what that one kept.
// Entries of a branch the user rewound are not on that path. own: the model's message that asks, as it is being written.
const linksOf = pi => {
  const all = new Map()
  let last
  return {
    pi,
    add: d => {
      const id = d.uuid ?? d.id
      if (!id || d.type === 'session' || d.isSidechain) return
      const role = d.message?.role
      all.set(id, { up: d.parentUuid ?? d.parentId, said: role === 'assistant', heard: role === 'user' || role === 'toolResult', result: d.type === 'user' && !!d.toolUseResult, fold: d.type === 'compaction', kept: d.firstKeptEntryId })
      last = id
    },
    view: () => {
      const seen = new Set(), own = new Set()
      let id = last, asking = true
      for (; all.has(id); id = all.get(id).up) {
        const e = all.get(id)
        if (seen.has(id)) break
        seen.add(id)
        if (e.heard) asking = false
        if (asking && e.said) own.add(id)
        if (!e.fold) continue
        const tail = []
        for (let k = e.up; e.kept && all.has(k) && tail.length < all.size; k = all.get(k).up) {
          tail.push(k)
          if (k === e.kept) { for (const x of tail) seen.add(x); break }
        }
        break
      }
      // Claude Code hangs the results of parallel calls beside the path
      for (const [k, e] of all) if (e.result && seen.has(e.up)) seen.add(k)
      return { seen, own }
    },
  }
}

const mtime = f => { try { return statSync(f).mtimeMs } catch { return 0 } }
// subagent transcripts, workflow ones in folders below included, the newest first: { id, file }
const subsOf = t => {
  const root = t.subs ?? join(t.dir, 'subagents')
  if (!existsSync(root)) return []
  return readdirSync(root, { recursive: true })
    .filter(f => f.endsWith('.jsonl'))
    .map(f => ({ id: f.slice(0, -6), file: join(root, f) }))
    .map(x => ({ ...x, at: mtime(x.file) }))
    .sort((a, b) => b.at - a.at)
}

const SOFT_BYTES = 3e9
const size = f => { try { return statSync(f).size } catch { return 0 } }

// recall({ home, session, file, terms, regex, limit, width, subagents, results, all, budgetMs })
//   → { session, file, chapters, partial?, note?, spelled?, visible?: [short pointers], total, hits }
// all: nothing is in view (a subagent asks: it does not see the main session).
export async function recall({ home, session, file, terms, regex = false, limit, width = 600, subagents = true, results = true, all = false, budgetMs = 90_000 }) {
  const t = file ? piTranscript(file, session) : transcriptOf(home, session)
  if (!t) return { session, error: 'no transcript for this session' }
  let m
  try { m = matcher(terms, regex) } catch (e) { return { session, error: `bad regex: ${e.message}. Escape it, or search plain words.` } }
  const subs = subagents ? subsOf(t) : []
  const end = performance.now() + budgetMs
  const late = () => performance.now() > end
  const base = { session, file: t.file }

  // every text of the session, to `each`; what the time did not allow, in missed
  const read = async (pick, each, links) => {
    const missed = []
    const chapters = await scan(t.file, 'main', pick, late, each, links)
    if (late()) missed.push('the end of the main transcript')
    const tr = join(t.dir, 'tool-results')
    if (results && existsSync(tr))
      for (const f of readdirSync(tr)) {
        if (late()) { missed.push('some tool-result files'); break }
        const p = join(tr, f)
        let text, at
        try { text = readFileSync(p); at = statSync(p).mtime.toISOString() } catch { continue }
        if (text.subarray(0, 1024).includes(0)) continue // an image or another binary
        text = text.toString('utf8')
        each({ source: `tool-result:${f}`, uuid: null, at, chapter: null, kind: 'result', size: text.length, path: p }, text)
      }
    let done = 0
    for (const s of subs) {
      if (late()) break
      await scan(s.file, `subagent:${s.id}`, pick, late, each)
      if (!late()) done++
    }
    if (done < subs.length) missed.push(`${subs.length - done} of ${subs.length} subagent transcripts (the oldest)`)
    return { chapters, ...(missed.length ? { partial: `stopped after ${Math.round(budgetMs / 1000)} s; not searched: ${missed.join(', ')}` } : {}) }
  }
  const viewOf = links => {
    const { seen, own } = all ? { seen: new Set(), own: new Set() } : links.view()
    return { visible: d => d.source === 'main' && seen.has(d.uuid), mine: d => d.source === 'main' && own.has(d.uuid) }
  }
  const shown = seen => (seen.length ? { visible: seen } : {})

  const soft = async query => {
    if (!wordsOf(query).length || [t.file, ...subs.map(s => s.file)].reduce((n, f) => n + size(f), 0) > SOFT_BYTES) return
    const db = openIndex()
    if (!db) return
    try {
      const index = softIndex(db)
      const links = linksOf(!!file)
      const got = await read(null, index.add, links)
      const { visible, mine } = viewOf(links)
      const { seen, ...r } = index.search(query, { limit: limit ?? 8, width, visible, skip: mine })
      return { ...base, ...got, ...shown(seen), ...r }
    } finally { db.close() }
  }
  const exact = async () => {
    const hits = []
    const links = regex ? linksOf(!!file) : null
    const got = await read(m, (d, text) => { if (m.test(text)) hits.push({ ...d, text: snip(text, m.first(text), width) }) }, links)
    hits.sort((a, b) => String(b.at).localeCompare(String(a.at)))
    if (!links) return { ...base, ...got, total: hits.length, hits: hits.slice(0, limit ?? 8) }
    const { visible, mine } = viewOf(links)
    const older = hits.filter(h => !visible(h))
    const seen = hits.filter(h => visible(h) && !mine(h)).slice(0, 3).map(h => ({ ...h, text: h.text.slice(0, 160) }))
    return { ...base, ...got, ...shown(seen), total: older.length, hits: older.slice(0, limit ?? 8) }
  }

  const first = await (regex ? exact() : soft(terms.join(' ')))
  if (first && (first.hits.length || first.visible || first.partial)) return first
  // nothing: a pattern is tried as words, and words as exact text (a piece of a longer word, a script with no spaces)
  const second = await (regex ? soft(terms.join(' ').replace(/\\[a-zA-Z]|[\\^$.*+?()[\]{}|]/g, ' ')) : exact())
  if (!second?.hits.length && !second?.visible) return first ?? second
  return regex ? { note: 'No text matches the pattern. These are the closest to its words.', ...second } : second
}

// one turn in full, with `n` turns each side (same file, by uuid)
export async function around({ home, session, file: piFile, uuid, n = 2, source = 'main' }) {
  const t = piFile ? piTranscript(piFile, session) : transcriptOf(home, session)
  if (!t) return { session, error: 'no transcript for this session' }
  const file = source.startsWith('subagent:') ? subsOf(t).find(s => s.id === source.slice(9))?.file : t.file
  if (!file) return { session, error: `no source ${source}` }
  let chapter = 0, after = -1 // after: turns kept past the hit
  const turns = []
  const turnOf = line => {
    const d = parse(line)
    const bs = d ? blocksOf(d).filter(b => b.kind !== 'compaction') : []
    return bs.length ? { uuid: d.uuid ?? d.id, at: d.timestamp, blocks: bs } : null
  }
  let past = [] // the last lines before this one, unparsed: { line, chapter }
  for await (const { buf, raw } of blocks(file)) {
    for (const [s, e] of linesAt(raw, [/^./gm])) {
      const head = raw.slice(s, Math.min(e, s + 300))
      if (SKIP.test(head)) continue
      const line = raw.slice(s, e)
      if (isBoundary(line, head)) chapter++
      const here = { line: buf.subarray(s, e), chapter }
      if (after >= 0) {
        const turn = turnOf(here.line.toString('utf8'))
        if (turn) { turns.push({ ...turn, chapter }); after++ }
      } else if (line.includes(`"uuid":"${uuid}"`) || line.includes(`"id":"${uuid}"`)) {
        const turn = turnOf(here.line.toString('utf8'))
        if (turn?.uuid === uuid) {
          for (const p of past.reverse()) {
            if (turns.length === n) break
            const before = turnOf(p.line.toString('utf8'))
            if (before) turns.unshift({ ...before, chapter: p.chapter })
          }
          turns.push({ ...turn, chapter })
          after = 0
        }
      }
      if (after >= n) return { session, source, turns }
      if (after < 0) { past.push(here); if (past.length > 200) past = past.slice(-100) }
    }
    // the kept lines point into this block: copy the few that stay, so the block can go
    past = past.slice(-40).map(p => ({ ...p, line: Buffer.from(p.line) }))
  }
  return after < 0 ? { session, error: `no turn ${uuid}` } : { session, source, turns }
}

// CLI: node hooks/recall.mjs <words...> [--regex] [--limit n] [--width n] [--all] [--session id] | --around <uuid> [-n k] [--source subagent:<id>]
export async function main(argv, env = process.env, home = homedir()) {
  // words after -- are searched as they are, even ones that look like a flag
  const end = argv.includes('--') ? argv.indexOf('--') : argv.length
  const opts = argv.slice(0, end)
  const opt = (k, d) => (opts.includes(k) ? opts[opts.indexOf(k) + 1] : d)
  const flags = new Set(['--regex', '--no-subagents', '--no-results', '--all'])
  const valued = new Set(['--limit', '--width', '--session', '--around', '-n', '--source'])
  const terms = [...opts.filter((a, i, all) => !flags.has(a) && !valued.has(a) && !valued.has(all[i - 1])), ...argv.slice(end + 1)]
  const session = opt('--session', env.CLAUDE_CODE_SESSION_ID)
  if (!session) return { error: 'no session id: pass --session <id>' }
  if (opt('--around')) return around({ home, session, uuid: opt('--around'), n: Number(opt('-n', 2)), source: opt('--source', 'main') })
  if (!terms.length) return { error: 'usage: recall <words...> [--regex] [--limit n] [--width n] [--all] [--session id] | --around <uuid> [-n k] [--source subagent:<id>]' }
  return recall({ home, session, terms, regex: opts.includes('--regex'), limit: Number(opt('--limit', 0)) || undefined, all: opts.includes('--all'), width: Number(opt('--width', 600)), subagents: !opts.includes('--no-subagents'), results: !opts.includes('--no-results') })
}

// argv[1] may be a symlink; import.meta.url never is
const self = () => { try { return pathToFileURL(realpathSync(process.argv[1])).href } catch { return '' } }
if (import.meta.url === self()) {
  const out = await main(process.argv.slice(2))
  console.log(JSON.stringify(out, null, 1))
  process.exitCode = out.error ? 1 : 0 // not exit(): it can deadlock with V8's compiler thread, and cuts a piped stdout
}
