# Recall: a tool that streams the transcript in a child process

Date: 2026-12-20. Moved here from peers (`peers recall`, card 2026-11-10 there).

Extended on 2026-12-31 (soft search) and on 2027-01-01 (a kept index of every chat, `2027-01-01-recall-every-chat.md`). On pi it now runs in a process of its own too. What is below is how it began.

## Problem

A recap is an index. After a fold the model still needs exact details: a command, a path, an id, the user's words. The part files hold what each fold dropped, but not tool results over the transcript cap or subagent runs.

## Options

- A. Keep `peers recall` in peers. It works, but recall is about compaction, and a session without peers has none.
- B. A Recall tool in this plugin, reading the transcript through `$.fs.read`. One read caps at 4 MiB, and transcripts reach 800 MB: range reads, slow.
- C. A Recall tool in this plugin that runs `hooks/recall.mjs` in a child node process (`$.process.run`). The child streams the JSONL, subagents and tool results, as peers did: 776 MB in 3.0 s. (picked)

## Choice

C. The tool is always loaded (not deferred), so the model sees it after a fold. It is read only, so the plugin allows it without a prompt. `peers recall` runs this copy with the same argv and JSON.

On pi (12-22) the same `recall.mjs` runs in pi's own process: an extension has Node's file streams, and `pi/index.ts` deletes a swapped version's files after load, so no script stays for a child to run. It reads pi's session file, where a compaction entry marks the chapter and holds the recap.

A 12.6 GB session (images in base64) took 161 s on a busy Mac on 12-22, past the host's 120 s limit. The throw skipped the hook, so the host said "no hook answered". Now the script searches bytes, not decoded lines (39 s, same load), stops itself at 90 s with a partial answer, and the hook turns every fault into a result.

## When to switch

If the host gains a streamed file read, run the scan in the plugin and drop the child process.
