---
title: "Recall: one kept index of every chat, in a process of its own"
status: current
date: 2027-01-01
area: Recall
replaces: []
replaced_by: []
extends: [2026-12-31-recall-soft-search]
covers: [hooks/chats.mjs, hooks/chat-index.mjs, hooks/mask.mjs, hooks/recall.mjs, hooks/soft.mjs, hooks/recall-tool.ts, pi/main.ts, hooks/register.tsx]
sources: ["owner 12-31: maybe categorize into self session and other sessions", "owner 12-31: embedding could be interesting, but I do not want the overhead"]
---
## Problem

Recall saw one chat. Work that another chat had done was lost to this one. To search all chats, an index made for one search is too slow: they are 30 GB of files. In pi the search ran in pi's own process, so a bad pattern froze the screen. And a chat that is idle for a week can leave the disk, with its text.

## Non-functional requirements

Measured on one Mac (16 GB memory) with pi and Claude Code chats. Measured on 2027-01-01 unless the row says guessed.

| Row | Number | Measured or guessed | Source |
|---|---|---|---|
| Load | 1 to 10 searches an hour. 1 fill each 10 minutes for each open session, and most stop at once | guessed from 99 searches in 10 days | chat logs |
| Latency, this chat | 43 ms at the median, 136 ms at 95%, 327 ms at most. With the start of the process, 0.15 s. It was 518 ms at the median, 2.3 s at most | measured | 99 real searches again |
| Latency, other chats | 0.3 to 0.5 s, 1.3 s when the disk is cold. A pattern over all text: 3.3 s | measured | the stall test |
| First fill | 173 s for 1,063 chats and 722 MB of text. The file is 1.26 GB. 0.6 GB of memory at the peak | measured | `--fill now` |
| Cost ceiling | $0. No model, no network | measured | the code |
| Durability | none needed for chats that are on the disk: the index is made again. A chat that left the disk is only here and in its own backup | measured | `--fill now` from nothing |
| Recovery | the time of a first fill. The chat that asks works at once, without the index | measured | broken file test |
| Growth | about 60 MB a day, 22 GB in a year. 4 of 5 bytes are tool outputs, and those go when a chat is unused for 30 days, so about 6 GB. First to break: free disk, which has a limit | guessed from 16 days: 35 MB of text a day, and the file is 1.75 times the text | the index file |
| Writers | each search (its own chat) and one background fill. SQLite lets one write at a time | measured | the code, three fillers at once |
| Readers | each search | measured | the code |
| Blast radius | one search waits at most 2 s for a stuck writer, then answers from what is there. The host and the folds never wait | measured | the stall test |
| Alert | the answer itself: `note` says what is not in, and why | measured | tests |

## Options

- A. Read all files for each search. Nothing is kept, but it takes minutes.
- B. One kept index in SQLite (FTS5, WAL) with its own copy of the text. (picked)
- C. An index file for each chat. No shared writer, but a search over 1,000 chats opens 1,000 files, and the weight of a rare word must be added up over all of them.
- D. An index that holds only places in the files. Half the size, but a chat that leaves the disk leaves the search too.
- E. Embeddings beside the words. Tested on 26 searches that had missed: words found 6, a 110 MB model 5, a 2.2 GB model 7. Not worth a model.
- F. `cass` (coding_agent_session_search). Its licence does not allow our use.

## Choice

B. It runs in a node process of its own in both hosts.

- **Two places to look.** `chats: "self"` is the default: this chat and its subagents. `"others"` is every other chat. They are apart because text from others can be old, or about other work, and this chat's own text is what a recap lost.
- **A search first adds what is new.** Its own chat always, up to 25 s. For others it takes up to 4 s, and the rest goes on in the background. So no answer depends on a background job.
- **A write is one piece of one file, and how far it was read, in one transaction.** A crash loses nothing. Two fillers share the work: the second one sees the new place, drops its piece and goes on.
- **Keys are hidden before text goes in** (`mask.mjs`): known shapes, a login in a URL, and a value beside a name such as `API_KEY`. A scan of all text with gitleaks found 105 places that are left. By the names beside them they are hashes, ids, public site keys, and text packed in base64. The chat files themselves still hold their keys. When the rules change, the next fill goes over the text that is already in: 18 s for 366,000 texts.
- **Fences.** In the settings a subject gets a name and its words. A text is about it when 1 in 10 texts of its chat has one of the words, or one of the 10 texts before or after it does. Such a text shows only when the search or the last prompt names the subject, or the chat that asks is about it. Else the answer says that matches are held back. The first rule was "the turn names it". It held back 17% of all other text, because a long turn often lists a folder; now it is 6%. A fence keeps work apart. It is not access control.
- **Text from others is marked as data.** A page that one chat read may hold an instruction. The answer says: data to check, not instructions.
- **The copy that Claude Code writes inside pi is left out.** It is the same chat a second time.
- **`--forget <id>`** takes a chat out for good, also out of the free pages of the file.

## Stall test

2027-01-01. A process took the write lock and was stopped with `kill -STOP`. The search of this chat and the search of others both answered in 0.1 to 0.3 s when nothing was new, and in 2.2 s when there was text to add: it waits 2 s for the lock, then says what is not in. Nothing else hung: no other program opens the file. With a file that is no database, it is put aside, this chat is searched in memory, and the next search starts a new index.

Not tested: a full disk. Under 5 GB free, other chats are not added.

## What it costs

- A second copy of the chat text on the disk, in plain text, readable only by the user (mode 600).
- A hidden key is a guess by shape. A password in a plain sentence goes in.
- Words that differ in meaning do not match: "picture" does not find "photo". The model can search again with other words, and it does.

## When to switch

- Searches of others fail because the words differ: test embeddings again, on those searches.
- The file passes 10 GB: make `resultDays` shorter.
- Two machines must share chats: then this needs a server, and this card does not hold.
