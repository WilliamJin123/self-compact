// node tests/recall.check.mjs — recall over a fixture transcript: chapters, kinds, subagents, tool-results, around
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { recall, around, main } from '../hooks/recall.mjs'

delete process.env.CLAUDE_CONFIG_DIR // the fixtures live under their own home

const results = []
const check = (name, got, want) => results.push([name, JSON.stringify(got) === JSON.stringify(want), got, want])

const home = mkdtempSync(join(tmpdir(), 'recall-'))
const sid = 'sess-1'
const proj = join(home, '.claude', 'projects', '-x')
mkdirSync(join(proj, sid, 'subagents'), { recursive: true })
mkdirSync(join(proj, sid, 'tool-results'), { recursive: true })
const at = i => `2026-11-10T10:00:${String(i).padStart(2, '0')}.000Z`
const user = (i, content, extra = {}) => ({ type: 'user', uuid: `u${i}`, timestamp: at(i), message: { role: 'user', content }, ...extra })
const asst = (i, content) => ({ type: 'assistant', uuid: `a${i}`, timestamp: at(i), message: { role: 'assistant', content } })
const lines = [
  user(1, 'the deploy key lives in vault slot "blue-7"'),
  asst(2, [{ type: 'text', text: 'Noted: blue-7.' }, { type: 'tool_use', name: 'Bash', input: { command: 'ls deploy', description: 'List deploy dir' } }]),
  user(3, [{ type: 'tool_result', content: [{ type: 'text', text: 'deploy.sh migrate.sql' }] }]),
  { type: 'api-request-blob', uuid: 'r1', timestamp: at(4), body: 'blue-7 deploy copy' },
  { type: 'system', subtype: 'compact_boundary', uuid: 'c1', timestamp: at(5) },
  user(6, 'Summary: we listed the deploy dir.', { isCompactSummary: true }),
  asst(7, [{ type: 'tool_use', name: 'Bash', input: { command: 'peers recall blue-7' } }]),
  asst(8, [{ type: 'text', text: 'back to the migration' }]),
]
writeFileSync(join(proj, `${sid}.jsonl`), lines.map(l => JSON.stringify(l)).join('\n') + '\n')
writeFileSync(join(proj, sid, 'subagents', 'agent-z.jsonl'), JSON.stringify(asst(9, [{ type: 'text', text: 'subagent saw blue-7 too' }])) + '\n')
writeFileSync(join(proj, sid, 'tool-results', 'big.txt'), 'a long output that names blue-7 once')
writeFileSync(join(proj, sid, 'tool-results', 'shot.png'), Buffer.from([0x89, 0x50, 0, 0, ...Buffer.from('blue-7')]))
symlinkSync(join(home, 'gone.jsonl'), join(proj, sid, 'subagents', 'agent-gone.jsonl')) // a deleted transcript
mkdirSync(join(proj, sid, 'subagents', 'workflows', 'wf_1'), { recursive: true })
writeFileSync(join(proj, sid, 'subagents', 'workflows', 'wf_1', 'agent-w.jsonl'), JSON.stringify(asst(10, [{ type: 'text', text: 'the workflow saw green-9' }])) + '\n')

const r = await recall({ home, session: sid, terms: ['blue-7'] })
check('every source, newest first; raw request copies and recall calls skipped', r.hits.map(h => `${h.source}:${h.kind}`).sort(), ['main:assistant', 'main:user', 'subagent:agent-z:assistant', 'tool-result:big.txt:result'].sort())
check('chapters count compactions', [r.chapters, r.hits.find(h => h.uuid === 'u1').chapter], [1, 0])
check('words are AND, any case', (await recall({ home, session: sid, terms: ['DEPLOY', 'dir'], subagents: false, results: false })).hits.map(h => `${h.uuid}:${h.kind}`), ['u6:summary', 'a2:tool:Bash'])
check('a quote in a word still matches', (await recall({ home, session: sid, terms: ['"blue-7"'] })).hits.map(h => h.uuid), ['u1'])
check('regex', (await recall({ home, session: sid, terms: ['migra(te|tion)'], regex: true, results: false })).hits.map(h => h.uuid), ['a8', 'u3'])
check('a long text is cut round the match', (await recall({ home, session: sid, terms: ['once'], width: 12 })).hits[0].text, '[…] blue-7 once')
const a = await around({ home, session: sid, uuid: 'a2', n: 1 })
check('around: the turn and one each side', a.turns.map(t => t.uuid), ['u1', 'a2', 'u3'])
const w = (await recall({ home, session: sid, terms: ['green-9'] })).hits[0]
check('a workflow subagent is searched, and around opens it', [w.source, (await around({ home, session: sid, uuid: w.uuid, source: w.source })).turns.length], ['subagent:workflows/wf_1/agent-w', 1])
const p = await recall({ home, session: sid, terms: ['blue-7'], budgetMs: 0 })
check('past the budget: what it found, and what it did not search', [/^stopped after 0 s; not searched: the end of the main transcript, some tool-result files, 3 of 3 subagent/.test(p.partial), r.partial], [true, undefined])
const big = 'z'.repeat(17 << 20) // a line longer than one read
writeFileSync(join(proj, 'sess-2.jsonl'), [user(1, 'before é'), user(2, `${big} needle-é-3`), user(3, 'after needle-é-3')].map(l => JSON.stringify(l)).join('\n'))
check('long lines and non-ASCII words; a last line with no newline', (await recall({ home, session: 'sess-2', terms: ['NEEDLE-É-3'] })).hits.map(h => h.uuid), ['u3', 'u2'])
writeFileSync(join(proj, 'sess-3.jsonl'), [user(1, `${big} needle-4`), user(2, 'after')].map(l => JSON.stringify(l)).join('\n'))
check('a first line longer than one read', (await recall({ home, session: 'sess-3', terms: ['needle-4'] })).hits.map(h => h.uuid), ['u1'])
symlinkSync(fileURLToPath(new URL('../hooks', import.meta.url)), join(home, 'link'))
check('the CLI prints through a symlink', JSON.parse(execFileSync(process.execPath, [join(home, 'link', 'recall.mjs'), 'blue-7', '--session', sid], { env: { ...process.env, HOME: home } })).total, 4)
const call = (i, name, input) => asst(i, [{ type: 'tool_use', id: `t${i}`, name, input }])
const echo = i => user(i + 1, [{ type: 'tool_result', tool_use_id: `t${i}`, content: [{ type: 'text', text: 'hit: kiwi-5' }] }])
const own = 'mcp__self-compact__Recall'
writeFileSync(join(proj, 'sess-3.jsonl'), [user(1, 'the code is kiwi-5'), call(2, own, { words: 'kiwi-5' }), echo(2), call(4, own, { around: 'u1' }), echo(4)].map(l => JSON.stringify(l)).join('\n'))
for (const regex of [false, true])
  check(`an earlier Recall and its result are no hits (regex ${regex})`, (await recall({ home, session: 'sess-3', terms: ['kiwi-5'], regex })).hits.map(h => h.uuid), ['u1'])
const cli = (...argv) => main(argv, {}, home)
writeFileSync(join(proj, 'sess-4.jsonl'), [user(1, 'grep alone'), user(2, 'grep -n foo --regex')].map(l => JSON.stringify(l)).join('\n'))
check('after --, a word that looks like a flag is searched', (await cli('--session', 'sess-4', '--', 'grep', '-n', 'foo', '--regex')).hits?.map(h => h.uuid), ['u2'])
const broken = await cli('(', '--regex', '--session', 'sess-4').catch(e => ({ thrown: e.name }))
check('a bad pattern is an error that says so', [broken.thrown, /regex.*Unterminated group/.test(broken.error)], [undefined, true])
const conf = join(home, 'conf')
mkdirSync(join(conf, 'projects', '-y'), { recursive: true })
writeFileSync(join(conf, 'projects', '-y', 'sess-5.jsonl'), JSON.stringify(user(1, 'moved config')) + '\n')
process.env.CLAUDE_CONFIG_DIR = conf
check('CLAUDE_CONFIG_DIR moves where transcripts are read', (await recall({ home, session: 'sess-5', terms: ['moved'] })).total, 1)
delete process.env.CLAUDE_CONFIG_DIR
check('no transcript', (await recall({ home, session: 'nope', terms: ['x'] })).error, 'no transcript for this session')
rmSync(home, { recursive: true })

let bad = 0
for (const [name, ok, got, want] of results) {
  if (!ok) bad++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `\n     got  ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`}`)
}
process.exitCode = bad ? 1 : 0
