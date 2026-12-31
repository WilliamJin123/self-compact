// The ladder: earlier folds stay as frozen parts; only Rules, Now and Done are written new.
// Pure: plain messages in and out, no engine calls.
export type Msg = {
  role: "user" | "assistant";
  text?: string;
  toolUses?: readonly { tool?: string; input?: unknown }[];
  toolResults?: readonly { text?: string }[];
  handle?: string;
};

// One earlier fold: its part file and its DONE lines ('' once capped: then out of the recap).
// The recap names only this fold's file; earlier folds keep DONE alone; Grep the session's folder for the rest.
export type Part = { file: string; done: string };

// Parts have a cap of their own; over it the oldest drop out of the recap.
export const MAX_PARTS = 8;
export const MAX_PART_TOKENS = 6_000;

const NONE = "not saved";
// Marker lines of the recap; the next fold parses them back.
const HEAD = "[Recap of this session before this point";
const THIS = "[This fold: ";
const EARLIER = "[Earlier folds, oldest first]";
// "[Fold: <file>]" before 0.85.0, "[Fold]" since
const FOLD = "[Fold]";
// 0.4.0 shapes, read once to move a live session over
const OLD_PART = "[Folded part";
const OLD_MANY = "[Folded parts, oldest first.";
const OLD_POINTER = "[Full text of the work under DONE above: ";

// Tokens, estimated from characters; 3.5 per token is on the safe side for code and JSON.
export const tokens = (m: Msg) =>
  Math.ceil(
    ((m.text ?? "").length +
      (m.toolUses ?? []).reduce((n, u) => n + JSON.stringify(u).length, 0) +
      (m.toolResults ?? []).reduce((n, r) => n + (r.text ?? "").length, 0)) /
      3.5,
  );
const partTokens = (p: Part) => Math.ceil((p.file.length + p.done.length) / 3.5);

export const isRecap = (m: Msg) => m.role === "user" && (m.text ?? "").startsWith(HEAD);
const isOldPart = (m: Msg) => m.role === "user" && (m.text ?? "").startsWith(OLD_PART);
const isOldPointer = (m: Msg) => m.role === "user" && (m.text ?? "").startsWith(OLD_POINTER);
// The API needs a user message first; this one only when a fold keeps none (a mid-turn engine fold).
export const STUB = "[Context compacted. The recap is the last section of the system prompt.]";
// The stub names what started the fold; one without a cause is from before 12-19.
export const stubFor = (by?: string) =>
  by ? `[Context compacted ${by}. The recap is the last section of the system prompt.]` : STUB;
const STUB_RE = /^\[Context compacted( [^.\]]+)?\. The recap is the last section of the system prompt\.\]$/;
const isStub = (m: Msg) => m.role === "user" && STUB_RE.test(m.text ?? "");
// not a prompt the user typed
export const isMade = (m: Msg) => isRecap(m) || isOldPart(m) || isOldPointer(m) || isStub(m);

// A heading alone on its line, plain or with markdown round it: "DONE:", "## Done", "**3. DONE:**".
const heading = (name: string) => new RegExp(`^[#*\\s\\d.]*${name}\\b[:*\\s]*$`, "im");

// DONE of a summary, word for word, to END. 0.4.0 summaries: KEYS too, to its first gap.
export const done = (text: string) => {
  const d = heading("DONE").exec(text);
  if (!d) return text.trim();
  const rest = text.slice(d.index);
  const end = heading("END").exec(rest);
  if (end) return rest.slice(0, end.index).trim();
  const k = heading("KEYS").exec(rest);
  if (!k) return rest.trim();
  const keys = rest.slice(k.index + k[0].length).replace(/^\s+/, "");
  const gap = keys.search(/\n\s*\n/);
  return (
    rest.slice(0, k.index + k[0].length).trimEnd() +
    "\n" +
    (gap < 0 ? keys : keys.slice(0, gap))
  ).trim();
};

// NOW of a recap: what was open at that fold. '' when it has none.
export const now = (text: string) => {
  const n = heading("NOW").exec(text);
  if (!n) return "";
  const rest = text.slice(n.index + n[0].length);
  const end = heading("(?:DONE|END)").exec(rest);
  return (end ? rest.slice(0, end.index) : rest).trim();
};

// The engine wraps the summary in its own prose ("This session is being continued...", "Continue ... without
// asking"), as if the user wrote it. Kept: the summary from its first heading to END, and the engine's
// <system-reminder> blocks (its own records). No heading: the text less the wrapper's known lines.
const WRAPPER =
  /^(This session is being continued.*|Summary:\s*|If you need specific details from before compaction.*|Continue the conversation from where it left off.*|The messages after this summary are the most recent.*)$/gim;
export const body = (text: string) => {
  const reminders = (text.match(/<system-reminder>[\s\S]*?<\/system-reminder>/g) ?? []).join("\n");
  const plainText = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "");
  const starts = ["LEDGER", "RULES", "NOW", "DONE"]
    .map((h) => heading(h).exec(plainText)?.index)
    .filter((i): i is number => i !== undefined);
  let summary: string;
  if (starts.length) {
    const from = plainText.slice(Math.min(...starts));
    const end = heading("END").exec(from);
    summary = end ? from.slice(0, end.index) : from.replace(WRAPPER, "");
  } else summary = plainText.replace(WRAPPER, "");
  return { summary: summary.replace(/\n{3,}/g, "\n\n").trim(), reminders };
};

// What a recap holds: the earlier parts, and this fold's own as a part.
export const parse = (text: string): Part[] => {
  const parts: Part[] = [];
  const at = text.indexOf(`\n${EARLIER}\n`);
  const head = at < 0 ? text : text.slice(0, at);
  if (at >= 0)
    for (const block of text.slice(at + EARLIER.length + 2).split(/^(?=\[Fold[:\]])/m)) {
      const f = /^\[Fold(?:: (.*?))?\]\n?/.exec(block);
      if (f) parts.push({ file: f[1] ?? "", done: block.slice(f[0].length).trim() });
    }
  const self = /^\[This fold: (.*?)\]$/m.exec(head);
  const own = self ? head.slice(0, self.index) : head;
  parts.push({ file: self?.[1] ?? NONE, done: done(own.slice(own.indexOf("\n") + 1)) });
  return parts;
};

// 0.4.0 part messages as parts
const oldParts = (m: Msg): Part[] => {
  const t = m.text ?? "";
  if (t.startsWith(OLD_MANY))
    return t
      .split("\n")
      .slice(1)
      .filter(Boolean)
      .map((file) => ({ file, done: "" }));
  const f = /^\[Folded part\. Full text: (.*?)\]\n?/.exec(t);
  return f ? [{ file: f[1] as string, done: t.slice(f[0].length).trim() }] : [];
};

// parts: every earlier fold. after: all since the last recap, the newest work.
// prior: the recap kept in state (0.87.0: system prompt, no message); a recap message wins (older sessions).
export const split = <T extends Msg>(
  ms: readonly T[],
  prior?: string,
): { parts: Part[]; after: T[] } => {
  const r = ms.findIndex(isRecap);
  if (r < 0 && prior) return { parts: parse(prior), after: [...ms] };
  if (r >= 0) {
    const m = ms[r] as T;
    return { parts: parse(m.text ?? ""), after: [...ms.slice(0, r), ...ms.slice(r + 1)] };
  }
  // 0.4.0: leading parts, the index, then a pointer
  let i = 0;
  while (i < ms.length && isOldPart(ms[i] as T)) i++;
  const j = ms.findIndex((m, k) => k >= i && isOldPointer(m));
  const parts = ms.slice(0, i).flatMap(oldParts);
  if (j < 0) return { parts, after: ms.slice(i) };
  const file = (ms[j]?.text ?? "")
    .slice(OLD_POINTER.length)
    .split(". Read it, or Grep ")[0] as string;
  const text = ms
    .slice(i, j)
    .map((m) => m.text ?? "")
    .join("\n");
  return { parts: [...parts, { file, done: done(text) }], after: ms.slice(j + 1) };
};

// Over the cap: the oldest half loses its lines. Old DONE lines are copied, never summarized again.
// NOW is written anew at each fold, and a summary that the host wrote itself is read once by the next fold.
export const cap = (parts: readonly Part[], maxParts = MAX_PARTS, maxTokens = MAX_PART_TOKENS) => {
  const out = parts.map((p) => ({ ...p }));
  const full = () => out.filter((p) => p.done);
  while (
    full().length > 1 &&
    (full().length > maxParts || out.reduce((n, p) => n + partTokens(p), 0) > maxTokens)
  ) {
    const live = full();
    for (const p of live.slice(0, Math.max(1, Math.ceil(live.length / 2)))) p.done = "";
  }
  return out;
};

// The one text a fold leaves (a system prompt section in Claude Code, the summary in pi): ledger, now and done, then the earlier folds.
export const recap = (
  summary: string,
  parts: readonly Part[],
  file: string | undefined,
  folder: string | undefined,
  reminders = "",
): Msg => {
  const where = folder ? ` Full text of each fold: Read or Grep ${folder}.` : "";
  const lines = [
    `${HEAD}, written at compaction, not typed by the user; the USER LEDGER quotes the user. Pick up at NOW and do not mention this recap.${where}]`,
    // before the summary: parse reads DONE up to the fold line
    ...(reminders ? [reminders] : []),
    summary,
  ];
  if (folder) lines.push(`${THIS}${file ?? NONE}]`);
  const kept = parts.filter((p) => p.done);
  if (kept.length) lines.push(EARLIER, ...kept.map((p) => `${FOLD}\n${p.done}`));
  return { role: "user", text: lines.join("\n"), toolUses: [] };
};

// A part file: each message as plain text, so Read and Grep work on it.
export const plain = (ms: readonly Msg[]) =>
  ms
    .map((m) => {
      const uses = (m.toolUses ?? []).map(
        (u) => `[tool ${u.tool ?? ""}] ${JSON.stringify(u.input ?? {})}`,
      );
      // the result of a tool use is in the user message after it
      const results = (m.toolResults ?? []).map((r) => `[tool result]\n${r.text ?? ""}`);
      return [`## ${m.role}`, m.text ?? "", ...uses, ...results].filter(Boolean).join("\n");
    })
    .join("\n\n");
