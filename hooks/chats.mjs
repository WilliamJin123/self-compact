// Chat files of Claude Code and pi: where they are, and the texts inside. Read only.
// Claude Code: <project>/<chat>.jsonl, its subagents/**.jsonl, its tool-results/* (outputs too big for the transcript).
// pi: <project>/<time>_<chat>.jsonl; the folder <chat>/ beside it holds its subagents.
import { existsSync, readdirSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

const PROJECTS = home => join(process.env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'projects')
export const PI_CHATS = home => process.env.PI_CODING_AGENT_SESSION_DIR || join(process.env.PI_CODING_AGENT_DIR || join(home, '.pi/agent'), 'sessions')
const list = (dir, o) => { try { return readdirSync(dir, o) } catch { return [] } }
const jsonl = f => f.endsWith('.jsonl')

// One chat: { chat: its id, host, files: [{ path, source }] }, the main file first.
const claudeChat = (dir, chat) => ({
  chat, host: 'claude',
  files: [
    { path: join(dir, `${chat}.jsonl`), source: 'main' },
    ...list(join(dir, chat, 'tool-results')).map(f => ({ path: join(dir, chat, 'tool-results', f), source: `tool-result:${f}` })),
    ...list(join(dir, chat, 'subagents'), { recursive: true }).filter(jsonl).map(f => ({ path: join(dir, chat, 'subagents', f), source: `subagent:${f.slice(0, -6)}` })),
  ],
})
const piChat = (path, chat = basename(path, '.jsonl').replace(/^.*_/, '')) => ({
  chat, host: 'pi',
  files: [{ path, source: 'main' }, ...list(join(dirname(path), chat), { recursive: true }).filter(jsonl).map(f => ({ path: join(dirname(path), chat, f), source: `subagent:${f.slice(0, -6)}` }))],
})

// The chat that asks: pi passes its session file, Claude Code only the id. A pi subagent is one file of its parent's chat.
export const chatOf = (home, session, file) => {
  if (file) {
    if (!existsSync(file)) return null
    const parent = basename(dirname(file))
    return list(dirname(dirname(file))).some(f => f.endsWith(`_${parent}.jsonl`))
      ? { chat: parent, host: 'pi', files: [{ path: file, source: `subagent:${basename(file, '.jsonl')}` }] }
      : piChat(file, session)
  }
  for (const d of list(PROJECTS(home))) if (existsSync(join(PROJECTS(home), d, `${session}.jsonl`))) return claudeChat(join(PROJECTS(home), d), session)
  return null
}
// Every chat, pi's first: Claude Code inside pi writes a second copy, and the first one is then in the index.
export function* allChats(home) {
  for (const d of list(PI_CHATS(home))) for (const f of list(join(PI_CHATS(home), d)).filter(jsonl)) yield piChat(join(PI_CHATS(home), d, f))
  for (const d of list(PROJECTS(home))) for (const f of list(join(PROJECTS(home), d)).filter(jsonl)) yield claudeChat(join(PROJECTS(home), d), f.slice(0, -6))
}

const textOf = c => typeof c === 'string' ? c : (c ?? []).filter(x => x.type === 'text').map(x => x.text).join('\n')
const callText = i => typeof i.command === 'string' ? `${i.description ? `# ${i.description}\n` : ''}${i.command}` : JSON.stringify(i, null, 1)
// Recall's own calls and answers are not memories: they are left out.
const OWN = new Set(['Recall', 'mcp__self-compact__Recall'])

const piBlocks = d => {
  if (d.type === 'compaction') return [{ kind: 'compaction', text: '' }, { kind: 'summary', text: d.summary ?? '' }]
  if (d.type === 'custom_message') return [{ kind: 'notice', text: textOf(d.content) }]
  const m = d.message ?? {}
  if (m.role === 'user') return [{ kind: 'user', text: textOf(m.content) }]
  if (m.role === 'toolResult') return OWN.has(m.toolName) ? [] : [{ kind: 'result', text: textOf(m.content) }]
  if (m.role === 'bashExecution') return [{ kind: 'user', text: `!${m.command}\n${m.output ?? ''}` }]
  if (m.role !== 'assistant') return []
  const out = []
  for (const b of m.content ?? []) {
    if (b.type === 'text') out.push({ kind: 'assistant', text: b.text })
    else if (b.type === 'toolCall' && !OWN.has(b.name)) out.push({ kind: `tool:${b.name}`, text: callText(b.arguments ?? {}) })
  }
  return out
}
const PI = new Set(['message', 'compaction', 'custom_message'])

// The texts of one line: [{ kind, text }]. echoes: ids of Recall calls whose answers are still to come.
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
      if (OWN.has(b.name)) echoes.add(b.id)
      else if (b.name !== 'Bash' || !/\b(peers recall|recall\.mjs)\b/.test(i.command ?? '')) out.push({ kind: `tool:${b.name}`, text: callText(i) })
    }
    else if (b.type === 'tool_result' && !echoes.delete(b.tool_use_id)) out.push({ kind: 'result', text: textOf(b.content) })
  }
  return out
}

// Lines with no text of the talk (request copies, snapshots): the type is first on the line.
const SKIP = /^\{"type":"(?!(?:user|assistant|system|message|compaction|custom_message|session)")/
const CHUNK = 4 << 20
// A chat file from a byte on, in pieces: { lines: [{ off, d }], end: where the next read starts }. A missing file has none.
// every: also the lines SKIP leaves out. A last line that is still being written waits for the next read.
export async function* readChat(path, from = 0, every = false) {
  const fh = await open(path).catch(() => null)
  if (!fh) return
  try {
    const b = Buffer.allocUnsafe(Math.min(CHUNK, Math.max(1, (await fh.stat()).size - from + 1)))
    let rest = Buffer.alloc(0), pos = from
    for (;;) {
      const { bytesRead } = await fh.read(b, 0, b.length, pos)
      const all = rest.length ? Buffer.concat([rest, b.subarray(0, bytesRead)]) : b.subarray(0, bytesRead)
      const at = pos - rest.length
      pos += bytesRead
      const cut = bytesRead ? all.lastIndexOf(10) + 1 : all.length
      if (bytesRead && !cut) { rest = Buffer.from(all); continue } // one line longer than the piece
      const lines = []
      let end = at + cut
      for (let s = 0, e; s < cut; s = e + 1) {
        e = all.indexOf(10, s)
        if (e < 0) e = cut
        if (e === s || (!every && SKIP.test(all.latin1Slice(s, Math.min(e, s + 60))))) continue
        try { lines.push({ off: at + s, d: JSON.parse(all.toString('utf8', s, e)) }) } catch { if (!bytesRead) end = at + s }
      }
      if (cut) yield { lines, end }
      if (!bytesRead) return
      rest = Buffer.from(all.subarray(cut))
    }
  } finally { await fh.close() }
}
