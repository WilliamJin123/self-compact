// The recap of the last fold: sent as the last system prompt section, kept with the transcript.
export type Recap = string;

declare module "claude-code" {
  interface PluginState {
    compaction: { recap: Recap };
  }
}
