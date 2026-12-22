// recall: search a Claude Code or pi session's full transcript, compacted parts included. Read only. The Recall tool runs it (register.tsx, pi/main.ts).
// Sources: <project>/<session>.jsonl, its subagents/*.jsonl, its tool-results/* (outputs too big for the transcript).
// pi: the caller passes `file`, its session file; subagents are the .jsonl files in the folder beside it named after the session id.
// No index: a streamed scan, a raw-line prefilter before JSON.parse. Chapter = compactions before the turn.
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, basename, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createInterface } from 'node:readline'

export const PROJECTS = home => join(home, '.claude', 'projects')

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

// searchable blocks of one record: [{ kind, text }]
export const blocksOf = d => {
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
      if (b.name === 'Recall' || (b.name === 'Bash' && /\b(peers recall|recall\.mjs)\b/.test(i.command ?? ''))) continue
      out.push({ kind: `tool:${b.name}`, text: callText(i) })
    }
    else if (b.type === 'tool_result') {
      out.push({ kind: 'result', text: textOf(b.content) })
    }
  }
  return out
}

const matcher = (terms, regex) => {
  if (regex) {
    const re = new RegExp(terms.join(' '), 'i')
    return { raw: () => true, test: t => re.test(t), first: t => t.search(re) }
  }
  const low = terms.map(t => t.toLowerCase())
  // raw JSON line: escapes differ from the text, so the prefilter checks only escape-free terms
  const plain = low.filter(t => !/["\\\n\t]/.test(t))
  const res = plain.map(t => new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')) // no lowercase copy of a 1 MB line
  return {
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

// raw request copies (record type first on the line): no new text, a quarter of a big transcript
const SKIP = /^\{"type":"(api-request[a-z-]*|file-history-[a-z]+)"/
// one transcript file: every hit, oldest first
async function scan(file, source, m, width, hits) {
  let chapter = 0
  const rl = createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity })
  for await (const line of rl) {
    const head = line.slice(0, 300)
    if (SKIP.test(head)) continue
    const boundary = head.includes('"compact_boundary"') || line.includes('"subtype":"compact_boundary"') || head.startsWith('{"type":"compaction"')
    if (!boundary && !m.raw(line)) continue
    let d
    try { d = JSON.parse(line) } catch { continue }
    for (const b of blocksOf(d)) {
      if (b.kind === 'compaction') { chapter++; continue }
      if (!m.test(b.text)) continue
      hits.push({ source, uuid: d.uuid ?? d.id, at: d.timestamp, chapter, kind: b.kind, size: b.text.length, text: snip(b.text, m.first(b.text), width) })
    }
  }
  return chapter
}

// recall({ home, session, terms, regex, limit, width, subagents, results }) → { session, file, chapters, hits (newest first) }
export async function recall({ home, session, file, terms, regex = false, limit = 20, width = 600, subagents = true, results = true }) {
  const t = file ? piTranscript(file, session) : transcriptOf(home, session)
  if (!t) return { session, error: 'no transcript for this session' }
  const m = matcher(terms, regex)
  const hits = []
  const chapters = await scan(t.file, 'main', m, width, hits)
  const sub = t.subs ?? join(t.dir, 'subagents')
  if (subagents && existsSync(sub))
    for (const f of readdirSync(sub).filter(f => f.endsWith('.jsonl'))) await scan(join(sub, f), `subagent:${basename(f, '.jsonl')}`, m, width, hits)
  const tr = join(t.dir, 'tool-results')
  if (results && existsSync(tr))
    for (const f of readdirSync(tr)) {
      const p = join(tr, f)
      const text = readFileSync(p, 'utf8')
      if (m.test(text)) hits.push({ source: `tool-result:${f}`, uuid: null, at: statSync(p).mtime.toISOString(), chapter: null, kind: 'result', size: text.length, text: snip(text, m.first(text), width), path: p })
    }
  hits.sort((a, b) => String(b.at).localeCompare(String(a.at)))
  return { session, file: t.file, chapters, total: hits.length, hits: hits.slice(0, limit) }
}

// one turn in full, with `n` turns each side (same file, by uuid)
export async function around({ home, session, file: piFile, uuid, n = 2, source = 'main' }) {
  const t = piFile ? piTranscript(piFile, session) : transcriptOf(home, session)
  if (!t) return { session, error: 'no transcript for this session' }
  const file = source.startsWith('subagent:') ? join(t.subs ?? join(t.dir, 'subagents'), `${basename(source.slice(9))}.jsonl`) : t.file
  const turns = [] // ring of the last n turns before the hit
  let hit = -1, chapter = 0, after = 0
  const rl = createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity })
  for await (const line of rl) {
    if (!/^\{"type":"(message|compaction|custom_message)"/.test(line) && !line.includes('"type":"user"') && !line.includes('"type":"assistant"') && !line.includes('compact_boundary')) continue
    let d
    try { d = JSON.parse(line) } catch { continue }
    const bs = blocksOf(d)
    if (bs[0]?.kind === 'compaction') { chapter++; bs.shift() }
    if (!bs.length) continue
    const id = d.uuid ?? d.id
    const turn = { uuid: id, at: d.timestamp, chapter, blocks: bs }
    if (hit < 0) {
      turns.push(turn)
      if (id === uuid) hit = turns.length - 1
      else if (turns.length > n) turns.shift()
    } else if (after < n) { turns.push(turn); after++ } else break
  }
  rl.close()
  return hit < 0 ? { session, error: `no turn ${uuid}` } : { session, source, turns }
}

// CLI: node hooks/recall.mjs <words...> [--regex] [--limit n] [--width n] [--session id] | --around <uuid> [-n k] [--source subagent:<id>]
export async function main(argv, env = process.env, home = homedir()) {
  const opt = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d)
  const flags = new Set(['--regex', '--no-subagents', '--no-results'])
  const valued = new Set(['--limit', '--width', '--session', '--around', '-n', '--source'])
  const terms = argv.filter((a, i, all) => !flags.has(a) && !valued.has(a) && !valued.has(all[i - 1]))
  const session = opt('--session', env.CLAUDE_CODE_SESSION_ID)
  if (!session) return { error: 'no session id: pass --session <id>' }
  if (opt('--around')) return around({ home, session, uuid: opt('--around'), n: Number(opt('-n', 2)), source: opt('--source', 'main') })
  if (!terms.length) return { error: 'usage: recall <words...> [--regex] [--limit n] [--width n] [--session id] | --around <uuid> [-n k] [--source subagent:<id>]' }
  return recall({ home, session, terms, regex: argv.includes('--regex'), limit: Number(opt('--limit', 20)), width: Number(opt('--width', 600)), subagents: !argv.includes('--no-subagents'), results: !argv.includes('--no-results') })
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const out = await main(process.argv.slice(2))
  console.log(JSON.stringify(out, null, 1))
  process.exit(out.error ? 1 : 0)
}
