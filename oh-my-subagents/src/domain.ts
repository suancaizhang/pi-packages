/**
 * Domain model for oh-my-subagents.
 *
 * Normalized types shared across all backends (pi, Claude Code, kiro-cli).
 * Nothing downstream knows which backend produced an event.
 */

import { Data } from "effect";

// ── Backend name ───────────────────────────────────────────────────────────

export const BACKEND_NAMES = ["pi", "claude", "kiro"] as const;
export type BackendName = (typeof BACKEND_NAMES)[number];

// ── Origin ─────────────────────────────────────────────────────────────────

export type SubagentOrigin = "model" | "btw";

// ── Reasoning effort ───────────────────────────────────────────────────────

export const REASONING_EFFORTS = [
  "off", "minimal", "low", "medium", "high", "xhigh", "max",
] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

// ── Status ─────────────────────────────────────────────────────────────────

export type SubagentStatus = "running" | "done" | "error";

// ── Parent context ─────────────────────────────────────────────────────────

export interface ParentContext {
  readonly parentCwd: string;
  readonly projectTrusted: boolean;
  readonly inheritedModel?: { readonly provider: string; readonly id: string };
  readonly inheritedThinkingLevel?: string;
  readonly modelRegistry?: import("@earendil-works/pi-coding-agent").ModelRegistry;
}

// ── Spawn task ─────────────────────────────────────────────────────────────

export interface SpawnTask {
  readonly origin?: SubagentOrigin;
  readonly prompt: string;
  readonly title: string;
  readonly cwd: string;
  readonly model?: string;
  readonly reasoningEffort?: ReasoningEffort;
  readonly parent: ParentContext;
}

// ── Metadata ───────────────────────────────────────────────────────────────

export interface SubagentMeta {
  readonly backend: BackendName;
  readonly modelLabel?: string;
  readonly contextWindow?: number;
  readonly sessionFilePath?: string;
  readonly nativeSessionId?: string;
}

// ── Transcript types ───────────────────────────────────────────────────────

export type TranscriptPart =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "thinking"; readonly text: string; readonly redacted?: boolean }
  | { readonly type: "toolCall"; readonly toolId: string; readonly name: string; readonly argsPreview?: string };

export type TranscriptItem =
  | { readonly kind: "user"; readonly text: string }
  | { readonly kind: "assistant"; readonly parts: ReadonlyArray<TranscriptPart> }
  | { readonly kind: "toolResult"; readonly toolId: string; readonly name: string; readonly isError: boolean; readonly outputPreview?: string };

export interface LiveToolState {
  readonly toolId: string;
  readonly name: string;
  readonly argsPreview?: string;
  readonly outputPreview?: string;
  readonly done?: boolean;
  readonly isError?: boolean;
}

export interface QueuedMessage {
  readonly text: string;
  readonly kind: "steer" | "follow-up";
}

// ── Run outcome ────────────────────────────────────────────────────────────

export type RunOutcome =
  | { readonly _tag: "Completed"; readonly finalText: string }
  | { readonly _tag: "Failed"; readonly errorText: string; readonly partialText?: string }
  | { readonly _tag: "Interrupted"; readonly partialText?: string };

// ── Events ─────────────────────────────────────────────────────────────────

export type SubagentEvent =
  // lifecycle
  | { readonly _tag: "RunStarted" }
  | { readonly _tag: "RunSettled"; readonly outcome: RunOutcome }
  // transcript
  | { readonly _tag: "UserMessage"; readonly text: string }
  | { readonly _tag: "AssistantDelta"; readonly kind: "text" | "thinking"; readonly delta: string }
  | { readonly _tag: "AssistantMessage"; readonly parts: ReadonlyArray<TranscriptPart> }
  | { readonly _tag: "ToolStart"; readonly toolId: string; readonly name: string; readonly argsPreview?: string }
  | { readonly _tag: "ToolUpdate"; readonly toolId: string; readonly outputPreview?: string }
  | { readonly _tag: "ToolEnd"; readonly toolId: string; readonly name: string; readonly isError: boolean; readonly outputPreview?: string }
  // bookkeeping
  | { readonly _tag: "QueueChanged"; readonly queued: ReadonlyArray<QueuedMessage> }
  | { readonly _tag: "UsageChanged"; readonly tokens?: number; readonly contextWindow?: number }
  | { readonly _tag: "MetaChanged"; readonly meta: Partial<SubagentMeta> }
  | { readonly _tag: "BackendError"; readonly message: string };

// ── Snapshot ───────────────────────────────────────────────────────────────

export interface SubagentSnapshot {
  readonly id: string;
  readonly origin: SubagentOrigin;
  readonly backend: BackendName;
  readonly title: string;
  readonly prompt: string;
  readonly cwd: string;
  readonly status: SubagentStatus;
  readonly createdAt: number;
  readonly settledAt?: number;
  readonly errorText?: string;
  readonly meta: SubagentMeta;
  readonly usage: { readonly tokens?: number; readonly contextWindow?: number };
  readonly transcript: ReadonlyArray<TranscriptItem>;
  readonly liveAssistant?: { readonly text: string; readonly thinking: string };
  readonly liveTools: ReadonlyArray<LiveToolState>;
  readonly queued: ReadonlyArray<QueuedMessage>;
  readonly finalText: string;
  readonly turns: number;
}

export function latestText(snap: SubagentSnapshot): string {
  const live = snap.liveAssistant?.text.trim();
  return live || snap.finalText;
}

export function formatElapsed(snap: { createdAt: number; settledAt?: number }): string {
  const end = snap.settledAt ?? Date.now();
  const total = Math.max(0, Math.round((end - snap.createdAt) / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m > 0 ? `${m}m${s.toString().padStart(2, "0")}s` : `${s}s`;
}

// ── Errors ─────────────────────────────────────────────────────────────────

export class SpawnError extends Data.TaggedError("SpawnError")<{ readonly message: string }> {}
export class BackendUnavailableError extends Data.TaggedError("BackendUnavailableError")<{ readonly message: string }> {}
export class ConcurrencyLimitError extends Data.TaggedError("ConcurrencyLimitError")<{ readonly message: string }> {}
export class SendError extends Data.TaggedError("SendError")<{ readonly message: string }> {}