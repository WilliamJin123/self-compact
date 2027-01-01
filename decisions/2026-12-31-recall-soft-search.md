---
title: "Recall: soft search with an index made for one search, and folds that keep the answers"
status: current
date: 2026-12-31
area: Recall
replaces: []
replaced_by: []
extends: [2026-12-20-recall-tool]
covers: [hooks/soft.mjs, hooks/recall.mjs, hooks/recall-tool.ts, pi/main.ts, hooks/register.tsx]
sources: ["owner 12-31: can we make it soft search, and smartly exclude recent messages"]
---
On 2027-01-01 the index became a kept one, over every chat: `2027-01-01-recall-every-chat.md`. The ranking below still holds.

## Problem

Measured on pi sessions, 12-21 to 12-31. Recall was 1.3% of the tool calls, so it was not overused, but many searches were wasted:
- Every word had to match: 14 of 99 searches found nothing.
- Newest first: 38% of the hits since 12-29 were text the session still had in view, or a repeat of another hit.
- Each fold dropped an answer again. One session searched for its Jira command 9 times in two hours.

## Options

- A. Keep the exact scan, and count how many words match. Cheap, but a common word counts as much as a rare one, and a typo still finds nothing.
- B. MiniSearch, a JavaScript library: BM25 and typos. It took 4 to 9 s to index one session, and it is a dependency.
- C. SQLite's FTS5 through `node:sqlite`: BM25 and word stems, already in Node. 0.4 to 0.9 s to index the same sessions. It has no typo search: we compare rare words with its word list. (picked)
- D. Embeddings: they find "picture" for "photo". They need a model and a kept index, and with C no search came back empty.

## Choice

C, with the index made for one search and dropped. A kept index is faster, but it must follow rewinds, forks and new subagents.

- Score: BM25, times the share of the words found (rare words weigh more), times who wrote it (the user most).
- Typos: a word in fewer than 3 pieces also matches words 1 or 2 letters away. A common word also matches rare words that the user typed.
- In view: from the last entry back to the last compaction, plus what that one kept. Such matches become at most 3 short pointers. The first version hid them, and lost: sessions do miss text in plain sight.
- A fold gets the list of the searches it folds, and writes `looked up:` lines under DONE. Later folds already carry DONE word for word, so there is no new state.
- Exact scan, as before: a pattern, a session over 3 GB, a host without SQLite, or a soft search that finds nothing (a piece of a longer word, a script with no spaces).

Replay of 99 real searches, old against new, judged blind by a second model on the 85 that had old results: new better 44, old better 8, tie 33. The needed detail was in the list 59 times, before 32. No search was empty. About half of these cases were seen while the ranking was built.

Cost: 0.3 s at the median and 1.7 s at most in the replay, before 0.1 to 0.6 s. The largest pi session takes 4 s, a Claude Code session of 1.5 GB takes 9 s.

## When to switch

- A search takes over 10 s in daily use: keep the index on disk beside the part files.
- Searches fail because the words differ in meaning, not in spelling: add embeddings.
