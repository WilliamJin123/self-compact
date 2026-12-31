// node tests/recall.check.mjs — recall over a fixture transcript: soft search, what is in view, chapters, kinds, subagents, tool-results, around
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
// each entry hangs under the one before it; a compaction starts a new path
const chain = ls => { let up = null; return ls.map(l => { if (!l.uuid || l.type.startsWith('api')) return l; const x = { parentUuid: l.subtype ? null : up, ...l }; up = l.uuid; return x }) }
const save = (id, ls) => writeFileSync(join(proj, `${id}.jsonl`), chain(ls).map(l => JSON.stringify(l)).join('\n') + '\n')
save(sid, lines)
writeFileSync(join(proj, sid, 'subagents', 'agent-z.jsonl'), JSON.stringify(asst(9, [{ type: 'text', text: 'subagent saw blue-7 too' }])) + '\n')
writeFileSync(join(proj, sid, 'tool-results', 'big.txt'), 'a long output that names blue-7 once')
writeFileSync(join(proj, sid, 'tool-results', 'shot.png'), Buffer.from([0x89, 0x50, 0, 0, ...Buffer.from('blue-7')]))
symlinkSync(join(home, 'gone.jsonl'), join(proj, sid, 'subagents', 'agent-gone.jsonl')) // a deleted transcript
mkdirSync(join(proj, sid, 'subagents', 'workflows', 'wf_1'), { recursive: true })
writeFileSync(join(proj, sid, 'subagents', 'workflows', 'wf_1', 'agent-w.jsonl'), JSON.stringify(asst(10, [{ type: 'text', text: 'the workflow saw green-9' }])) + '\n')

const r = await recall({ home, session: sid, terms: ['blue-7'] })
check('every source; raw request copies and recall calls skipped', r.hits.map(h => `${h.source}:${h.kind}`).sort(), ['main:assistant', 'main:user', 'subagent:agent-z:assistant', 'tool-result:big.txt:result'].sort())
check('chapters count compactions', [r.chapters, r.hits.find(h => h.uuid === 'u1').chapter], [1, 0])
const both = await recall({ home, session: sid, terms: ['DEPLOY', 'dir'], subagents: false, results: false })
check('best match first, any case; a hit names the words it lacks', both.hits.map(h => `${h.uuid}:${h.kind}:${h.missing ?? ''}`), ['a2:tool:Bash:'])
check('a match still in view is a pointer, not a hit', both.visible.map(h => `${h.uuid}:${h.kind}`), ['u6:summary'])
const everything = await recall({ home, session: sid, terms: ['DEPLOY', 'dir'], subagents: false, results: false, all: true })
check('all: for a subagent nothing is in view', [everything.visible, everything.hits.some(h => h.uuid === 'u6')], [undefined, true])
check('quotes round a word do not matter', (await recall({ home, session: sid, terms: ['"blue-7"'] })).hits.map(h => h.uuid).sort(), r.hits.map(h => h.uuid).sort())
check('regex', (await recall({ home, session: sid, terms: ['migra(te|tion)'], regex: true, results: false, all: true })).hits.map(h => h.uuid), ['a8', 'u3'])
check('a long text is cut round the match', (await recall({ home, session: sid, terms: ['once'], width: 12 })).hits[0].text, '[…] blue-7 once')
const a = await around({ home, session: sid, uuid: 'a2', n: 1 })
check('around: the turn and one each side', a.turns.map(t => t.uuid), ['u1', 'a2', 'u3'])
const w = (await recall({ home, session: sid, terms: ['green-9'] })).hits[0]
check('a workflow subagent is searched, and around opens it', [w.source, (await around({ home, session: sid, uuid: w.uuid, source: w.source })).turns.length], ['subagent:workflows/wf_1/agent-w', 1])
const p = await recall({ home, session: sid, terms: ['blue-7'], budgetMs: 0 })
check('past the budget: what it found, and what it did not search', [/^stopped after 0 s; not searched: the end of the main transcript, some tool-result files, 3 of 3 subagent/.test(p.partial), r.partial], [true, undefined])
const big = 'z'.repeat(17 << 20) // a line longer than one read
writeFileSync(join(proj, 'sess-2.jsonl'), [user(1, 'before é'), user(2, `${big} needle-é-3`), user(3, 'after needle-é-3'), user(4, 'thanks')].map(l => JSON.stringify(l)).join('\n'))
check('long lines and non-ASCII words; a last line with no newline', (await recall({ home, session: 'sess-2', terms: ['NEEDLE-É-3'] })).hits.map(h => h.uuid).sort(), ['u2', 'u3'])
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
writeFileSync(join(proj, 'sess-4.jsonl'), [user(1, 'grep alone'), user(2, 'grep -n foo --regex'), user(3, 'ok')].map(l => JSON.stringify(l)).join('\n'))
check('after --, a word that looks like a flag is searched', (await cli('--session', 'sess-4', '--', 'grep', '-n', 'foo', '--regex')).hits?.[0]?.uuid, 'u2')
const broken = await cli('(', '--regex', '--session', 'sess-4').catch(e => ({ thrown: e.name }))
check('a bad pattern is an error that says so', [broken.thrown, /regex.*Unterminated group/.test(broken.error)], [undefined, true])

// soft search: typos on either side, a pattern that fails, text with no word breaks, no SQLite
const pad = (n, i0 = 20) => Array.from({ length: n }, (_, i) => user(i0 + i, `filler line ${i} about frame sizes and the variable names`))
save('sess-6', [user(1, 'we had a nice varilabe framre rate ingestor'), asst(2, [{ type: 'text', text: 'It is weaver watch.' }]), user(3, '请部署它'), asst(4, [{ type: 'text', text: 'the commit is b18422c9ab17' }]), ...pad(12), { type: 'system', subtype: 'compact_boundary', uuid: 'c2', timestamp: at(50) }, user(51, 'go on')])
const s6 = (q, o = {}) => recall({ home, session: 'sess-6', terms: q.split(' '), ...o })
const typo = await s6('variable frame rate ingestor')
check("the user's typos are found, common word or not", [typo.hits[0].uuid, typo.spelled.variable], ['u1', ['varilabe']])
check('a typo in the search is found', (await s6('ingsetor')).hits.map(h => h.uuid), ['u1'])
check('the start of an id finds it', (await s6('b18422c')).hits.map(h => h.uuid), ['a4'])
check('a piece of a text with no word breaks: the exact scan finds it', (await s6('部署')).hits.map(h => h.uuid), ['u3'])
const loose = await s6('ingestor (rate|speed) for ever', { regex: true })
check('a pattern with no match falls back to its words, and says so', [/^No text matches the pattern/.test(loose.note), loose.hits[0].uuid], [true, 'u1'])
check('nothing at all', (await s6('xylophone')).hits, [])
const builtin = process.getBuiltinModule
process.getBuiltinModule = () => undefined
check('no SQLite: every word must match, newest first', (await s6('filler sizes', { limit: 2 })).hits.map(h => h.uuid), ['u31', 'u30'])
process.getBuiltinModule = builtin

// the user went back to u1 and typed again: u2 and a3 are off the path, so not in view
writeFileSync(join(proj, 'sess-7.jsonl'), [{ ...user(1, 'plan the harbor page'), parentUuid: null }, { ...user(2, 'harbor in teal'), parentUuid: 'u1' }, { ...asst(3, [{ type: 'text', text: 'harbor is teal now' }]), parentUuid: 'u2' }, { ...user(4, 'harbor in red'), parentUuid: 'u1' }, { ...asst(5, [{ type: 'text', text: 'I look for harbor' }]), parentUuid: 'u4' }].map(l => JSON.stringify(l)).join('\n'))
const back = await recall({ home, session: 'sess-7', terms: ['harbor'] })
check('a rewound branch is not in view; the message that asks is left out', [back.hits.map(h => h.uuid).sort(), back.visible.map(h => h.uuid).sort()], [['a3', 'u2'], ['u1', 'u4']])

const conf = join(home, 'conf')
mkdirSync(join(conf, 'projects', '-y'), { recursive: true })
writeFileSync(join(conf, 'projects', '-y', 'sess-5.jsonl'), [user(1, 'moved config'), user(2, 'ok')].map(l => JSON.stringify(l)).join('\n'))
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
