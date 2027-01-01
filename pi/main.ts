// self-compact for pi: the same folds as the Claude Code plugin (CompactWhenDone, the hard gate,
// the push reminder, the user ledger), on pi's own hooks. Settings: `selfCompact` in pi's settings.json.
import { appendFileSync, cpSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { convertToLlm, serializeConversation, SettingsManager } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { CONTINUE, DESCRIPTION, decide, instructionsFor, k, limits, REMIND, remindRule, stopped, TOOL } from "../hooks/when-done.ts";
import { FILL_MS, keepAnswers, RECALL, RECALL_DESCRIPTION, RECALL_INPUT, recallArgv, recallMs, SLOW } from "../hooks/recall-tool.ts";
import { causeOf, type FoldState, isState, MIDRUN, plain, promptFor, shapeFold } from "./fold.ts";

type Settings = {
	hardGateTokens?: number;
	floorTokens?: number;
	remindAfter?: string;
	// "provider/model" for the recap call; default: the session's model.
	summaryModel?: string;
	// false: no part files, no earlier folds in the recap.
	ladder?: boolean;
	partsDir?: string;
};
const SAID = "self-compact-said";
const STATUS = "self-compact";
// The recap call stops here, and pi's own summary runs. In use 95% end within 36 s.
const RECAP_MS = 5 * 60_000;

type Entry = { type: string; customType?: string; data?: unknown; details?: unknown; message?: { role?: string; stopReason?: string } };

// The newest fold of ours on this branch: its ledger and parts. A pi default fold in between is skipped.
const latest = (branch: readonly Entry[]): FoldState | undefined => {
	for (let i = branch.length - 1; i >= 0; i--) {
		const e = branch[i] as Entry;
		if (e.type === "compaction" && isState(e.details)) return e.details;
	}
	return undefined;
};
// What the user typed on this branch, raw (before /skill: expansion), from the input hook.
const typed = (branch: readonly Entry[]) =>
	branch
		.filter((e) => e.type === "custom" && e.customType === SAID)
		.map((e) => (e.data as { text?: string } | undefined)?.text ?? "")
		.filter(Boolean);

// A tintinweb subagent: a child session (parentSession) with no UI. A /fork in the TUI keeps its UI.
const isSub = (ctx: ExtensionContext) =>
	!ctx.hasUI && !!(ctx.sessionManager.getHeader() as { parentSession?: string } | undefined)?.parentSession;

const lastFailed = (ctx: ExtensionContext) => {
	const b = ctx.sessionManager.getBranch() as Entry[];
	for (let i = b.length - 1; i >= 0; i--) {
		const m = (b[i] as Entry).message;
		if (m?.role === "assistant") return m.stopReason === "error" || m.stopReason === "aborted";
	}
	return false;
};

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: undefined });

// The package's folder comes from index.ts. One from before 0.97 gives none, and deletes the temporary copy it loads
// this file from: the files of the search are then kept here. Drop this once no session runs that old.
const HERE = fileURLToPath(new URL("..", import.meta.url));
const KEPT = join(homedir(), ".local/share/self-compact/code");
if (HERE.startsWith(tmpdir())) cpSync(join(HERE, "hooks"), join(KEPT, "hooks"), { recursive: true });

export default function (pi: ExtensionAPI, root: string = HERE.startsWith(tmpdir()) ? KEPT : HERE) {
	// Read from disk at each use: pi.getSettings() is the copy from the last load. A file that does not parse keeps the last good values.
	let good: Settings | undefined;
	const cfg = (ctx: ExtensionContext): Settings => {
		try {
			const m = SettingsManager.create(ctx.cwd, undefined, { projectTrusted: ctx.isProjectTrusted() });
			if (!m.drainErrors().length) good = (m.getSettings() as { selfCompact?: Settings }).selfCompact ?? {};
		} catch {}
		const s = good ?? (pi.getSettings() as { selfCompact?: Settings }).selfCompact ?? {};
		// SELF_COMPACT_SETTINGS: a JSON object over the settings (pi/live.mjs sets small gates).
		try {
			return { ...s, ...JSON.parse(process.env.SELF_COMPACT_SETTINGS || "{}") };
		} catch {
			return s;
		}
	};
	const num = (v: unknown, d: number) => (typeof v === "number" && v >= 0 ? v : d);
	const knobs = (ctx: ExtensionContext) => {
		const c = cfg(ctx);
		return {
			hard: num(c.hardGateTokens, 215_000),
			floor: num(c.floorTokens, 75_000),
			remind: remindRule(c.remindAfter ?? "\\bgit\\s+(-C\\s+\\S+\\s+)?push\\b"),
			ladder: c.ladder !== false,
			root: (c.partsDir || process.env.COMPACT_PARTS_DIR || join(homedir(), ".pi/agent/compact-parts")).replace(/^~(?=\/)/, homedir()),
			summaryModel: c.summaryModel,
		};
	};

	// At rest the status shows the fold floor and hard gate, "⌊75k⌋ ⌈215k⌉" (the gate as the window clamps it).
	const idle = (ctx: ExtensionContext) => {
		if (!ctx.hasUI || isSub(ctx)) return;
		const { hard, floor } = knobs(ctx);
		const l = limits(hard, floor, ctx.getContextUsage()?.contextWindow ?? Number.POSITIVE_INFINITY);
		ctx.ui.setStatus(STATUS, Number.isFinite(l.gate) ? `⌊${k(l.floor)}⌋ ⌈${k(l.gate)}⌉` : `⌊${k(l.floor)}⌋`);
	};
	pi.on("session_start", async (_e, ctx) => idle(ctx));
	pi.on("model_select", async (_e, ctx) => idle(ctx));

	// One count per user prompt: the reminder fires once per prompt, as a Claude Code turn.
	let run = 0;
	let reminded = -1;
	let pending: { instructions: string; next?: string } | undefined;
	// Set just before our own ctx.compact; read once by session_before_compact.
	let own: { by: "done" | "done+next" | "gate"; why: string } | undefined;

	pi.on("input", async (e) => {
		if (e.source === "extension" || !e.text?.trim()) return;
		pi.appendEntry(SAID, { text: e.text });
	});
	// Each prompt as it reaches the model, one queued during the run too: work after the wish, so the wish is void.
	pi.on("message_start", async (e, ctx) => {
		if (e.message.role !== "user") return;
		run++;
		pending = undefined;
		idle(ctx);
	});

	pi.registerTool({
		name: TOOL,
		label: "Compact when done",
		description: DESCRIPTION,
		promptSnippet: "Compact the conversation once the work is closed",
		parameters: Type.Object({
			why: Type.String({ description: "What closed (task ids)." }),
			keep: Type.Optional(
				Type.String({ description: "What the recap must carry: the next task, an open question, a fact no file holds. Omit if none." }),
			),
			next: Type.Optional(
				Type.String({
					description:
						"Work the user asked for after the fold: the plugin starts one turn with it once the fold ends. Omit when nothing waits.",
				}),
			),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			if (isSub(ctx)) return text("Only the main conversation compacts. A subagent ends with its report.");
			const { hard, floor } = knobs(ctx);
			const after = params.next?.trim();
			const usage = ctx.getContextUsage();
			const l = limits(hard, floor, usage?.contextWindow ?? Number.POSITIVE_INFINITY);
			if (usage?.tokens == null || usage.tokens < l.floor)
				return text(
					`Not compacted: the context is ${k(usage?.tokens ?? 0)} tokens, under the ${k(l.floor)} floor. ${after ? `Go on now with: ${after}` : "End the turn as usual."}`,
				);
			pending = { instructions: instructionsFor(params.why ?? "", params.keep), next: after };
			ctx.ui.setStatus(STATUS, "compact pending");
			return { ...text("Compaction set: it runs as this turn ends."), terminate: true };
		},
	});

	// In a node process of its own: a slow pattern or a large chat cannot freeze the screen.
	const RECALL_JS = join(root, "hooks/recall.mjs");
	pi.registerTool({
		name: RECALL,
		label: "Recall",
		description: RECALL_DESCRIPTION,
		promptSnippet: "Search this chat's older text, folded parts included, or your other chats",
		parameters: Type.Object({
			words: Type.Optional(Type.String({ description: RECALL_INPUT.words })),
			chats: Type.Optional(StringEnum(["self", "others"] as const, { description: RECALL_INPUT.chats })),
			regex: Type.Optional(Type.Boolean({ description: RECALL_INPUT.regex })),
			around: Type.Optional(Type.String({ description: RECALL_INPUT.around })),
			source: Type.Optional(Type.String({ description: RECALL_INPUT.source })),
			limit: Type.Optional(Type.Number({ description: RECALL_INPUT.limit })),
		}),
		async execute(_id, params, signal, _onUpdate, ctx) {
			const file = ctx.sessionManager.getSessionFile();
			if (!file) throw new Error("This session is not saved to a file: nothing to search.");
			const argv = recallArgv(params, { session: ctx.sessionManager.getSessionId(), file });
			if (typeof argv === "string") throw new Error(argv);
			const r = await pi.exec(process.execPath, [RECALL_JS, ...argv], { signal, timeout: recallMs(params) });
			if (r.killed) throw new Error(signal?.aborted ? "Recall was stopped." : params.regex ? SLOW : "Recall did not end in time.");
			if (r.code !== 0) throw new Error(r.stdout || r.stderr || `recall exited ${r.code}`);
			return text(r.stdout);
		},
	});
	// What other chats said goes into the chat index after a run, in the background.
	let filled = 0;
	pi.on("agent_settled", async (_e, ctx) => {
		if (isSub(ctx) || Date.now() - filled < FILL_MS) return;
		filled = Date.now();
		void pi.exec(process.execPath, [RECALL_JS, "--fill-behind"]).catch(() => undefined);
	});

	pi.on("tool_result", async (e, ctx) => {
		const { remind, hard, floor } = knobs(ctx);
		if (!remind || e.toolName !== "bash" || e.isError || reminded === run || isSub(ctx)) return;
		if (!remind.test(String((e.input as { command?: unknown }).command ?? ""))) return;
		const usage = ctx.getContextUsage();
		const l = limits(hard, floor, usage?.contextWindow ?? Number.POSITIVE_INFINITY);
		if (usage?.tokens == null || usage.tokens < l.floor) return;
		reminded = run;
		return { content: [...e.content, { type: "text" as const, text: REMIND(usage.tokens) }] };
	});

	// The one place our folds start: pi is idle and will not go on by itself. A fold starts no run,
	// so it cannot start another; the gate reads null tokens until the next answer.
	pi.on("agent_settled", async (e, ctx) => {
		if (isSub(ctx)) return;
		const p = pending;
		pending = undefined;
		if (e.aborted || lastFailed(ctx)) return idle(ctx);
		const { hard, floor } = knobs(ctx);
		const usage = ctx.getContextUsage();
		const d = decide({
			pending: p && { turn: "now", ...p },
			turn: "now",
			reason: "answer",
			tokens: usage?.tokens ?? undefined,
			gate: limits(hard, floor, usage?.contextWindow ?? Number.POSITIVE_INFINITY).gate,
		});
		if (!d) return idle(ctx);
		own = { by: d.by === "gate" ? "gate" : d.next ? "done+next" : "done", why: d.instructions };
		const goOn = (failed: boolean) => {
			if (d.next)
				pi.sendMessage(
					{ customType: "self-compact-next", content: CONTINUE(d.next, failed), display: true },
					{ triggerTurn: true, deliverAs: "followUp" },
				);
		};
		ctx.ui.setStatus(STATUS, "compacting");
		ctx.compact({
			onComplete: () => {
				idle(ctx);
				goOn(false);
			},
			onError: (err) => {
				own = undefined;
				ctx.ui.setStatus(STATUS, `compact failed: ${String(err?.message ?? err).slice(0, 120)}`);
				if (!stopped(err)) goOn(true);
			},
		});
	});

	// Every fold of the main session, ours or pi's (/compact, threshold, overflow), gets the recap.
	pi.on("session_before_compact", async (e, ctx) => {
		if (isSub(ctx)) return; // a subagent's transcript holds no talk with the user: pi's default
		const mine = own;
		own = undefined;
		const by = causeOf(e.reason, mine?.by);
		const why = mine?.why ?? (e.reason === "manual" ? undefined : MIDRUN(e.reason));
		const { ladder, root, summaryModel } = knobs(ctx);
		const branch = e.branchEntries as unknown as Entry[];
		const prior = latest(branch);
		const prep = e.preparation;
		const folded = convertToLlm([...prep.messagesToSummarize, ...prep.turnPrefixMessages]);
		const [prov, ...rest] = (summaryModel ?? "").split("/");
		const model = (summaryModel && ctx.modelRegistry.find(prov as string, rest.join("/"))) || ctx.model;
		if (!model) return;
		const prompt = promptFor({
			conversation: serializeConversation(folded),
			ledger: prior?.ledger ?? { next: 1, entries: [] },
			parts: ladder ? (prior?.parts ?? []) : [],
			last: prep.previousSummary,
			why,
			asked: e.customInstructions,
			searches: keepAnswers(folded.flatMap((m) => (m.role === "assistant" ? m.content : [])).flatMap((c) => (c.type === "toolCall" && c.name === RECALL ? [c.arguments] : []))),
		});
		let output = "";
		let usage: unknown;
		try {
			const r = await ctx.modelRegistry.complete(
				model,
				{ messages: [{ role: "user", content: [{ type: "text", text: prompt }], timestamp: Date.now() }] },
				{ maxTokens: 8192, signal: AbortSignal.any([e.signal, AbortSignal.timeout(RECAP_MS)]), cacheRetention: "none", sessionId: ctx.sessionManager.getSessionId() },
			);
			usage = r.usage;
			if (r.stopReason === "error" || r.stopReason === "aborted") throw new Error(r.errorMessage ?? r.stopReason);
			output = r.content
				.filter((c): c is { type: "text"; text: string } => c.type === "text")
				.map((c) => c.text)
				.join("\n");
		} catch (err) {
			if (!e.signal.aborted) ctx.ui.notify(`self-compact: recap failed, pi's default summary runs (${String(err).slice(0, 120)})`, "warning");
			return;
		}
		if (!output.trim()) return;
		// The full text of what this fold drops. A failed write never stops the fold: the recap then names no file.
		const folder = join(root, ctx.sessionManager.getSessionId());
		let file: string | undefined;
		if (ladder && folded.length) {
			try {
				mkdirSync(folder, { recursive: true });
				file = join(folder, `${new Date().toISOString().replace(/[:.]/g, "-")}.md`);
				writeFileSync(file, plain(folded as never));
			} catch {
				file = undefined;
			}
		}
		const s = shapeFold({
			output,
			prior: ladder ? prior : prior && { ...prior, parts: [] },
			said: typed(branch),
			file,
			folder: ladder ? folder : undefined,
			by,
		});
		try {
			mkdirSync(folder, { recursive: true });
			const line = { at: new Date().toISOString(), by, tokens: prep.tokensBefore, file, model: `${model.provider}/${model.id}` };
			appendFileSync(join(folder, "folds.jsonl"), `${JSON.stringify(line)}\n`);
		} catch {}
		return {
			compaction: {
				summary: s.text,
				firstKeptEntryId: prep.firstKeptEntryId,
				tokensBefore: prep.tokensBefore,
				usage: usage as never,
				details: s.state,
			},
		};
	});
}
