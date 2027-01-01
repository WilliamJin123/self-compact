// The chat index: the text of every chat on this machine in one SQLite file, kept between searches.
// It holds its own copy of the text, so a chat whose file is gone can still be found. Keys are hidden first (mask.mjs).
// Many readers, one writer at a time (SQLite's WAL). A write is one piece of one file plus how far it was read, so a
// crash loses nothing and two fillers share the work: the second sees the new place and goes on from there.
import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, statfsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { allChats, blocksOf, PI_CHATS, readChat } from './chats.mjs'
import { mask, RULES } from './mask.mjs'
import { pieces, typedWords } from './soft.mjs'

export const dataDir = home => process.env.SELF_COMPACT_DATA || join(home, '.local/share/self-compact')
const DEFAULTS = {
  others: true, //            false: no search of other chats, and only the chat that asks is indexed
  everyMinutes: 10, //        1 to 1440: how often the other chats are added, while a session runs
  resultDays: 30, //          7 to 3650: tool outputs of a chat unused for so long are dropped; the talk and the commands stay
  freeGb: 5, //               0 to 100: with less disk space free, other chats are not added
  fences: {}, //              { name: [words] }: text about them shows only where it is asked for
}
export const settings = home => {
  try { return { ...DEFAULTS, ...JSON.parse(readFileSync(join(dataDir(home), 'recall.json'), 'utf8')) } } catch { return DEFAULTS }
}

// One row of the word index is one piece of a text: rowid = text id * PER + piece. Its column "at" says where: c<chat> f<file> k<kind>.
export const PER = 4096
const SCHEMA = `
  create table if not exists chat(id integer primary key, sid text unique, host text, cwd text, title text, last text, state text);
  create table if not exists file(id integer primary key, path text unique, chat integer, source text, size integer default 0, ino integer, chapter integer default 0, echoes text default '[]', fold integer, kept text);
  create table if not exists doc(id integer primary key, file integer, uuid text, at text, chapter integer, kind text, off integer, text text);
  create index if not exists doc_file on doc(file);
  create index if not exists doc_uuid on doc(uuid);
  create index if not exists doc_at on doc(at);
  create index if not exists file_chat on file(chat);
  create table if not exists typed(w text primary key) without rowid;
  create table if not exists meta(k text primary key, v text);
  create virtual table if not exists word using fts5(text, at, content = '', contentless_delete = 1, tokenize = 'porter unicode61');
  create virtual table if not exists vocab using fts5vocab(word, row);
  insert or ignore into meta values ('rules', '${RULES}');
  pragma user_version = 1;`

const connect = path => {
  const warn = process.emitWarning
  process.emitWarning = () => {} // Node calls node:sqlite experimental on stderr
  try {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite') ?? {}
    if (!DatabaseSync) throw new Error('Recall needs Node 22.13 or newer')
    const db = new DatabaseSync(path)
    db.exec('pragma busy_timeout = 2000; pragma journal_mode = wal; pragma synchronous = normal; pragma cache_size = -65536')
    if (!db.prepare("select 1 from sqlite_master where name = 'vocab'").get()) db.exec(SCHEMA)
    db.prepare('select max(id) from doc').get()
    return db
  } finally { process.emitWarning = warn }
}
// A file that is no database is put aside, and this search runs on a temporary index of the asking chat alone.
export const openIndex = home => {
  const dir = dataDir(home), path = join(dir, 'chats.db')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    closeSync(openSync(path, 'a', 0o600)) // SQLite gives its side files the mode of this one
    for (const [p, mode] of [[dir, 0o700], [path, 0o600]]) if ((statSync(p).mode & 0o777) !== mode) chmodSync(p, mode)
    return { db: connect(path) }
  } catch (e) {
    if (/newer|locked|busy/.test(e.message)) { if (/newer/.test(e.message)) throw e }
    else if (/malformed|not a database|corrupt/i.test(e.message)) try { for (const x of ['', '-wal', '-shm']) renameSync(path + x, `${path}.broken${x}`) } catch {}
    return { db: connect(''), alone: `the chat index did not open (${e.message}); only this chat was searched` }
  }
}
// Room for more text of other chats.
export const room = (home, set) => { const d = statfsSync(dataDir(home)); return d.bavail * d.bsize >= set.freeGb * 1e9 }
export const meta = (db, k, v) => v === undefined ? db.prepare('select v from meta where k = ?').get(k)?.v : db.prepare('insert or replace into meta values (?, ?)').run(k, String(v))

const write = (db, run) => {
  db.exec('begin immediate')
  try { const r = run(); db.exec('commit'); return r } catch (e) { try { db.exec('rollback') } catch {} throw e }
}
const dropDocs = (db, ids) => {
  const words = db.prepare('delete from word where rowid between ? and ?'), doc = db.prepare('delete from doc where id = ?')
  for (const id of ids) { words.run(id * PER, id * PER + PER - 1); doc.run(id) }
}
const wordAdder = db => {
  const add = db.prepare('insert into word(rowid, text, at) values (?, ?, ?)')
  return (id, text, { chat, file, kind }) => {
    const ps = pieces(text)
    if (ps.length > PER) ps.splice(PER - 1, Infinity, ps.slice(PER - 1).join('\n'))
    ps.forEach((p, i) => add.run(id * PER + i, p, `c${chat} f${file} k${kind.split(':')[0]}`))
  }
}
// Hides keys by new rules in the text that is here already, for its chat file may be gone.
const hideAgain = async db => {
  const next = db.prepare('select d.id, d.file, d.kind, f.chat, d.text from doc d join file f on f.id = d.file where d.id > ? order by d.id limit 500')
  const words = db.prepare('delete from word where rowid between ? and ?'), save = db.prepare('update doc set text = ? where id = ?'), add = wordAdder(db)
  let n = 0
  for (let docs, id = 0; (docs = next.all(id)).length; id = docs.at(-1).id) {
    const changed = docs.map(d => ({ ...d, now: mask(d.text) })).filter(d => d.now !== d.text)
    if (changed.length) write(db, () => { for (const d of changed) { words.run(d.id * PER, d.id * PER + PER - 1); save.run(d.now, d.id); add(d.id, d.now, d) } })
    n += changed.length
    await new Promise(r => setTimeout(r, 1)) // let a search write its own chat
  }
  meta(db, 'rules', RULES)
  return n
}
const docsOf = (db, file) => db.prepare('select id from doc where file = ?').all(file).map(x => x.id)

const titleOf = text => text.replace(/<(system-reminder|local-command-\w+)>[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)
const RECAP = 'The conversation history before this point was compacted into the following summary:' // how pi opens a folded chat
const stat = p => { try { return statSync(p) } catch { return null } }

// Adds what is new in these chats. own: the chat that asks, always read. Returns { behind }: why some text is missing, if any is.
export async function fill(db, chats, { home, own = false, late = () => false } = {}) {
  const getChat = db.prepare('select id from chat where sid = ?'), chatById = db.prepare('select * from chat where id = ?'), getFile = db.prepare('select * from file where path = ?')
  const addChat = db.prepare('insert or ignore into chat(sid, host) values (?, ?)'), addFile = db.prepare('insert or ignore into file(path, chat, source) values (?, ?, ?)')
  const addDoc = db.prepare('insert into doc(file, uuid, at, chapter, kind, off, text) values (?, ?, ?, ?, ?, ?, ?)'), addWords = wordAdder(db)
  const addTyped = db.prepare('insert or ignore into typed values (?)')
  const saveFile = db.prepare('update file set size = ?, ino = ?, chapter = ?, echoes = ?, fold = ?, kept = ? where id = ?')
  const saveChat = db.prepare('update chat set cwd = coalesce(cwd, ?), title = coalesce(title, ?), last = max(coalesce(last, ?), ?), state = ? where id = ?')
  const inPi = db.prepare("select d.text from doc d join file f on f.id = d.file join chat c on c.id = f.chat where c.host = 'pi' and d.kind = 'user' and d.at between ? and ?")
  // Claude Code inside pi (pi-claude-bridge) writes the pi chat a second time: it opens with pi's recap, or with a message of a pi chat
  const isCopy = (d, text) => {
    if (!d.entrypoint?.startsWith('sdk-')) return false
    const t = Date.parse(d.timestamp), iso = x => new Date(t + x).toISOString()
    return text.startsWith(RECAP) || (t > 0 && inPi.all(iso(-120_000), iso(120_000)).some(x => x.text === text))
  }

  // one piece of a file; false: another filler was here first
  const save = (chat, file, from, now, docs, about) => write(db, () => {
    if (getFile.get(file.path).size !== from) return false
    for (const d of docs) {
      const id = Number(addDoc.run(file.id, d.uuid, d.at, d.chapter, d.kind, d.off, d.text).lastInsertRowid)
      addWords(id, d.text, { chat: chat.id, file: file.id, kind: d.kind })
      if (d.kind === 'user') for (const w of typedWords(d.text)) addTyped.run(w)
    }
    saveFile.run(now.size, now.ino, now.chapter, JSON.stringify(now.echoes), now.fold, now.kept, file.id)
    const last = docs.at(-1)?.at ?? ''
    saveChat.run(about.cwd ?? null, about.title || null, last, last, about.state ?? null, chat.id)
    return true
  })

  for (const c of chats) {
    for (const f of c.files) {
      if (late()) return { behind: 'time was up' }
      const st = stat(f.path)
      if (!st) continue // gone since the folder was read
      let file = getFile.get(f.path), chat = file && chatById.get(file.chat)
      if (file && file.size === st.size && file.ino === st.ino && !(own && chat.state === 'copy')) continue
      if (!file) {
        write(db, () => { addChat.run(c.chat, c.host); addFile.run(f.path, getChat.get(c.chat).id, f.source) })
        file = getFile.get(f.path)
        chat = chatById.get(file.chat)
      }
      if (chat.state === 'forgotten' || (chat.state === 'copy' && !own)) continue
      if (file.ino !== null && (file.ino !== st.ino || file.size > st.size)) { // another file under this name: read it again
        write(db, () => { dropDocs(db, docsOf(db, file.id)); saveFile.run(0, null, 0, '[]', null, null, file.id) })
        file = getFile.get(f.path)
      }
      if (f.source.startsWith('tool-result:')) {
        let text
        try { text = readFileSync(f.path) } catch { continue }
        const at = st.mtime.toISOString()
        const docs = text.subarray(0, 1024).includes(0) ? [] : [{ uuid: null, at, chapter: null, kind: 'result', off: 0, text: mask(text.toString('utf8')) }]
        save(chat, file, 0, { size: st.size, ino: st.ino, chapter: 0, echoes: [], fold: null, kept: null }, docs, {})
        continue
      }
      const echoes = new Set(JSON.parse(file.echoes))
      const now = { size: file.size, ino: st.ino, chapter: file.chapter, fold: file.fold, kept: file.kept }
      for await (const { lines, end } of readChat(f.path, now.size)) {
        const docs = [], about = {}, main = f.source === 'main'
        for (const { off, d } of lines) {
          if (main) about.cwd ??= d.cwd
          for (const b of blocksOf(d, echoes)) {
            if (b.kind === 'compaction') { now.chapter++; now.fold = off; now.kept = d.firstKeptEntryId ?? null; continue }
            if (!b.text) continue
            const text = mask(b.text)
            if (main && b.kind === 'user' && !chat.title && !about.title) {
              about.title = titleOf(text)
              if (!own && about.title && isCopy(d, text)) about.state = 'copy'
            }
            docs.push({ uuid: d.uuid ?? d.id ?? null, at: d.timestamp ?? null, chapter: now.chapter, kind: b.kind, off, text })
          }
        }
        const from = now.size
        now.size = end
        if (about.state) docs.length = 0
        if (!save(chat, file, from, { ...now, echoes: [...echoes] }, docs, about)) break
        if (about.state) break
        chat.title ??= about.title
        if (late()) return { behind: 'time was up' }
        if (!own) await new Promise(r => setTimeout(r, 5)) // let a search write its own chat
      }
    }
  }
  return {}
}

// All chats, for the background: one filler at a time, then the old tool outputs go.
export async function fillAll(home, { force = false, late } = {}) {
  const set = settings(home)
  if (!set.others) return { skipped: 'others is off' }
  const { db, alone } = openIndex(home)
  try {
    if (alone) return { skipped: alone }
    if (!room(home, set)) return { skipped: `less than ${set.freeGb} GB free` }
    const now = Date.now(), [pid, since] = (meta(db, 'filling') ?? '0 0').split(' ').map(Number)
    const alive = pid && pid !== process.pid && now - since < 30 * 60_000 && (() => { try { process.kill(pid, 0); return true } catch { return false } })()
    if (!force && (alive || now - Number(meta(db, 'filled') ?? 0) < set.everyMinutes * 60_000)) return { skipped: alive ? 'another one runs' : 'done a moment ago' }
    meta(db, 'filling', `${process.pid} ${now}`)
    const hidden = meta(db, 'rules') === String(RULES) ? 0 : await hideAgain(db)
    const chats = [...allChats(home)]
    const r = await fill(db, chats, { home, late })
    const old = new Date(now - set.resultDays * 86_400_000).toISOString()
    const stale = db.prepare("select d.id from doc d join file f on f.id = d.file join chat c on c.id = f.chat where c.last < ? and d.kind = 'result'").all(old).map(x => x.id)
    for (let i = 0; i < stale.length; i += 500) write(db, () => dropDocs(db, stale.slice(i, i + 500)))
    if (!r.behind) meta(db, 'filled', Date.now())
    meta(db, 'filling', '0 0')
    db.exec('pragma wal_checkpoint(truncate)')
    return { ...r, chats: chats.length, dropped: stale.length, ...(hidden ? { hidden } : {}), ms: Date.now() - now }
  } finally { db.close() }
}

// Takes a chat out for good: its text goes, and it is never read again.
export const forget = (home, sid) => {
  const { db, alone } = openIndex(home)
  try {
    if (alone) return { error: alone }
    const chat = db.prepare('select * from chat where sid = ?').get(sid)
    if (!chat) return { error: `no chat ${sid} in the index` }
    const texts = write(db, () => {
      let n = 0
      for (const f of db.prepare('select id from file where chat = ?').all(chat.id)) { const ids = docsOf(db, f.id); dropDocs(db, ids); n += ids.length }
      db.prepare("update chat set state = 'forgotten', title = null, cwd = null where id = ?").run(chat.id)
      db.exec('delete from typed')
      const add = db.prepare('insert or ignore into typed values (?)')
      for (const d of db.prepare("select text from doc where kind = 'user'").iterate()) for (const w of typedWords(d.text)) add.run(w)
      return n
    })
    db.exec("insert into word(word) values ('optimize'); vacuum; pragma wal_checkpoint(truncate)") // a delete alone leaves the text in free pages
    return { forgotten: sid, texts }
  } finally { db.close() }
}
