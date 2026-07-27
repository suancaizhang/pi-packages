/**
 * Layer composition and the async entry-point boundary.
 */

import { Cause, Exit, Layer, ManagedRuntime, type Effect } from "effect";
import { BackendRegistry, type SubagentBackend } from "./backend.ts";
import type { BackendName } from "./domain.ts";
import { SubagentManagerLive } from "./manager.ts";

export function createRuntime(backends: SubagentBackend[]) {
  const BackendRegistryLive = Layer.sync(BackendRegistry, () =>
    new Map<BackendName, SubagentBackend>(backends.map(b => [b.name, b])),
  );
  const AppLayer = SubagentManagerLive.pipe(Layer.provide(BackendRegistryLive));
  return ManagedRuntime.make(AppLayer);
}

export type SubagentRuntime = ReturnType<typeof createRuntime>;

export async function runTool<A, E>(
  runtime: SubagentRuntime,
  effect: Effect.Effect<A, E>,
  options: { signal?: AbortSignal; interruptMessage?: string } = {},
): Promise<A> {
  const exit = await runtime.runPromiseExit(effect, options.signal ? { signal: options.signal } : undefined);
  if (Exit.isSuccess(exit)) return exit.value;
  if (Cause.hasInterruptsOnly(exit.cause)) throw new Error(options.interruptMessage ?? "Operation was aborted.");
  const [first] = Cause.prettyErrors(exit.cause);
  throw new Error(first?.message ?? Cause.pretty(exit.cause));
}