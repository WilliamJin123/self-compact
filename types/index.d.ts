// The recap of the last fold: sent as the last system prompt section, kept with the transcript.
export type Recap = string;
// The user ledger: the user's own words that still matter, carried by code from fold to fold.
export type Kind = "ask" | "rule" | "decision";
export type Entry = { id: string; kind: Kind; quote: string };
export type Ledger = { next: number; entries: Entry[] };

declare module "claude-code" {
  interface PluginState {
    "self-compact": { recap: Recap; ledger: Ledger };
  }
}
