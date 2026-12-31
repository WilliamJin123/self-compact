// The user ledger: the user's own words that still matter, carried by code from fold to fold.
// The summarizer only writes changes (add a quote, close an id); code checks each quote against
// the user's messages and keeps the rest, so a lazy fold can drop no entry. A rule or decision
// closes only with the user's own words, too.
// Pure: no engine calls.

import type { Entry, Kind, Ledger } from "../types";

export type { Kind, Ledger };

export const EMPTY: Ledger = { next: 1, entries: [] };
// Over this many tokens the oldest decisions drop, then the oldest asks; rules never drop by age.
// Half of it is for asks and decisions alone, so many rules cannot push out the open work.
export const MAX_LEDGER_TOKENS = 3_000;
const MIN_QUOTE = 4;

const KINDS: readonly Kind[] = ["ask", "rule", "decision"];
const TITLE: Record<Kind, string> = { ask: "Asks", rule: "Rules", decision: "Decisions" };

// One line, straight quotes, single spaces: how quotes and messages are compared.
export const norm = (s: string) =>
  s
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim();

// The LEDGER section the summarizer wrote: its op lines, and the summary without it.
export type Op = { add: Kind; quote: string } | { close: string; why: string };
const SECTION = /^[#*\s\d.]*LEDGER\b[:*\s]*$/im;
const NEXT = /^[#*\s\d.]*(NOW|DONE|END)\b[:*\s]*$/im;
// a note may follow the closing quote; the quote is checked against the user's words either way
const ADD = /^[\s*-]*\+\s*(ask|rule|decision)\s*:\s*["“](.+)["”][^"“”]*$/i;
const CLOSE = /^[\s*]*-\s*\[?(U\d+)\]?\s*:\s*(.+)$/i;

export const ops = (summary: string): { ops: Op[]; rest: string } => {
  const s = SECTION.exec(summary);
  if (!s) return { ops: [], rest: summary };
  const after = summary.slice(s.index + s[0].length);
  const n = NEXT.exec(after);
  const block = n ? after.slice(0, n.index) : after;
  const rest = (summary.slice(0, s.index) + (n ? after.slice(n.index) : "")).trim();
  const out: Op[] = [];
  for (const line of block.split("\n")) {
    const a = ADD.exec(line);
    if (a) out.push({ add: (a[1] as string).toLowerCase() as Kind, quote: norm(a[2] as string) });
    else {
      const c = CLOSE.exec(line);
      if (c) out.push({ close: (c[1] as string).toUpperCase(), why: (c[2] as string).trim() });
    }
  }
  return { ops: out, rest };
};

const size = (es: readonly Entry[]) => Math.ceil(es.reduce((n, e) => n + e.quote.length + 12, 0) / 3.5);

// Does this reason quote words the user typed, other than the entry's own? The summarizer often ends a quote with its own stop.
const quotesUser = (why: string, entry: Entry, said: readonly string[]) => {
  const w = norm(why);
  return [/"(.+)"/.exec(w)?.[1], ...[...w.matchAll(/"([^"]+)"/g)].map((m) => m[1])]
    .map((q) => (q ?? "").replace(/[\s.,;:!?…]+$/, ""))
    .some((q) => q.length >= MIN_QUOTE && !entry.quote.includes(q) && said.some((t) => t.includes(q)));
};

// Apply the summarizer's changes. An add counts only when its words are in a message the user typed,
// and a rule or decision closes only when the reason quotes such words.
// notes: lines for this fold's DONE (closed entries, quotes left out, entries over the cap).
export const apply = (
  ledger: Ledger,
  changes: readonly Op[],
  userTexts: readonly string[],
  max = MAX_LEDGER_TOKENS,
) => {
  const said = userTexts.map(norm);
  const entries = ledger.entries.map((e) => ({ ...e }));
  let next = ledger.next;
  const notes: string[] = [];
  let unfound = 0;
  for (const op of changes) {
    if ("close" in op) {
      const i = entries.findIndex((e) => e.id === op.close);
      const e = entries[i];
      if (!e) continue;
      if (e.kind !== "ask" && !quotesUser(op.why, e, said)) {
        notes.push(`- ledger: kept [${e.id}] ${e.kind}: the reason to close it quotes no words of the user`);
        continue;
      }
      entries.splice(i, 1);
      notes.push(`- closed [${e.id}] ${e.kind} "${e.quote}": ${op.why}`);
      continue;
    }
    if (op.quote.length < MIN_QUOTE || !said.some((t) => t.includes(op.quote))) {
      unfound++;
      continue;
    }
    if (entries.some((e) => e.quote === op.quote)) continue;
    entries.push({ id: `U${next++}`, kind: op.add, quote: op.quote });
  }
  if (unfound) notes.push(`- ledger: ${unfound} quote(s) not found in the user's messages, left out`);
  const out: Ledger = { next, entries };
  const over = () => size(out.entries) > max && size(out.entries.filter((e) => e.kind !== "rule")) > max / 2;
  for (const kind of ["decision", "ask"] as const)
    while (over()) {
      const i = out.entries.findIndex((e) => e.kind === kind);
      if (i < 0) break;
      const [e] = out.entries.splice(i, 1) as [Entry];
      notes.push(`- ledger over its cap: dropped [${e.id}] ${e.kind} "${e.quote}"`);
    }
  return { ledger: out, notes };
};

// The ledger as the recap shows it: open asks first, then rules, then decisions.
export const render = (l: Ledger) => {
  if (!l.entries.length) return "";
  const lines = [
    "USER LEDGER (the user's own words, carried by code: an ask stays until done, a rule until the user reverses it):",
  ];
  for (const kind of KINDS) {
    const es = l.entries.filter((e) => e.kind === kind);
    if (es.length) lines.push(`${TITLE[kind]}:`, ...es.map((e) => `- [${e.id}] "${e.quote}"`));
  }
  return lines.join("\n");
};

// For the summarizer: what the ledger holds now, so it writes only changes.
export const forPrompt = (l: Ledger) =>
  l.entries.length
    ? `The user ledger now. Code carries it to the next recap; never copy it, write only changes:\n${l.entries.map((e) => `[${e.id}] ${e.kind}: "${e.quote}"`).join("\n")}`
    : "The user ledger is empty.";

// No ledger in state: take it from the recap. A recap shows it whole, with ids; one from before the ledger
// has RULES lines, which become rules. So nothing is lost in the move, or when the state cannot be read.
export const seed = (prior?: string): Ledger => {
  if (!prior) return { ...EMPTY, entries: [] };
  if (/^USER LEDGER\b/m.test(prior)) {
    const entries: Entry[] = [];
    let kind: Kind | undefined;
    for (const line of prior.slice(prior.search(/^USER LEDGER\b/m)).split("\n").slice(1)) {
      const title = KINDS.find((t) => line === `${TITLE[t]}:`);
      const e = /^- \[(U\d+)\] "(.*)"$/.exec(line);
      if (title) kind = title;
      else if (e && kind) entries.push({ id: e[1] as string, kind, quote: e[2] as string });
      else break;
    }
    return { next: Math.max(0, ...entries.map((e) => Number(e.id.slice(1)))) + 1, entries };
  }
  const r = /^[#*\s\d.]*RULES\b[:*\s]*$/im.exec(prior);
  if (!r) return { ...EMPTY, entries: [] };
  const after = prior.slice(r.index + r[0].length);
  const n = NEXT.exec(after);
  const quotes = (n ? after.slice(0, n.index) : after)
    .split("\n")
    .map((l) => /^\s*[-*]\s+(.+)$/.exec(l)?.[1])
    .filter((q): q is string => !!q)
    .map((q) => norm(q.replace(/^["“](.*)["”]$/, "$1")));
  return {
    next: quotes.length + 1,
    entries: quotes.map((quote, i) => ({ id: `U${i + 1}`, kind: "rule" as const, quote })),
  };
};
