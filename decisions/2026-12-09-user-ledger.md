# The user ledger: code carries the user's words, the summarizer sends changes

Date: 2026-12-09. Version 0.88.0.

## Problem

The recap kept a RULES list that the summarizer rewrote at each fold. One lazy fold lost rules for good: a session with 231 folds ended with the line "All rules in the earlier recap still stand. Copy them as they are." in place of the rules. A short test also showed a one-off request ("Fix anything that fails") filed as a standing rule, and a commit trailer from a system reminder filed as the user's rule.

## Options

- A. Keep the RULES list; after each fold, code puts back any earlier rule the summary dropped. Small, but it covers rules only, and tasks still pass for rules.
- B. A user ledger in plugin state: the user's own words, each an ask, a rule or a decision, with an id. The summarizer sends only changes (add a quote, close an id with why). Code checks each quote against the user's messages and carries the rest. (picked)
- C. Write rules to CLAUDE.md or memory. They last across sessions, but the plugin edits files the user did not name, and one session's rules reach the others.

## Choice

B. Each kind ends its own way: an ask when the work is done, a rule when the user reverses it, a decision when a later one replaces it. Paraphrase and lazy folds are no longer ways to lose an entry. The cost is a strict change format: a change list that does not parse means no changes, so nothing is lost.

## Changed 2026-12-31 (0.94.0)

- A rule or a decision closes only when the reason quotes the user's words. Before, code closed any id the summarizer named. In 184 real folds in pi, 14 of 15 such closes already did, so the check costs nothing.
- Asks and decisions keep half of the cap for themselves. Before, rules over 3k tokens pushed out every open ask. The largest real ledger so far is 1,459 tokens.
- On Claude Code, the plugin's own `next` prompt, notices and other sessions' messages no longer count as typed.
- Still open: a new rule that the summarizer does not list is lost, and nothing notices it.

## When to switch

If summarizers start to misfile kinds often, move the kind call to code (keywords such as "never", "always", "from now on") and leave the model only the close. If ledgers outgrow the 3k cap in real use, move closed and old entries to the fold files and keep only ids in the recap.
