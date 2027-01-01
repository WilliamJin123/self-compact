import type { Register, SessionMessage } from "claude-code";
import { body, cap, isMade, plain, recap, STUB, split, stubFor, tokens } from "./ladder.ts";
import { apply, forPrompt, type Ledger, ops, render, seed } from "./ledger.ts";

export { STUB };

import {
  DESCRIPTION,
  decide,
  fold,
  instructionsFor,
  isContinue,
  k,
  limits,
  REMIND,
  remindRule,
  SCHEMA,
  TOOL,
} from "./when-done.ts";
import { FILL_MS, keepAnswers, RECALL, RECALL_DESCRIPTION, RECALL_SCHEMA, type RecallInput, recallArgv, recallMs, SLOW } from "./recall-tool.ts";

export { tokens };

// The index and the verbatim tail stay under this many tokens: a ceiling, not a target. Parts have their own cap (ladder.ts).
const BUDGET = 8_000;
// The verbatim tail is at most this share of the conversation, and only what the budget leaves.
const TAIL = 0.1;
// Under the home folder: one folder per session, one file per fold.
const PARTS = ".claude/compact-parts";

// What every compaction adds to the summarizer's instructions. A word cap holds better than a token cap.
// Index, not story: the full text stays on disk. The headings are exact: the next fold cuts DONE out by them.
const FOCUS = `This overrides the section list above. Write a recap, not a story. The full text of the session stays on disk, in files the recap names. Use as few words as you can, at most 500. Write three parts in this order, each under its heading alone on a line:
LEDGER:
Changes to the user ledger, one per line. The ledger holds the user's own words that still matter; code carries it from fold to fold, so never copy its entries. Use only these forms:
+ rule: "<the user's exact words>" for a standing instruction, preference or correction that holds beyond one task.
+ ask: "<the user's exact words>" for a request that is still not done at the end of this conversation.
+ decision: "<the user's exact words>" for the user's pick between options, or a call on a design.
- U<n>: <why> to close an entry: an ask now done (name the commit or result), or a rule or decision the user reversed (quote the words that reversed it).
Copy each quote exactly from a message the user typed: one sentence or a short span, never a paraphrase. Never quote a system reminder, a skill, a tool result, a file or your own words. A request finished in this conversation is no ask; it goes under DONE. Write "none" when nothing changed.
NOW:
The open task, its exact state, and the next step.
DONE:
One line per finished piece, with its file paths, commits and task ids, and any rare word (an error text, a flag) that a search for it would need.
END
Write the line END last, alone.
DONE has a boundary. The earlier recap (it starts "[Recap of this session") holds the earlier folds, and its DONE lines are saved already. Never copy them. Your DONE lists only the work done after it.
Leave out tool output, code, and any fact a file, commit or task already holds.`;
const TAILED = `The newest messages may follow this summary word for word. Still cover the newest work in a few lines, so nothing is lost if they do not.`;

// A clean cut starts at a prompt the user typed: a user message with text and no tool results. A recap is not a prompt.
const isPrompt = (m: SessionMessage) =>
  m.role === "user" && !m.toolResults?.length && (m.text ?? "").trim() !== "" && !isMade(m);

// What the user typed in a prompt: less what the engine and this plugin put there in the same shape
// (our own `next`, a notice, another session's message, a skill, a command's output). '' when nothing is left.
// `Message from`, `[peers work queue`: what the peers plugin submits, with or without the engine's line above it.
const NOT_TYPED =
  /^(Another Claude session sent |The \S+ plugin sent a message:|Message from .*, another agent session, not the user\.|\[peers work queue |Base directory for this skill: |\[Request interrupted by user)/;
export const typedIn = (text: string) => {
  const t = text
    .replace(/<(system-reminder|task-notification|local-command-stdout|local-command-stderr|local-command-caveat)>[\s\S]*?<\/\1>/g, "")
    .trim();
  return isContinue(t) || NOT_TYPED.test(t) ? "" : t;
};

// The earliest index whose tail fits in `room` tokens and starts at a prompt; ms.length when none fits.
export const cutAt = (ms: readonly SessionMessage[], room: number) => {
  let tail = 0;
  let best = ms.length;
  for (let i = ms.length - 1; i > 0; i--) {
    const m = ms[i] as SessionMessage;
    tail += tokens(m);
    if (tail > room) break;
    if (isPrompt(m)) best = i;
  }
  return best;
};

export const told = (asked?: string, prior?: string, ledger?: string, searches?: string) =>
  (asked ? `${asked}\n\n${FOCUS}` : FOCUS) +
  (searches ? `\n\n${searches}` : "") +
  (ledger ? `\n\n${ledger}` : "") +
  (prior ? `\n\nThe earlier recap, from the system prompt (not in the messages):\n${prior}` : "");

// The recap (one string, read by prompt.compose) and the ledger, saved in one write so neither lands without
// the other. Kept with the transcript: a resume or fork brings them back.
const FOLD = { plugin: "self-compact", key: "fold" } as const;
// The two keys of a chat saved before FOLD: read while FOLD is missing, never written.
const RECAP = { plugin: "self-compact", key: "recap" } as const;
const LEDGER = { plugin: "self-compact", key: "ledger" } as const;
export const SECTION = "self-compact:recap";

// One fold, planned: the earlier parts, what the engine wrote, what is folded now, what stays word for word.
// undefined: the result has a shape this mod does not know; the engine's result stands.
// ladder false: no parts, no files; the recap holds this fold's summary alone.
export const plan = (
  input: readonly SessionMessage[],
  out: readonly SessionMessage[],
  budget = BUDGET,
  ladder = true,
  prior?: string,
) => {
  const ids = new Set(input.map((m) => m.handle).filter(Boolean));
  if (ids.size === 0 || !out.some((m) => m.handle)) return undefined;
  const fresh = out.filter((m) => !m.handle || !ids.has(m.handle));
  if (fresh.length === 0) return undefined;
  const s = ladder ? split(input, prior) : { parts: [], after: input.filter((m) => !isMade(m)) };
  // Messages the engine itself kept are never dropped: the tail starts at the first of them or earlier.
  const kept = out.find((m) => m.handle && ids.has(m.handle));
  const k = kept ? s.after.findIndex((m) => m.handle === kept.handle) : -1;
  const total = input.reduce((n, m) => n + tokens(m), 0);
  const room = Math.min(budget - fresh.reduce((n, m) => n + tokens(m), 0), total * TAIL);
  const start = Math.min(cutAt(s.after, Math.max(room, 0)), k < 0 ? s.after.length : k);
  return { parts: cap(s.parts), fresh, body: s.after.slice(0, start), tail: s.after.slice(start) };
};

// One fold: the recap (the summary, then the earlier parts) for the system prompt, and the newest originals.
// A fresh message that is not plain user text (tool blocks, an assistant turn) stays as the engine made it.
// undefined: a result this mod does not know; the engine's stands.
export const shape = (
  input: readonly SessionMessage[],
  out: readonly SessionMessage[],
  folder: string | undefined = PARTS,
  file?: string,
  budget = BUDGET,
  ladder = true,
  prior?: string,
  edit: (summary: string) => string = (x) => x,
  by?: string,
) => {
  const p = plan(input, out, budget, ladder, prior);
  if (!p) return undefined;
  const plainText = (m: SessionMessage) =>
    m.role === "user" && !m.toolUses?.length && !m.toolResults?.length;
  const b = body(
    p.fresh
      .filter(plainText)
      .map((m) => m.text ?? "")
      .join("\n\n"),
  );
  const r = recap(edit(b.summary), p.parts, file, ladder ? folder : undefined, b.reminders);
  const kept = [...p.fresh.filter((m) => !plainText(m)), ...p.tail] as SessionMessage[];
  const first = kept[0];
  const opens = first?.role === "user" && !first.toolResults?.length;
  const messages = opens ? kept : [{ role: "user", text: stubFor(by), toolUses: [] }, ...kept];
  return { recap: r.text ?? "", messages: messages as SessionMessage[] };
};

// A notice the model has nothing to do for: its summary, else undefined (a failure, a subagent's report,
// a Monitor event all wake it).
export const quietNotice = (text: string) => {
  const summary = /<summary>([\s\S]*?)<\/summary>/.exec(text)?.[1]?.trim();
  if (!summary) return undefined;
  if (/<status>completed<\/status>/.test(text) && /^Background command .* completed \(exit code 0\)$/.test(summary))
    return summary;
  if (/<status>stopped<\/status>/.test(text) && /didn't finish before the previous session ended/.test(summary))
    return summary;
  return undefined;
};
export const HELD = (notes: string[]) =>
  `While the work was closed after the last fold, these finished and did not wake you:\n${notes.map((n) => `- ${n}`).join("\n")}`;

// What started a fold, as a code and as the stub's words.
export const causeOf = (trigger: string, plugin?: "done" | "done+next" | "gate") => {
  const by =
    trigger === "auto" ? "engine" : trigger === "manual" ? "user" : (plugin ?? "plugin");
  const words = {
    done: "by CompactWhenDone",
    "done+next": "by CompactWhenDone, a next turn follows",
    gate: "by the hard gate",
    engine: "by Claude Code's autocompact",
    user: "by /compact",
    plugin: "by a plugin",
  }[by];
  return { by, words };
};

// On unless COMPACT_LADDER is off, 0, false or no.
export const ladderOn = (v: string | undefined) => !/^(off|0|false|no)$/i.test((v ?? "").trim());

// After a fold the engine attaches again each file read before it, as a "file" attachment: one line each now.
// A file the user @-mentioned keeps its text. Module memory: a reload forgets mentions, which are then trimmed too.
const mentioned = new Set<string>();
export const readPath = (text: string) => {
  const p =
    /^Called the Read tool with the following input: \{"file_path":"((?:[^"\\]|\\.)*)"/.exec(
      text,
    )?.[1];
  return p === undefined ? undefined : (JSON.parse(`"${p}"`) as string);
};
export const fileNote = (path: string) =>
  `${path} was read before the last compaction. Read it again if you need its text.`;

// CompactWhenDone: its registered name, the main loop's turn, and the fold it set for that turn.
let registered: string | undefined;
// Recall: its registered name.
let recallTool: string | undefined;
let turn = "";
let pending: { turn: string; instructions: string; next?: string } | undefined;
// The names above are set at session.start; this one holds with no state.
const isRecall = (tool: string | undefined) => tool !== undefined && (tool === recallTool || tool === `mcp__self-compact__${RECALL}`);
// When the chat index was last asked to take in the other chats.
let filled = 0;
// The turn that got the reminder: once per turn.
let reminded = "";
// Set by a CompactWhenDone fold with no next: the work is closed until a new prompt.
let closed = false;
// Notices held back while closed: given to the model with the next prompt.
let held: string[] = [];
// What started the plugin's own fold: read once by session.compact.
let cause: "done" | "done+next" | "gate" | undefined;
// Inside pi's Claude Code child (pi-claude-bridge, pi-claude-subscription): pi owns the
// conversation and its compaction (self-compact's pi extension), so this plugin does nothing.
let off = false;
export const inPi = (v: string | undefined) =>
  !!(v ?? "").trim() && !/^(0|false|no|off)$/i.test((v ?? "").trim());

export const register: Register = (on, options) => {
  const num = (v: unknown, d: number) => (typeof v === "number" && v >= 0 ? v : d);
  const hard = num(options?.hardGateTokens, 215_000);
  const floor = num(options?.floorTokens, 75_000);
  const remind = remindRule(options?.remindAfter);

  on("session.start", async ($, e, next) => {
    off = inPi(await $.env.get("PI_CODING_AGENT").catch(() => undefined));
    if (off) return next(e);
    // isDeferred false: behind ToolSearch the when-rules would never load
    await $.tool
      .register({
        name: TOOL,
        title: "Compact when done",
        description: DESCRIPTION,
        inputSchema: SCHEMA,
        isDeferred: false,
      })
      .then((r) => (registered = r.tool))
      .catch(() => undefined);
    await $.tool
      .register({
        name: RECALL,
        title: "Recall",
        description: RECALL_DESCRIPTION,
        inputSchema: RECALL_SCHEMA,
        isDeferred: false,
      })
      .then((r) => (recallTool = r.tool))
      .catch(() => undefined);
    return next(e);
  });
  on("turn.start", async ($, e, next) => {
    if (off || e.agentId !== undefined) return next(e);
    turn = e.turnId;
    pending = undefined;
    $.ui.status(undefined);
    return next(e);
  });
  // The plugin's own tool needs no permission rule: it only folds this session. A deny rule still wins.
  on("tool.check", async (_$, e, next) => {
    const r = await next(e);
    const own = e.tool !== undefined && (e.tool === registered || isRecall(e.tool));
    if (!own || r.decision === "deny") return r;
    return { decision: "allow" as const, reason: "self-compact allows its own tool" };
  });
  on("tool.run", async ($, e, next) => {
    // Recall: read only, any loop, in a node process of its own.
    // A throw here would skip the hook, and the host then says that no hook answered: every fault is a result.
    if (!off && isRecall(e.tool)) {
      const input = e as unknown as RecallInput;
      try {
        const argv = recallArgv(input, { session: await $.session.id(), unseen: e.agentId !== undefined });
        if (typeof argv === "string") return { result: argv, isError: true };
        const r = await $.process.run(["node", `${$.plugin.root}/hooks/recall.mjs`, ...argv], { timeoutMs: recallMs(input) });
        return r.exitCode === 0
          ? { result: r.stdout }
          : { result: r.stdout || r.stderr || `recall exited ${r.exitCode}`, isError: true };
      } catch (err) {
        const why = String((err as Error)?.message ?? err).slice(0, 300);
        return { result: `Recall failed: ${input.regex && /time/i.test(why) ? SLOW : why}`, isError: true };
      }
    }
    if (off || registered === undefined || e.tool !== registered) return next(e);
    if (e.agentId !== undefined)
      return { deny: "Only the main conversation compacts. A subagent ends with its report." };
    const input = e as unknown as { why?: string; keep?: string; next?: string };
    const after = input.next?.trim();
    const { context } = await $.session.usage();
    const l = limits(hard, floor, context.window);
    if (context.tokens === undefined || context.tokens < l.floor)
      return {
        result: `Not compacted: the context is ${k(context.tokens ?? 0)} tokens, under the ${k(l.floor)} floor. ${after ? `Go on now with: ${after}` : "End the turn as usual."}`,
      };
    pending = { turn, instructions: instructionsFor(input.why ?? "", input.keep), next: after };
    $.ui.status("compact pending");
    return { result: "Compaction set: it runs as this turn ends.", isEnd: true };
  });
  on("tool.call", { tool: "Bash" }, async ($, e, next) => {
    const r = await next(e);
    if (off || !remind || e.agentId !== undefined || reminded === turn || "deny" in r || r.isError)
      return r;
    if (!remind.test(e.command)) return r;
    const { context } = await $.session.usage();
    const l = limits(hard, floor, context.window);
    if (context.tokens === undefined || context.tokens < l.floor) return r;
    reminded = turn;
    return { ...r, context: [...(r.context ?? []), REMIND(context.tokens)] };
  }).catch((_$, e, next) => next(e));
  // The one place a fold starts: a compaction raises no turn.complete, so it cannot start another.
  on("turn.complete", async ($, e, next) => {
    if (off || e.agentId !== undefined) return next(e);
    // What other chats said goes into the chat index, in a process of its own. Its faults never reach the fold below.
    void (async () => {
      const now = await $.clock.now();
      if (now - filled < FILL_MS) return;
      filled = now;
      await $.process.run(["node", `${$.plugin.root}/hooks/recall.mjs`, "--fill-behind"]);
    })().catch(() => undefined);
    const usage = await $.session.usage().catch(() => undefined);
    const d = decide({
      pending,
      turn: e.turnId,
      reason: e.reason,
      tokens: usage?.context.tokens,
      gate: limits(hard, floor, usage?.context.window ?? Number.POSITIVE_INFINITY).gate,
    });
    pending = undefined;
    if (d) {
      cause = d.by === "gate" ? "gate" : d.next ? "done+next" : "done";
      closed = cause === "done";
      fold($, d.instructions, d.next);
    }
    else $.ui.status(undefined);
    return next(e);
  });
  // After closed work, a notice that asks nothing (a command that passed, a task a restart stopped)
  // starts no turn: the user sees it, and the model gets it with the next prompt.
  on("prompt.submit", async ($, e, next) => {
    if (off || e.agentId !== undefined) return next(e);
    if (closed && e.origin?.kind === "task-notification") {
      const quiet = quietNotice(e.text);
      if (quiet) {
        held = [...held, quiet].slice(-20);
        return { drop: `Not woken (work was closed at the fold): ${quiet}` };
      }
    }
    // Any other notice wakes the model, which may then start work and wait for a command: open again.
    closed = false;
    if (!held.length) return next(e);
    const got = held;
    held = [];
    return next({ ...e, context: [...(e.context ?? []), HELD(got)] });
  });
  on("prompt.mention", async (_$, e, next) => {
    mentioned.add(e.path);
    return next(e);
  });
  on("prompt.attachment", { type: "file" }, async ($, e, next) => {
    if (off || e.agentId) return next(e);
    const path = readPath(e.text);
    if (path === undefined || mentioned.has(path)) return next(e);
    const v = await $.env.get("COMPACT_LADDER").catch(() => "");
    return ladderOn(v) ? next({ ...e, text: fileNote(path) }) : next(e);
  });
  // The recap as the last system prompt section, main thread only: a teammate renders its lead's prompt.
  on("prompt.compose", async ($, e, next) => {
    const r = await next(e);
    if (off || e.traits.includes("teammate")) return r;
    const value = await $.state
      .get(FOLD)
      .then(async (f) => f.value?.recap ?? (await $.state.get(RECAP)).value)
      .catch(() => undefined);
    if (!value) return r;
    const sections = r.sections.filter((x) => x.id !== SECTION);
    return { sections: [...sections, { id: SECTION, text: value, scope: "session" as const }] };
  });
  on("session.compact", async ($, e, next) => {
    // Subagents and forks: their transcripts hold no talk with the user, and the recap is main's.
    if (off) return next(e);
    if (e.agentId || !e.messages?.length) return next({ ...e, instructions: told(e.instructions) });
    // A read that fails throws: the engine folds alone, and no empty ledger is saved over the good one.
    const saved = (await $.state.get(FOLD)).value;
    const prior = saved ? saved.recap : (await $.state.get(RECAP)).value;
    // No ledger yet: a recap from before it gives its RULES lines as rules.
    const ledger = saved ? saved.ledger : ((await $.state.get(LEDGER)).value ?? seed(prior));
    const searches = keepAnswers(e.messages.flatMap((m) => m.toolUses ?? []).flatMap((u) => (isRecall(u.tool) ? [u.input] : [])));
    const instructions = told(e.instructions, prior, forPrompt(ledger), searches);
    // Precompute: its result is reused later, when the newest messages have moved on, so the tail is added only then.
    if (e.trigger === "precompute") return next({ ...e, instructions });
    const why = causeOf(e.trigger, cause);
    cause = undefined;
    const done = await next({ ...e, instructions: `${instructions}\n\n${TAILED}` });
    if (done.skip !== undefined || !done.messages) return done;
    // The new recap goes out once the fold starts the prefix over; a resume or fork brings it back.
    // The summarizer's ledger changes, checked against what the user typed; the rest carries over.
    const said = e.messages.filter(isPrompt).map((m) => typedIn(m.text ?? ""));
    let kept: Ledger = ledger;
    const edit = (summary: string) => {
      const o = ops(summary);
      const a = apply(ledger, o.ops, said);
      kept = a.ledger;
      return [render(kept), o.rest, ...a.notes].filter(Boolean).join("\n");
    };
    const keep = async (s: ReturnType<typeof shape>) => {
      if (!s) return done;
      await $.state.set(FOLD, { recap: s.recap, ledger: kept }, { lasts: "transcript" });
      await $.ui.invalidate("prompt.section");
      return { ...done, messages: s.messages };
    };
    // $.env.get takes a literal name only
    const dir = (v: Promise<string | undefined>) =>
      v.then((s) => (s ?? "").replace(/\\/g, "/").replace(/\/+$/, "")).catch(() => "");
    if (!ladderOn(await dir($.env.get("COMPACT_LADDER"))))
      return keep(
        shape(e.messages, done.messages, PARTS, undefined, BUDGET, false, prior, edit, why.words),
      );
    const p = plan(e.messages, done.messages, BUDGET, true, prior);
    if (!p) return done;
    // The full text of what this fold drops. A failed write never stops the compaction: the recap then names no file.
    // COMPACT_PARTS_DIR: a host that limits what its agent reads puts the files where the agent may read them.
    const home = (await dir($.env.get("HOME"))) || (await dir($.env.get("USERPROFILE")));
    const root = (await dir($.env.get("COMPACT_PARTS_DIR"))) || (home ? `${home}/${PARTS}` : "");
    const folder = `${root}/${await $.session.id().catch(() => "session")}`;
    let file: string | undefined;
    if (root && p.body.length) {
      file = `${folder}/${new Date(await $.clock.now()).toISOString().replace(/[:.]/g, "-")}.md`;
      await $.fs.write(file, plain(p.body)).catch(() => (file = undefined));
    }
    // One line per fold: what started it, so a turn after a fold can be traced to its cause.
    if (root) {
      const log = `${folder}/folds.jsonl`;
      const had = await $.fs.read(log).catch(() => "");
      const line = JSON.stringify({
        at: new Date(await $.clock.now()).toISOString(),
        by: why.by,
        tokens: e.messages.reduce((n, m) => n + tokens(m), 0),
        file,
      });
      await $.fs.write(log, `${typeof had === "string" ? had : ""}${line}\n`).catch(() => {});
    }
    return keep(
      shape(
        e.messages,
        done.messages,
        root ? folder : undefined,
        file,
        BUDGET,
        true,
        prior,
        edit,
        why.words,
      ),
    );
  }).catch((_$, e, next) => next(e));
};
