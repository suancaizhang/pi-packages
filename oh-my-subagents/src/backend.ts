/**
 * Unified backend interface: one SubagentBackend per agent runtime,
 * all producing the same SubagentSession shape.
 */

import type { Effect, Scope, Stream } from "effect";
import { Context } from "effect";
import type {
  BackendName,
  SendError,
  SpawnError,
  SpawnTask,
  SubagentEvent,
  SubagentMeta,
} from "./domain.ts";

export interface BackendCapabilities {
  readonly steering: boolean;
  readonly modelSelection: boolean;
  readonly reasoningEffort: boolean;
}

export interface SubagentSession {
  readonly meta: Effect.Effect<SubagentMeta>;
  readonly events: Stream.Stream<SubagentEvent>;
  send(text: string): Effect.Effect<void, SendError>;
  readonly interrupt: Effect.Effect<void>;
}

export interface SubagentBackend {
  readonly name: BackendName;
  readonly capabilities: BackendCapabilities;
  readonly available: Effect.Effect<boolean>;
  spawn(task: SpawnTask): Effect.Effect<SubagentSession, SpawnError, Scope.Scope>;
}

export class BackendRegistry extends Context.Service<
  BackendRegistry,
  ReadonlyMap<BackendName, SubagentBackend>
>()("oh-my-subagents/BackendRegistry") {}