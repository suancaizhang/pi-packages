/**
 * kiro-cli backend — real implementation over ACP (Agent Client Protocol).
 *
 * A shared kiro-cli acp process hosts multiple sessions (one per subagent).
 * The process manager (AcpProcessManager) is a singleton; spawn() creates a
 * logical session on the shared connection.
 *
 * ACP flow per session:
 *   initialize → session/new → session/setModel? → session/setConfigOption?
 *   → session/prompt → stream events via session/update → stopReason on prompt response
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Duration, Effect, Queue, Stream, type Cause, type Scope } from "effect";
import type { SubagentBackend, SubagentSession } from "../backend.ts";
import type {
  ReasoningEffort, RunOutcome, SpawnTask, SubagentEvent, SubagentMeta, TranscriptPart,
} from "../domain.ts";
import { SendError, SpawnError } from "../domain.ts";

// ── Constants ──────────────────────────────────────────────────────────────

const REQUEST_TIMEOUT_MS = 30_000;
const INTERRUPT_FALLBACK_MS = 2_000;
const FORCE_KILL_AFTER_MS = 3_000;
const PREVIEW_MAX = 1_024;
const ACP_DEFAULT_CONTEXT_WINDOW = 200_000;

// ── Effort mapping ─────────────────────────────────────────────────────────

const EFFORT_MAP: Record<ReasoningEffort, string | undefined> = {
  off: undefined,
  minimal: "low",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
};

// ── Binary resolution ──────────────────────────────────────────────────────

let cachedBinary: string | null | undefined;

function resolveBinary(): string | undefined {
  if (cachedBinary !== undefined) return cachedBinary ?? undefined;
  const names = process.platform === "win32" ? ["kiro-cli.exe", "kiro-cli.cmd"] : ["kiro-cli"];
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      try { fs.accessSync(candidate, fs.constants.X_OK); cachedBinary = candidate; return candidate; } catch { /* next */ }
    }
  }
  cachedBinary = null;
  return undefined;
}

// ── Helpers ────────────────────────────────────────────────────────────────

function boundedError(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).slice(0, 4096);
}

function firstLine(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const line = v.split("\n").find(l => l.trim());
  return line?.trim().slice(0, PREVIEW_MAX);
}

function safeJson(v: unknown): string | undefined {
  try { const t = JSON.stringify(v); return t && t !== "{}" ? t.slice(0, PREVIEW_MAX) : undefined; } catch { return undefined; }
}

function waitBounded(p: Promise<unknown>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p.then(() => {}, () => {}), new Promise<void>(r => { timer = setTimeout(r, ms); })]).finally(() => { if (timer) clearTimeout(timer); });
}

// ── JSON-RPC types ─────────────────────────────────────────────────────────

interface JsonRpcRequest { jsonrpc: "2.0"; id?: number | string; method: string; params?: Record<string, unknown> }
interface JsonRpcNotification { jsonrpc: "2.0"; method: string; params?: Record<string, unknown> }
interface JsonRpcResponse { jsonrpc: "2.0"; id: number | string; result?: unknown; error?: { code: number; message: string } }

// ── AcpProcessManager ──────────────────────────────────────────────────────

interface PendingRequest { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }

class AcpProcessManager {
  private child: ChildProcessWithoutNullStreams | null = null;
  private refCount = 0;
  private requestId = 0;
  private pending = new Map<number | string, PendingRequest>();
  private sessionHandlers = new Map<string, (event: Record<string, unknown>) => void>();
  private buffer = "";
  private _dead = false;
  private onExit: (() => void) | null = null;

  get dead() { return this._dead; }
  set onProcessExit(h: (() => void) | null) { this.onExit = h; }

  acquire(): Effect.Effect<AcpProcessManager, SpawnError, Scope.Scope> {
    const self = this;
    return Effect.gen(function* () {
      if (self._dead) return yield* new SpawnError({ message: "kiro-cli ACP process is dead." });
      if (!self.child) {
        const binary = resolveBinary();
        if (!binary) return yield* new SpawnError({ message: "kiro-cli not found on PATH." });
        self.child = spawn(binary, ["acp", "--trust-all-tools"], {
          stdio: ["pipe", "pipe", "pipe"],
          env: process.env,
          windowsHide: true,
          detached: process.platform !== "win32",
        });
        self.buffer = "";
        self.setupIO();
        yield* Effect.tryPromise({ try: () => self.initialize(), catch: e => new SpawnError({ message: boundedError(e) }) });
      }
      self.refCount++;
      yield* Effect.addFinalizer(() => Effect.sync(() => { self.release(); }));
      return self;
    });
  }

  private release() {
    this.refCount--;
    if (this.refCount <= 0 && this.child) this.shutdown();
  }

  private shutdown() {
    const child = this.child;
    if (!child) return;
    this.child = null;
    this._dead = true;
    for (const [id, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error("ACP process shutting down.")); }
    this.pending.clear();
    this.sessionHandlers.clear();
    void terminateChild(child, () => child.exitCode !== null);
  }

  // ── IO ──────────────────────────────────────────────────────────────────

  private setupIO() {
    const child = this.child!;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      this.buffer += chunk;
      while (true) {
        const nl = this.buffer.indexOf("\n");
        if (nl < 0) break;
        this.handleLine(this.buffer.slice(0, nl).replace(/\r$/, ""));
        this.buffer = this.buffer.slice(nl + 1);
      }
    });
    child.stderr.setEncoding("utf8");
    child.once("exit", () => {
      this._dead = true;
      this.onExit?.();
      for (const [id, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error("ACP process exited.")); }
      this.pending.clear();
      this.sessionHandlers.clear();
      this.child = null;
    });
  }

  private handleLine(line: string) {
    if (!line.trim()) return;
    let parsed: unknown;
    try { parsed = JSON.parse(line); } catch { return; }
    const msg = parsed as Record<string, unknown>;
    const msgId = msg.id;
    if ((typeof msgId === "number" || typeof msgId === "string") && this.pending.has(msgId)) {
      const p = this.pending.get(msgId)!;
      this.pending.delete(msgId);
      clearTimeout(p.timer);
      const err = (msg as { error?: { message?: string } }).error;
      if (err) p.reject(new Error(err.message ?? "ACP request failed"));
      else p.resolve(msg.result);
      return;
    }
    // Notification
    const method = msg.method as string | undefined;
    if (method === "session/update") {
      const params = msg.params as Record<string, unknown> | undefined;
      const sid = params?.sessionId as string | undefined;
      if (sid) {
        const handler = this.sessionHandlers.get(sid);
        if (handler) handler(params?.update as Record<string, unknown> ?? {});
      }
    } else if (method === "session/request_permission") {
      // Auto-allow all permission requests for subagents
      if (typeof msg.id === "number" || typeof msg.id === "string") {
        this.sendResponse(msg.id, { decision: "allow" });
      }
    } else if (method && method.startsWith("_kiro.dev/")) {
      const params = msg.params as Record<string, unknown> | undefined;
      const sid = params?.sessionId as string | undefined;
      if (sid && method === "_kiro.dev/metadata") {
        const handler = this.sessionHandlers.get(sid);
        if (handler) handler({ sessionUpdate: "_kiro.dev/metadata", contextUsagePercentage: params?.contextUsagePercentage });
      }
    }
  }

  // ── RPC ─────────────────────────────────────────────────────────────────

  request(method: string, params: Record<string, unknown>, timeoutMs = REQUEST_TIMEOUT_MS): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (this._dead || !this.child) { reject(new Error("ACP process is dead.")); return; }
      const id = ++this.requestId;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`ACP request ${method} timed out.`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: Record<string, unknown>) {
    if (!this._dead && this.child) this.write({ jsonrpc: "2.0", method, params });
  }

  private sendResponse(id: number | string, result: Record<string, unknown>) {
    if (!this._dead && this.child) this.write({ jsonrpc: "2.0", id, result });
  }

  private write(msg: JsonRpcRequest | JsonRpcNotification | { jsonrpc: "2.0"; id: number | string; result: Record<string, unknown> }) {
    try { this.child?.stdin.write(`${JSON.stringify(msg)}\n`); } catch { /* ignore */ }
  }

  // ── Initialize handshake ────────────────────────────────────────────────

  private async initialize() {
    await this.request("initialize", {
      protocolVersion: 1,
      clientInfo: { name: "oh-my-subagents", version: "0.1.0" },
      clientCapabilities: {
        fs: { readTextFile: true, writeTextFile: true },
        terminal: true,
        permissions: { autoApprove: true },
      },
    });
    this.write({ jsonrpc: "2.0", method: "initialized" });
  }

  // ── Session management ──────────────────────────────────────────────────

  subscribeSession(sid: string, handler: (event: Record<string, unknown>) => void) {
    this.sessionHandlers.set(sid, handler);
  }

  unsubscribeSession(sid: string) {
    this.sessionHandlers.delete(sid);
  }
}

function terminateChild(child: ChildProcessWithoutNullStreams, exited: () => boolean): Promise<void> {
  if (exited()) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let done = false;
    let ft: ReturnType<typeof setTimeout> | undefined;
    const finish = () => { if (done) return; done = true; if (ft) clearTimeout(ft); resolve(); };
    child.once("exit", finish);
    if (process.platform === "win32") {
      try { child.kill(); } catch { /* ignore */ }
    } else {
      try { process.kill(-child.pid!, "SIGTERM"); } catch { try { child.kill("SIGTERM"); } catch { /* ignore */ } }
    }
    ft = setTimeout(() => { if (!exited()) { try { if (process.platform !== "win32") process.kill(-child.pid!, "SIGKILL"); else child.kill("SIGKILL"); } catch { /* ignore */ } } }, FORCE_KILL_AFTER_MS);
    setTimeout(finish, FORCE_KILL_AFTER_MS + 500);
  });
}

// ── Session factory ────────────────────────────────────────────────────────

const processManager = new AcpProcessManager();

const makeKiroSession = (task: SpawnTask): Effect.Effect<SubagentSession, SpawnError, Scope.Scope> =>
  Effect.gen(function* () {
    const pm = yield* processManager.acquire();
    const events = yield* Queue.make<SubagentEvent, Cause.Done>();
    const emit = (e: SubagentEvent) => { Queue.offerUnsafe(events, e); };

    const state = {
      sid: "" as string,
      closed: false,
      activeRun: false,
      runVersion: 0,
      settledVersion: 0,
      currentText: "",
      finalText: "",
      meta: { backend: "kiro", contextWindow: ACP_DEFAULT_CONTEXT_WINDOW } satisfies SubagentMeta as SubagentMeta,
      interruptRequested: false,
      pendingPrompt: false,
      promptResolve: null as ((r: RunOutcome) => void) | null,
      settleWaiters: new Set<() => void>(),
    };

    const notifySettled = () => { for (const w of state.settleWaiters) w(); state.settleWaiters.clear(); };

    const settle = (outcome: RunOutcome) => {
      if (!state.activeRun) return;
      state.activeRun = false;
      state.settledVersion = state.runVersion;
      state.interruptRequested = false;
      state.pendingPrompt = false;
      emit({ _tag: "RunSettled", outcome });
      notifySettled();
    };

    const handleUpdate = (update: Record<string, unknown>) => {
      if (state.closed) return;
      const su = update.sessionUpdate as string | undefined;
      if (!su) return;

      if (state.activeRun && !state.pendingPrompt) {
        // A late update after settle; ignore
        return;
      }

      switch (su) {
        case "agent_message_chunk": {
          const content = update.content as Record<string, unknown> | undefined;
          const text = content?.text as string | undefined;
          if (text) {
            state.currentText += text;
            emit({ _tag: "AssistantDelta", kind: "text", delta: text });
          }
          break;
        }
        case "agent_thought_chunk": {
          const content = update.content as Record<string, unknown> | undefined;
          const text = content?.text as string | undefined;
          if (text) emit({ _tag: "AssistantDelta", kind: "thinking", delta: text });
          break;
        }
        case "tool_call": {
          const id = update.toolCallId as string | undefined;
          const title = update.title as string | undefined;
          const status = update.status as string | undefined;
          if (id && title) {
            emit({ _tag: "ToolStart", toolId: id, name: title, argsPreview: safeJson(update.rawInput) });
            if (status === "completed") {
              emit({ _tag: "ToolEnd", toolId: id, name: title, isError: false, outputPreview: firstLine(update.rawOutput) });
            }
          }
          break;
        }
        case "tool_call_update": {
          const id = update.toolCallId as string | undefined;
          const status = update.status as string | undefined;
          if (id && status === "completed") {
            const title = update.title as string ?? "tool";
            emit({ _tag: "ToolEnd", toolId: id, name: title, isError: false, outputPreview: firstLine(update.rawOutput) });
          }
          break;
        }
        case "plan": {
          const steps = update.steps as Array<Record<string, unknown>> | undefined;
          if (steps) {
            const text = steps.map((s: Record<string, unknown>) => `[plan] ${s.description ?? ""} — ${s.status ?? "pending"}`).join("\n");
            emit({ _tag: "AssistantMessage", parts: [{ type: "text", text }] });
          }
          break;
        }
        case "user_message_chunk": {
          const content = update.content as Record<string, unknown> | undefined;
          const text = content?.text as string | undefined;
          if (text) emit({ _tag: "UserMessage", text });
          break;
        }
        case "_kiro.dev/metadata": {
          const pct = update.contextUsagePercentage as number | undefined;
          if (pct !== undefined && state.meta.contextWindow) {
            const tokens = Math.round((pct / 100) * state.meta.contextWindow);
            emit({ _tag: "UsageChanged", tokens, contextWindow: state.meta.contextWindow });
          }
          break;
        }
      }
    };

    // Create session
    const sessionResult = yield* Effect.tryPromise({
      try: () => pm.request("session/new", { cwd: task.cwd, mcpServers: [] }) as Promise<Record<string, unknown>>,
      catch: e => new SpawnError({ message: boundedError(e) }),
    });
    state.sid = sessionResult.sessionId as string;
    if (!state.sid) return yield* new SpawnError({ message: "session/new returned no sessionId." });

    // Available models
    const models = (sessionResult.models ?? []) as Array<Record<string, unknown>>;
    state.meta = { ...state.meta, modelLabel: task.model ?? (models[0]?.id as string) ?? "auto" };

    // Set model if specified
    if (task.model) {
      const match = models.find((m: Record<string, unknown>) => m.id === task.model || m.name === task.model);
      if (match) {
        yield* Effect.tryPromise({
          try: () => pm.request("session/setModel", { sessionId: state.sid, modelId: match.id as string }),
          catch: e => new SpawnError({ message: boundedError(e) }),
        });
      }
    }

    // Set reasoning effort if specified
    if (task.reasoningEffort) {
      const effort = EFFORT_MAP[task.reasoningEffort];
      if (effort) {
        yield* Effect.tryPromise({
          try: () => pm.request("session/setConfigOption", { sessionId: state.sid, configId: "effort", value: effort }),
          catch: e => new SpawnError({ message: boundedError(e) }),
        }).pipe(Effect.ignore);
      }
    }

    pm.subscribeSession(state.sid, handleUpdate);

    // ── Prompt execution ─────────────────────────────────────────────────

    const startRun = (text: string) => {
      if (state.closed) return;
      state.activeRun = true;
      state.runVersion++;
      state.currentText = "";
      state.interruptRequested = false;
      state.pendingPrompt = true;
      emit({ _tag: "UserMessage", text });
      emit({ _tag: "RunStarted" });

      void pm.request("session/prompt", {
        sessionId: state.sid,
        prompt: [{ type: "text", text }],
      }).then((result: unknown) => {
        const r = result as Record<string, unknown> | undefined;
        const stopReason = r?.stopReason as string | undefined;
        if (state.closed) return;
        state.pendingPrompt = false;
        if (state.interruptRequested || stopReason === "cancelled") {
          settle({ _tag: "Interrupted", partialText: state.currentText || undefined });
        } else if (stopReason === "refusal") {
          settle({ _tag: "Failed", errorText: "Agent refused the request.", partialText: state.currentText || undefined });
        } else {
          state.finalText = state.currentText;
          settle({ _tag: "Completed", finalText: state.finalText });
        }
      }).catch((error: Error) => {
        if (state.closed) return;
        state.pendingPrompt = false;
        settle({ _tag: "Failed", errorText: boundedError(error), partialText: state.currentText || undefined });
      });
    };

    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => {
        state.closed = true;
        if (state.activeRun) {
          settle({ _tag: "Interrupted", partialText: state.currentText || undefined });
        }
        pm.notify("session/cancel", { sessionId: state.sid });
        pm.unsubscribeSession(state.sid);
        Queue.endUnsafe(events);
      }),
    );

    emit({ _tag: "MetaChanged", meta: state.meta });
    startRun(task.prompt);

    return {
      meta: Effect.sync(() => state.meta),
      events: Stream.fromQueue(events),
      send: (text) =>
        Effect.suspend((): Effect.Effect<void, SendError> => {
          if (state.closed) return new SendError({ message: "Subagent session is closed." });
          if (state.activeRun) {
            // kiro-cli ACP doesn't support steering mid-run; queue for next
            return new SendError({ message: "kiro-cli does not support steering while a run is active. Wait for it to finish." });
          }
          return Effect.sync(() => startRun(text));
        }),
      interrupt: Effect.promise(async () => {
        if (state.closed || !state.activeRun) return;
        state.interruptRequested = true;
        pm.notify("session/cancel", { sessionId: state.sid });
        // Wait for the prompt response to come back with stopReason=cancelled
        await waitBounded(new Promise<void>((resolve) => {
          const check = () => { if (!state.activeRun || state.closed) { resolve(); return; } state.settleWaiters.add(check); };
          state.settleWaiters.add(check);
        }), INTERRUPT_FALLBACK_MS);
        if (state.activeRun) {
          settle({ _tag: "Interrupted", partialText: state.currentText || undefined });
          state.closed = true;
          pm.unsubscribeSession(state.sid);
          Queue.endUnsafe(events);
        }
      }),
    } satisfies SubagentSession;
  });

// ── Backend export ─────────────────────────────────────────────────────────

export const kiroBackend: SubagentBackend = {
  name: "kiro",
  capabilities: { steering: false, modelSelection: true, reasoningEffort: true },
  available: Effect.sync(() => resolveBinary() !== undefined),
  spawn: makeKiroSession,
};