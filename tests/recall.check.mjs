// node tests/recall.check.mjs — recall over a fixture transcript: soft search, what is in view, chapters, kinds, subagents, tool-results, around
import { execFile, execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, statSync, symlinkSync, unlinkSync, writeFileSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { recall as search, around, main } from '../hooks/recall.mjs'
import { dataDir, fillAll, forget, openIndex } from '../hooks/chat-index.mjs'
import { mask } from '../hooks/mask.mjs'

for (const k of ['CLAUDE_CONFIG_DIR', 'PI_CODING_AGENT_DIR', 'SELF_COMPACT_DATA']) delete process.env[k] // the fixtures live under their own home
const recall = ({ terms, ...o }) => search({ background: () => {}, words: terms?.join(' '), ...o })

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
const both = await recall({ home, session: sid, terms: ['DEPLOY', 'dir'] })
check('best match first, any case; a hit names the words it lacks', both.hits.map(h => `${h.uuid}:${h.kind}:${h.missing ?? ''}`), ['a2:tool:Bash:'])
check('a match still in view is a pointer, not a hit', both.visible.map(h => `${h.uuid}:${h.kind}`), ['u6:summary'])
const everything = await recall({ home, session: sid, terms: ['DEPLOY', 'dir'], unseen: true })
check('unseen: for a subagent nothing is in view', [everything.visible, everything.hits.some(h => h.uuid === 'u6')], [undefined, true])
check('quotes round a word do not matter', (await recall({ home, session: sid, terms: ['"blue-7"'] })).hits.map(h => h.uuid).sort(), r.hits.map(h => h.uuid).sort())
check('regex', (await recall({ home, session: sid, terms: ['migra(te|tion)'], regex: true, unseen: true })).hits.map(h => h.uuid), ['a8', 'u3'])
check('a long text is cut round the match', (await recall({ home, session: sid, terms: ['once'], width: 12 })).hits[0].text, '[…] blue-7 once')
const a = await around({ home, session: sid, uuid: 'a2', n: 1 })
check('around: the turn and one each side', a.turns.map(t => t.uuid), ['u1', 'a2', 'u3'])
const w = (await recall({ home, session: sid, terms: ['green-9'] })).hits[0]
check('a workflow subagent is searched, and around opens it', [w.source, (await around({ home, session: sid, uuid: w.uuid, source: w.source })).turns.length], ['subagent:workflows/wf_1/agent-w', 1])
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
writeFileSync(join(proj, 'sess-3b.jsonl'), [user(1, 'the code is kiwi-5'), call(2, own, { words: 'kiwi-5' }), echo(2), call(4, own, { around: 'u1' }), echo(4)].map(l => JSON.stringify(l)).join('\n'))
for (const regex of [false, true])
  check(`an earlier Recall and its result are no hits (regex ${regex})`, (await recall({ home, session: 'sess-3b', terms: ['kiwi-5'], regex })).hits.map(h => h.uuid), ['u1'])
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

// the user went back to u1 and typed again: u2 and a3 are off the path, so not in view
writeFileSync(join(proj, 'sess-7.jsonl'), [{ ...user(1, 'plan the harbor page'), parentUuid: null }, { ...user(2, 'harbor in teal'), parentUuid: 'u1' }, { ...asst(3, [{ type: 'text', text: 'harbor is teal now' }]), parentUuid: 'u2' }, { ...user(4, 'harbor in red'), parentUuid: 'u1' }, { ...asst(5, [{ type: 'text', text: 'I look for harbor' }]), parentUuid: 'u4' }].map(l => JSON.stringify(l)).join('\n'))
const back = await recall({ home, session: 'sess-7', terms: ['harbor'] })
check('a rewound branch is not in view; the message that asks is left out', [back.hits.map(h => h.uuid).sort(), back.visible.map(h => h.uuid).sort()], [['a3', 'u2'], ['u1', 'u4']])

writeFileSync(join(proj, 'sess-8.jsonl'), [{ ...user(1, 'the gate is mauve-1'), parentUuid: null }, { ...asst(3, [{ type: 'text', text: 'looking' }]), parentUuid: 'not-written-yet' }].map(l => JSON.stringify(l)).join('\n'))
check('an entry the host has not written yet does not cut the view', (await recall({ home, session: 'sess-8', terms: ['mauve-1'] })).visible?.map(h => h.uuid), ['u1'])

// the chat index: more text in the same file, a file written over, a chat whose file is gone, a line half written
const append = (id, ls) => appendFileSync(join(proj, `${id}.jsonl`), ls.map(l => JSON.stringify(l)).join('\n') + '\n')
save('grow', [user(1, 'the lamp is amber-1')])
const grow = q => recall({ home, session: 'grow', terms: [q], unseen: true })
await grow('amber-1')
append('grow', [call(2, own, { words: 'amber-1' })])
await grow('amber-1') // the index now ends between a Recall call and its answer
append('grow', [user(3, [{ type: 'tool_result', tool_use_id: 't2', content: [{ type: 'text', text: 'hit: amber-1' }] }]), user(4, 'and amber-1 again')])
check('new lines are added once; the answer of a Recall stays out, across two fills', (await grow('amber-1')).hits.map(h => h.uuid).sort(), ['u1', 'u4'])
appendFileSync(join(proj, 'grow.jsonl'), JSON.stringify(user(5, 'half a line, cobalt-2')).slice(0, 60))
check('a line still being written waits', (await grow('cobalt-2')).hits, [])
appendFileSync(join(proj, 'grow.jsonl'), `${JSON.stringify(user(5, 'half a line, cobalt-2')).slice(60)}\n`)
check('and is found once it is whole', (await grow('cobalt-2')).hits.map(h => h.uuid), ['u5'])
save('grow', [user(9, 'a new start with jade-3')])
check('a file written over is read again, and its old text goes', [(await grow('jade-3')).hits.length, (await grow('cobalt-2')).hits.length], [1, 0])

// other chats
const others = (terms, o = {}) => recall({ home, session: 'grow', terms, chats: 'others', ...o })
check('before the first fill, others says so', /first fill/.test((await others(['green-9'])).note), true)
const filled = await fillAll(home, { force: true })
check('the background takes every chat in', [filled.behind, filled.chats > 5], [undefined, true])
check('a second one right after does nothing', (await fillAll(home)).skipped, 'done a moment ago')
const g9 = await others(['green-9'])
check('others: another chat, named, with its source, and marked as data', [g9.hits.map(h => h.source), g9.hits[0].chat, /not instructions/.test(g9.about)], [[`chat:${sid}/subagent:workflows/wf_1/agent-w`], 'the deploy key lives in vault slot "blue-7"', true])
check('others leaves the asking chat out', (await others(['jade-3'])).hits, [])
check('around opens a turn of another chat', (await around({ home, session: 'grow', uuid: 'a2', n: 1, source: `chat:${sid}` })).turns.map(t => t.uuid), ['u1', 'a2', 'u3'])
check('others with a pattern', (await others(['green-\\d'], { regex: true })).hits.length, 1)
unlinkSync(join(proj, 'sess-4.jsonl'))
check('a chat whose file is gone is still found', (await others(['grep', 'foo'])).hits.map(h => h.source), ['chat:sess-4'])
writeFileSync(join(proj, 'late.jsonl'), JSON.stringify(user(1, 'a chat from just now, onyx-4')) + '\n')
check('others adds new chats before it looks', (await others(['onyx-4'])).hits.map(h => h.source), ['chat:late'])

save('old', [user(1, 'the topaz run'), user(2, [{ type: 'tool_result', content: [{ type: 'text', text: 'topaz output' }] }]), user(3, 'ok')])
await fillAll(home, { force: true })
check('a chat unused for 30 days loses its tool outputs and keeps its talk', (await others(['topaz'])).hits.map(h => h.kind), ['user'])

// only the user reads the index, its side files too
const idx = openIndex(home).db
check('the index, its side files and its folder are for the user alone', ['', '/chats.db', '/chats.db-wal', '/chats.db-shm'].map(f => (statSync(dataDir(home) + f).mode & 0o777).toString(8)), ['700', '600', '600', '600'])
idx.close()

// keys never enter the index
const secret = ['AKIA', 'QWERTY1234567890'].join(''), pass = 'hunter2hunter2'
save('keys', [user(1, `the maroon key is ${secret}`), user(2, `maroon login postgres://app:${pass}@db/x and "client_secret": "${pass}9"`), user(3, 'ok')])
const k = JSON.stringify((await recall({ home, session: 'keys', terms: ['maroon'], unseen: true })).hits)
check('keys and passwords are hidden, the words beside them stay', [k.includes(secret), k.includes(pass), /maroon key is \[key hidden\]/.test(k)], [false, false, true])
const plainKey = ['C1xu', '9ab3'.repeat(7)].join('')
check('a key in NAME_KEY= or clientkey= is hidden too', [mask(`PCX_KEY=${plainKey} W=1`), mask(`?clientkey=${plainKey}&a=1`)], ['PCX_KEY=[key hidden] W=1', '?clientkey=[key hidden]&a=1'])
for (const t of ['A_KEY=process.env.A_KEY_LONG_1', 'commit b18422c9ab17d0c5e2f1a7b9c3d4e5f60718293a', 'const token = process.env.API_TOKEN', 'the token: see README.md for it', 'auth: src/lib/auth2/index.ts', 'https://example.com/a@b', 'passwordResetEmailSent2: true'])
  check(`not a key: ${t.slice(0, 30)}`, mask(t), t)

// better rules reach the text that is in already, for its file may be gone
{
  const { db } = openIndex(home)
  const old = db.prepare("select id from doc where text like '%maroon key is%'").get().id
  db.prepare('update doc set text = ? where id = ?').run(`the maroon key is ${secret}`, old)
  db.exec("delete from meta where k = 'rules'")
  db.close()
  const r = await fillAll(home, { force: true }), again = await fillAll(home, { force: true })
  check('new rules for keys go over the old text, once', [r.hidden, again.hidden, JSON.stringify((await others(['maroon', 'key'])).hits).includes(secret), (await others([secret])).hits.length], [1, undefined, false, 0])
}

// forget: out of the index for good, and out of the file's bytes
forget(home, 'keys')
await fillAll(home, { force: true })
check('a forgotten chat never comes back', [(await others(['maroon'])).hits.length, (await recall({ home, session: 'keys', terms: ['maroon'] })).error], [0, 'this chat was taken out of the index with --forget'])
check('its text is gone from the file too', readFileSync(join(home, '.local/share/self-compact/chats.db')).includes('maroon'), false)

// a fence: text about a subject shows only where it is asked for
writeFileSync(join(home, '.local/share/self-compact/recall.json'), JSON.stringify({ fences: { acme: ['acme', 'rocketshop'] } }))
save('work', [user(1, 'fix the acme store'), asst(2, [{ type: 'text', text: 'The gift card race is in the walnut table.' }]), user(3, 'ok')])
save('mixed', [user(1, 'sort my walnut photos'), asst(2, [{ type: 'text', text: 'Sorted the walnut photos.' }]), ...Array.from({ length: 20 }, (_, i) => user(20 + i, `photo ${i} of the lake`)), user(50, 'now rocketshop'), asst(51, [{ type: 'text', text: 'The walnut price is wrong.' }])])
save('work2', [user(1, 'more on acme today')])
const held = await others(['walnut'])
check('a fenced subject is held back elsewhere, its turn in a mixed chat too, and the answer says so', [held.hits.map(h => h.uuid), /matches about acme are held back/.test(held.note)], [['u1', 'a2'], true])
check('held: the free half of the mixed chat shows', held.hits.map(h => h.source), ['chat:mixed', 'chat:mixed'])
check('held: a search that names the subject sees all', (await others(['walnut', 'acme'])).hits.map(h => h.source).includes('chat:work'), true)
save('asks', [user(1, 'what did we do for RocketShop?'), ...Array.from({ length: 20 }, (_, i) => asst(2 + i, [{ type: 'text', text: `step ${i}` }]))])
check('a last prompt that names it opens it too', (await others(['walnut'], { session: 'asks' })).note, undefined)
check('a chat about it sees all', (await others(['walnut'], { session: 'work2' })).hits.length, 4)

// pi: its copy by Claude Code is left out; a subagent asks about its own file, in its parent's chat
const piDir = join(home, '.pi/agent/sessions/--x--')
mkdirSync(join(piDir, 'p1'), { recursive: true })
const line = (id, role, text, up) => JSON.stringify({ type: 'message', id, parentId: up, timestamp: at(Number(id.slice(1))), message: { role, content: [{ type: 'text', text }] } })
writeFileSync(join(piDir, '2026_p1.jsonl'), [JSON.stringify({ type: 'session', id: 'p1', cwd: '/work' }), line('m1', 'user', 'paint it in saffron-6', null), line('m2', 'user', 'go', 'm1')].join('\n') + '\n')
writeFileSync(join(piDir, 'p1', '2026_s9.jsonl'), line('m3', 'assistant', 'the sub saw saffron-6', null) + '\n')
save('copy1', [{ ...user(1, 'paint it in saffron-6'), entrypoint: 'sdk-ts' }, asst(2, [{ type: 'text', text: 'saffron-6 it is' }])])
await fillAll(home, { force: true })
check("Claude Code's copy of a pi chat is left out", (await others(['saffron-6'])).hits.map(h => h.source).sort(), ['chat:p1', 'chat:p1/subagent:2026_s9'])
check('a pi subagent searches its own file', (await recall({ home, session: 's9', file: join(piDir, 'p1', '2026_s9.jsonl'), terms: ['saffron-6'], unseen: true })).hits.map(h => h.uuid), ['m3'])
check('and its parent still has it', (await recall({ home, session: 'p1', file: join(piDir, '2026_p1.jsonl'), terms: ['saffron-6'], unseen: true })).hits.map(h => h.uuid).sort(), ['m1', 'm3'])

// two fillers at once, a stuck writer, a broken file
for (let i = 0; i < 30; i++) save(`many-${i}`, Array.from({ length: 20 }, (_, j) => user(j % 60, `line ${j} of pewter-7`)))
const fillCli = () => new Promise(done => execFile(process.execPath, [fileURLToPath(new URL('../hooks/recall.mjs', import.meta.url)), '--fill', 'now'], { env: { ...process.env, HOME: home } }, (e, out) => done(JSON.parse(out))))
await Promise.all([fillCli(), fillCli(), fillCli()])
const { db } = openIndex(home)
check('three fillers at once add each text once', db.prepare("select count(*) n from doc where text like '%pewter-7%'").get().n, 600)
db.exec('begin immediate')
append('late', [user(2, 'onyx-4 once more')])
const t0 = performance.now()
const stuck = await recall({ home, session: 'late', terms: ['onyx-4'], unseen: true })
if (process.env.SHOW) console.log('stuck writer:', Math.round(performance.now() - t0), 'ms')
check('a writer that never lets go: the answer comes from what is there, and says so', [stuck.hits.map(h => h.uuid), /not in yet .*locked/.test(stuck.note), performance.now() - t0 < 6000], [['u1'], true, true])
db.exec('rollback')
db.close()
for (const x of ['-wal', '-shm']) rmSync(join(home, `.local/share/self-compact/chats.db${x}`), { force: true })
writeFileSync(join(home, '.local/share/self-compact/chats.db'), 'not a database, and long enough to be read as one'.repeat(100))
const broken2 = await recall({ home, session: 'late', terms: ['onyx-4'], unseen: true })
check('a broken index is put aside; this chat is still searched', [broken2.hits.length, /did not open/.test(broken2.note), existsSync(join(home, '.local/share/self-compact/chats.db.broken'))], [2, true, true])
check('the next search starts a new one', (await recall({ home, session: 'late', terms: ['onyx-4'], unseen: true })).note, undefined)
writeFileSync(join(home, '.local/share/self-compact/recall.json'), '{"others": false}')
check('others can be off', [/is off/.test((await others(['walnut'])).error), (await fillAll(home)).skipped], [true, 'others is off'])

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
