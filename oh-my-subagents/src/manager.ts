/**
 * SubagentManager — owns the registry of running/finished subagents.
 *
 * Each subagent is a scoped SubagentSession plus a pump fiber that folds
 * its normalized event stream into a mutable SubagentSnapshot.
 */

import { Context, Effect, Exit, Fiber, Layer, Scope, Stream } from "effect";
import type { SubagentBackend, SubagentSession } from "./backend.ts";
import { BackendRegistry } from "./backend.ts";
import type {
  BackendName,
  LiveToolState,
  RunOutcome,
  SpawnTask,
  SubagentEvent,
  SubagentMeta,
  SubagentSnapshot,
  SubagentStatus,
  TranscriptItem,
} from "./domain.ts";
import {
  BackendUnavailableError,
  ConcurrencyLimitError,
  SendError,
  SpawnError,
} from "./domain.ts";

export const MAX_RUNNING = 4;
export const MAX_TRACKED = 64;
const STOP_TIMEOUT_MS = 5_000;
const ERROR_MAX = 4_096;
const FINAL_TEXT_MAX = 1_024 * 1_024;
const MAX_TRANSCRIPT = 512;

// ── Internal mutable snapshot ──────────────────────────────────────────────

interface MutableSnapshot {
  id: string;
  origin: SpawnTask["origin"];
  backend: BackendName;
  title: string;
  prompt: string;
  cwd: string;
  status: SubagentStatus;
  createdAt: number;
  settledAt?: number;
  errorText?: string;
  meta: SubagentMeta;
  usage: { tokens?: number; contextWindow?: number };
  transcript: TranscriptItem[];
  liveAssistant?: { text: string; thinking: string };
  liveTools: LiveToolState[];
  queued: SubagentSnapshot["queued"];
  finalText: string;
  turns: number;
}

interface Entry {
  snapshot: MutableSnapshot;
  session: SubagentSession;
  scope: Scope.Closeable;
  pump?: Fiber.Fiber<void>;
  liveToolMap: Map<string, LiveToolState>;
  restarting?: boolean;
}

// ── Read model ─────────────────────────────────────────────────────────────

export interface SubagentReadModel {
  list(): ReadonlyArray<SubagentSnapshot>;
  get(id: string): SubagentSnapshot | undefined;
  size(): number;
  subscribe(listener: () => void): () => void;
  subscribeTo(id: string, listener: () => void): () => void;
  requestSend(id: string, text: string): void;
  requestAbort(id: string): void;
  setOnSettled(hook: ((snap: SubagentSnapshot, consumed: boolean) => void) | undefined): void;
}

export interface CancelResult {
  readonly id: string;
  readonly title: string;
  readonly status: SubagentStatus;
  readonly cancelled: boolean;
}

export interface SubagentManagerShape {
  spawn(backend: BackendName, task: SpawnTask): Effect.Effect<SubagentSnapshot, SpawnError | ConcurrencyLimitError | BackendUnavailableError>;
  waitFor(ids: ReadonlyArray<string>, onPending?: (pending: string[]) => void): Effect.Effect<void>;
  cancel(ids: ReadonlyArray<string>): Effect.Effect<ReadonlyArray<CancelResult>>;
  send(id: string, text: string): Effect.Effect<void, SendError>;
  get(id: string): Effect.Effect<SubagentSnapshot | undefined>;
  readonly list: Effect.Effect<ReadonlyArray<SubagentSnapshot>>;
  readonly disposeAll: Effect.Effect<void>;
  readonly view: SubagentReadModel;
}

export class SubagentManager extends Context.Service<SubagentManager, SubagentManagerShape>()("oh-my-subagents/SubagentManager") {}

// ── Implementation ─────────────────────────────────────────────────────────

const makeManager = Effect.gen(function* () {
  const registry = yield* BackendRegistry;
  const runDetached = Effect.runForkWith(yield* Effect.context());

  const entries = new Map<string, Entry>();
  const waitInterest = new Map<string, number>();
  const listeners = new Set<() => void>();
  const idListeners = new Map<string, Set<() => void>>();
  const cleanups = new Set<Fiber.Fiber<unknown>>();
  let changeWaiters: Array<() => void> = [];
  let modelCounter = 0;
  let btwCounter = 0;
  let reserved = 0;
  let disposed = false;
  let onSettled: ((snap: SubagentSnapshot, consumed: boolean) => void) | undefined;

  const notify = (id?: string) => {
    const waiters = changeWaiters;
    changeWaiters = [];
    for (const w of waiters) w();
    for (const l of [...listeners]) { try { l(); } catch { /* ignore */ } }
    if (id) for (const l of idListeners.get(id) ?? []) { try { l(); } catch { /* ignore */ } }
  };

  const nextChange = Effect.callback<void>((resume) => {
    const waiter = () => resume(Effect.void);
    changeWaiters.push(waiter);
    return Effect.sync(() => {
      const i = changeWaiters.indexOf(waiter);
      if (i >= 0) changeWaiters.splice(i, 1);
    });
  });

  const runningCount = () =>
    [...entries.values()].filter(e => e.snapshot.status === "running" || e.restarting).length;

  const addInterest = (ids: ReadonlyArray<string>) => {
    for (const id of ids) waitInterest.set(id, (waitInterest.get(id) ?? 0) + 1);
  };
  const releaseInterest = (ids: ReadonlyArray<string>) => {
    for (const id of ids) {
      const c = (waitInterest.get(id) ?? 1) - 1;
      if (c <= 0) waitInterest.delete(id); else waitInterest.set(id, c);
    }
  };

  const closeEntry = (entry: Entry) => Scope.close(entry.scope, Exit.void).pipe(Effect.ignore);

  const pruneSettled = () => {
    if (entries.size <= MAX_TRACKED) return;
    const candidates = [...entries.values()]
      .filter(e => e.snapshot.status !== "running" && !waitInterest.has(e.snapshot.id))
      .sort((a, b) => (a.snapshot.settledAt ?? a.snapshot.createdAt) - (b.snapshot.settledAt ?? b.snapshot.createdAt));
    for (const entry of candidates) {
      if (entries.size <= MAX_TRACKED) break;
      entries.delete(entry.snapshot.id);
      const fiber = runDetached(closeEntry(entry));
      cleanups.add(fiber);
      fiber.addObserver(() => cleanups.delete(fiber));
    }
  };

  const settle = (entry: Entry, outcome: RunOutcome) => {
    const s = entry.snapshot;
    entry.restarting = false;
    if (s.status !== "running") return;
    s.settledAt = Date.now();
    switch (outcome._tag) {
      case "Completed":
        s.status = "done";
        s.errorText = undefined;
        s.finalText = outcome.finalText.slice(0, FINAL_TEXT_MAX);
        break;
      case "Failed":
        s.status = "error";
        s.errorText = outcome.errorText.slice(0, ERROR_MAX);
        s.finalText = (outcome.partialText ?? "").slice(0, FINAL_TEXT_MAX);
        break;
      case "Interrupted":
        s.status = "error";
        s.errorText = "Run was aborted";
        s.finalText = (outcome.partialText ?? "").slice(0, FINAL_TEXT_MAX);
        break;
    }
    s.liveAssistant = undefined;
    entry.liveToolMap.clear();
    s.liveTools = [];
    s.queued = [];
    const consumed = (waitInterest.get(s.id) ?? 0) > 0;
    notify(s.id);
    if (!disposed) try { onSettled?.(s as SubagentSnapshot, consumed); } catch { /* ignore */ }
    pruneSettled();
  };

  const foldEvent = (entry: Entry, event: SubagentEvent) => {
    const s = entry.snapshot;
    switch (event._tag) {
      case "RunStarted":
        entry.restarting = false;
        s.status = "running";
        s.settledAt = undefined;
        s.errorText = undefined;
        break;
      case "RunSettled":
        settle(entry, event.outcome);
        return;
      case "UserMessage":
        s.transcript.push({ kind: "user", text: event.text.slice(0, ERROR_MAX) });
        if (s.transcript.length > MAX_TRANSCRIPT) s.transcript.splice(0, s.transcript.length - MAX_TRANSCRIPT);
        break;
      case "AssistantDelta": {
        const live = s.liveAssistant ?? { text: "", thinking: "" };
        s.liveAssistant = event.kind === "text"
          ? { ...live, text: (live.text + event.delta).slice(-128 * 1024) }
          : { ...live, thinking: (live.thinking + event.delta).slice(-128 * 1024) };
        break;
      }
      case "AssistantMessage":
        s.transcript.push({ kind: "assistant", parts: event.parts });
        if (s.transcript.length > MAX_TRANSCRIPT) s.transcript.splice(0, s.transcript.length - MAX_TRANSCRIPT);
        s.liveAssistant = undefined;
        s.turns++;
        break;
      case "ToolStart":
        entry.liveToolMap.set(event.toolId, { toolId: event.toolId, name: event.name, argsPreview: event.argsPreview?.slice(0, ERROR_MAX) });
        s.liveTools = [...entry.liveToolMap.values()];
        break;
      case "ToolUpdate": {
        const cur = entry.liveToolMap.get(event.toolId);
        if (cur) {
          entry.liveToolMap.set(event.toolId, { ...cur, outputPreview: event.outputPreview ?? cur.outputPreview });
          s.liveTools = [...entry.liveToolMap.values()];
        }
        break;
      }
      case "ToolEnd":
        entry.liveToolMap.delete(event.toolId);
        s.liveTools = [...entry.liveToolMap.values()];
        s.transcript.push({ kind: "toolResult", toolId: event.toolId, name: event.name, isError: event.isError, outputPreview: event.outputPreview?.slice(0, ERROR_MAX) });
        if (s.transcript.length > MAX_TRANSCRIPT) s.transcript.splice(0, s.transcript.length - MAX_TRANSCRIPT);
        break;
      case "QueueChanged":
        s.queued = event.queued;
        break;
      case "UsageChanged":
        s.usage = { tokens: event.tokens ?? s.usage.tokens, contextWindow: event.contextWindow ?? s.usage.contextWindow };
        break;
      case "MetaChanged":
        s.meta = { ...s.meta, ...event.meta };
        break;
      case "BackendError":
        s.errorText = event.message.slice(0, ERROR_MAX);
        break;
    }
    notify(s.id);
  };

  // ── Core operations ────────────────────────────────────────────────────

  const spawn = (backendName: BackendName, task: SpawnTask) =>
    Effect.gen(function* () {
      yield* Effect.suspend((): Effect.Effect<void, SpawnError | ConcurrencyLimitError> => {
        if (disposed) return new SpawnError({ message: "Subagent manager is shutting down." });
        if (runningCount() + reserved >= MAX_RUNNING) return new ConcurrencyLimitError({ message: `Max ${MAX_RUNNING} subagents can run concurrently.` });
        reserved++;
        return Effect.void;
      });

      return yield* Effect.gen(function* () {
        const backend = registry.get(backendName);
        if (!backend) return yield* new BackendUnavailableError({ message: `Unknown backend "${backendName}".` });
        const available = yield* backend.available;
        if (!available) return yield* new BackendUnavailableError({ message: `Backend "${backendName}" is not available.` });

        const scope = yield* Scope.make();
        const session = yield* Scope.provide(backend.spawn(task), scope).pipe(Effect.onError(() => Scope.close(scope, Exit.void)));
        if (disposed) { yield* Scope.close(scope, Exit.void); return yield* new SpawnError({ message: "Manager shut down while spawning." }); }

        const origin = task.origin ?? "model";
        const id = origin === "btw" ? `btw-${++btwCounter}` : `sa-${++modelCounter}`;
        const meta = yield* session.meta;
        const entry: Entry = {
          snapshot: { id, origin, backend: backendName, title: task.title, prompt: task.prompt, cwd: task.cwd, status: "running", createdAt: Date.now(), meta, usage: { contextWindow: meta.contextWindow }, transcript: [], liveTools: [], queued: [], finalText: "", turns: 0 },
          session, scope, liveToolMap: new Map(),
        };
        entries.set(id, entry);

        const pump = Stream.runForEach(session.events, (event) => Effect.sync(() => foldEvent(entry, event))).pipe(
          Effect.ensuring(Effect.sync(() => { if (entry.snapshot.status === "running") settle(entry, { _tag: "Failed", errorText: "Backend event stream ended unexpectedly" }); })),
        );
        entry.pump = yield* Scope.provide(Effect.forkScoped(pump), scope);
        notify(id);
        return entry.snapshot as SubagentSnapshot;
      }).pipe(Effect.ensuring(Effect.sync(() => { reserved--; notify(); })));
    });

  const waitFor = (ids: ReadonlyArray<string>, onPending?: (pending: string[]) => void) =>
    Effect.suspend(() => {
      const unique = [...new Set(ids)];
      addInterest(unique);
      return Effect.gen(function* () {
        while (true) {
          const pending = unique.filter(id => entries.get(id)?.snapshot.status === "running");
          if (pending.length === 0) return;
          onPending?.(pending);
          yield* nextChange;
        }
      }).pipe(Effect.ensuring(Effect.sync(() => { releaseInterest(unique); pruneSettled(); })));
    });

  const abortEntry = (entry: Entry) =>
    Effect.gen(function* () {
      if (entry.snapshot.status !== "running") return;
      const result = yield* entry.session.interrupt.pipe(Effect.timeout(STOP_TIMEOUT_MS), Effect.result);
      if (result._tag === "Failure") {
        settle(entry, { _tag: "Interrupted" });
        entry.snapshot.errorText = "Abort deadline exceeded; force-disposed";
        notify(entry.snapshot.id);
        yield* closeEntry(entry).pipe(Effect.timeout(STOP_TIMEOUT_MS), Effect.ignore);
      }
    });

  const cancel = (ids: ReadonlyArray<string>) =>
    Effect.suspend(() => {
      const unique = [...new Set(ids)];
      const running = unique.map(id => entries.get(id)).filter((e): e is Entry => e?.snapshot.status === "running");
      const runningIds = running.map(e => e.snapshot.id);
      addInterest(runningIds);
      return Effect.gen(function* () {
        yield* Effect.forEach(running, abortEntry, { concurrency: "unbounded" });
        while (running.some(e => e.snapshot.status === "running")) yield* nextChange;
      }).pipe(
        Effect.ensuring(Effect.sync(() => { releaseInterest(runningIds); pruneSettled(); })),
        Effect.map((): ReadonlyArray<CancelResult> => unique.map(id => {
          const s = entries.get(id)?.snapshot;
          return { id, title: s?.title ?? "?", status: s?.status ?? "error", cancelled: runningIds.includes(id) };
        })),
      );
    });

  const send = (id: string, text: string) =>
    Effect.suspend((): Effect.Effect<void, SendError> => {
      const entry = entries.get(id);
      if (!entry || disposed) return new SendError({ message: `Subagent "${id}" is no longer tracked.` });
      if (entry.snapshot.status !== "running") {
        if (runningCount() + reserved >= MAX_RUNNING) return new SendError({ message: `Max ${MAX_RUNNING} subagents can run concurrently.` });
        entry.restarting = true;
        return entry.session.send(text).pipe(Effect.onError(() => Effect.sync(() => { entry.restarting = false; })));
      }
      return entry.session.send(text);
    });

  const disposeAll = Effect.gen(function* () {
    disposed = true;
    const all = [...entries.values()];
    entries.clear();
    yield* Effect.forEach(all, e => closeEntry(e).pipe(Effect.timeout(STOP_TIMEOUT_MS), Effect.ignore), { concurrency: "unbounded" });
    yield* Effect.forEach([...cleanups], f => Fiber.await(f).pipe(Effect.timeout(STOP_TIMEOUT_MS), Effect.ignore), { concurrency: "unbounded" }).pipe(Effect.ignore);
    yield* Effect.sync(() => notify());
  });

  const view: SubagentReadModel = {
    list: () => [...entries.values()].map(e => e.snapshot as SubagentSnapshot),
    get: id => entries.get(id)?.snapshot as SubagentSnapshot | undefined,
    size: () => entries.size,
    subscribe: l => { listeners.add(l); return () => listeners.delete(l); },
    subscribeTo: (id, l) => {
      let set = idListeners.get(id);
      if (!set) { set = new Set(); idListeners.set(id, set); }
      set.add(l);
      return () => { set.delete(l); if (set.size === 0) idListeners.delete(id); };
    },
    requestSend: (id, text) => { runDetached(send(id, text).pipe(Effect.ignore)); },
    requestAbort: id => { const e = entries.get(id); if (e) runDetached(abortEntry(e).pipe(Effect.ignore)); },
    setOnSettled: hook => { onSettled = hook; },
  };

  yield* Effect.addFinalizer(() => disposeAll);

  return SubagentManager.of({
    spawn, waitFor, cancel, send,
    get: id => Effect.sync(() => entries.get(id)?.snapshot as SubagentSnapshot | undefined),
    list: Effect.sync(() => [...entries.values()].map(e => e.snapshot as SubagentSnapshot)),
    disposeAll, view,
  });
});

export const SubagentManagerLive: Layer.Layer<SubagentManager, never, BackendRegistry> = Layer.effect(SubagentManager, makeManager);