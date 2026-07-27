/**
 * pi backend — in-process AgentSession via pi SDK.
 *
 * Each subagent is a real pi AgentSession with its own session file,
 * tool denylist, and model registry resolution.
 */

import type { AgentSession, AgentSessionEvent, ModelRegistry } from "@earendil-works/pi-coding-agent";
import { createAgentSession, DefaultResourceLoader, getAgentDir, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import type { Cause, Scope } from "effect";
import { Effect, Queue, Stream } from "effect";
import type { SubagentBackend, SubagentSession } from "../backend.ts";
import type { SpawnTask, SubagentEvent, SubagentMeta, TranscriptPart } from "../domain.ts";
import { SendError, SpawnError } from "../domain.ts";

const CHILD_SHUTDOWN_TIMEOUT_MS = 5_000;
const CHILD_EXCLUDED_TOOL_NAMES = [
  "subagent_spawn", "subagent_wait", "subagent_cancel", "subagent_check", "subagent_list",
  "workflow", "ask_user",
] as const;

type ThinkingLevel = NonNullable<NonNullable<Parameters<typeof createAgentSession>[0]>["thinkingLevel"]>;

interface PiModel { readonly provider: string; readonly id: string; readonly contextWindow?: number }

function resolvePiModel(registry: ModelRegistry, hint: string | undefined, inherited: { provider: string; id: string } | undefined): PiModel | undefined {
  if (!hint) return inherited ? registry.find(inherited.provider, inherited.id) ?? undefined : undefined;
  const slash = hint.indexOf("/");
  if (slash > 0) {
    const p = hint.slice(0, slash), id = hint.slice(slash + 1);
    const found = registry.find(p, id);
    if (found) return found;
    throw new Error(`Unknown model "${hint}".`);
  }
  if (inherited) { const found = registry.find(inherited.provider, hint); if (found) return found; }
  const matches = registry.getAll().filter(m => m.id === hint);
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) throw new Error(`Model "${hint}" exists in multiple providers. Use "provider/${hint}".`);
  throw new Error(`Unknown model "${hint}".`);
}

async function createChildResources(cwd: string, projectTrusted: boolean) {
  const agentDir = getAgentDir();
  const sm = SettingsManager.create(cwd, agentDir, { projectTrusted });
  const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager: sm });
  await loader.reload();
  return { loader, settingsManager: sm };
}

function boundedError(e: unknown) { return (e instanceof Error ? e.message : String(e)).slice(0, 4096); }

function safeJson(v: unknown): string | undefined {
  try { const t = JSON.stringify(v); return t === "{}" ? undefined : t?.slice(0, 4096); } catch { return undefined; }
}

function toolPreview(v: unknown): string | undefined {
  if (typeof v === "string") return v.split("\n").find(l => l.trim())?.trim();
  if (!v || typeof v !== "object") return undefined;
  const content = (v as { content?: unknown }).content;
  if (!Array.isArray(content)) return undefined;
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    const r = part as { type?: unknown; text?: unknown };
    if (r.type !== "text" || typeof r.text !== "string") continue;
    const line = r.text.split("\n").find(l => l.trim());
    if (line) return line.trim();
  }
  return undefined;
}

type Message = { role?: string; content: unknown };
type AssistantMessage = Message & { content: Array<{ type: string; text?: string; thinking?: string; redacted?: boolean; id?: string; name?: string; arguments?: unknown; provider?: string; model?: string; responseModel?: string; stopReason?: string; errorMessage?: string }> };

function lastAssistantMessage(session: AgentSession): AssistantMessage | undefined {
  const msgs = session.messages as Message[];
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i]?.role === "assistant") return msgs[i] as AssistantMessage;
  }
  return undefined;
}

function finalOutput(session: AgentSession): string {
  const msgs = session.messages as Message[];
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i]?.role !== "assistant") continue;
    const text = (msgs[i] as AssistantMessage).content.filter(p => p.type === "text").map(p => p.text ?? "").join("\n").trim();
    if (text) return text;
  }
  return "";
}

function assistantParts(msg: AssistantMessage): TranscriptPart[] {
  return msg.content.map(p => {
    if (p.type === "text") return { type: "text" as const, text: p.text ?? "" };
    if (p.type === "thinking") return { type: "thinking" as const, text: p.redacted ? "" : (p.thinking ?? ""), redacted: p.redacted };
    if (p.type === "toolCall") return { type: "toolCall" as const, toolId: p.id ?? "", name: p.name ?? "", argsPreview: safeJson(p.arguments) };
    return { type: "text" as const, text: "" };
  }).filter(p => p.type !== "text" || p.text);
}

const makePiSession = (task: SpawnTask): Effect.Effect<SubagentSession, SpawnError, Scope.Scope> =>
  Effect.gen(function* () {
    const registry = task.parent.modelRegistry;
    if (!registry) return yield* new SpawnError({ message: "pi backend requires the parent session's model registry." });

    const model = yield* Effect.try({ try: () => resolvePiModel(registry, task.model, task.parent.inheritedModel), catch: e => new SpawnError({ message: boundedError(e) }) });
    const thinkingLevel = (task.reasoningEffort ?? task.parent.inheritedThinkingLevel) as ThinkingLevel | undefined;

    const session = yield* Effect.tryPromise({
      try: async () => {
        const { loader, settingsManager } = await createChildResources(task.cwd, task.parent.projectTrusted);
        const result = await createAgentSession({
          cwd: task.cwd, sessionManager: SessionManager.create(task.cwd), settingsManager, resourceLoader: loader,
          model: model as any, thinkingLevel, excludeTools: [...CHILD_EXCLUDED_TOOL_NAMES],
        });
        try { await result.session.bindExtensions({ mode: "print" }); } catch (e) { try { result.session.dispose(); } catch { /* */ } throw e; }
        return result.session;
      },
      catch: e => new SpawnError({ message: boundedError(e) }),
    });

    const state = { closed: false, runError: undefined as string | undefined, settled: false };
    const events = yield* Queue.make<SubagentEvent, Cause.Done>();
    const emit = (e: SubagentEvent) => { Queue.offerUnsafe(events, e); };

    const activeModel = (): PiModel | undefined => {
      const sm = session.model as PiModel | undefined;
      const last = lastAssistantMessage(session);
      if (!last) return sm;
      const lastContent = last.content[0];
      if (sm && lastContent && (lastContent.provider !== sm.provider || lastContent.model !== sm.id)) return sm;
      if (lastContent) return registry.find(lastContent.provider ?? "", lastContent.responseModel ?? lastContent.model ?? "") ?? sm;
      return sm;
    };

    const currentMeta = (): SubagentMeta => {
      const m = activeModel();
      return { backend: "pi", modelLabel: m ? `${m.provider}/${m.id}` : undefined, contextWindow: m?.contextWindow, sessionFilePath: session.sessionFile };
    };

    const emitUsage = () => {
      const usage = session.getContextUsage();
      emit({ _tag: "UsageChanged", tokens: usage?.tokens ?? undefined, contextWindow: activeModel()?.contextWindow ?? usage?.contextWindow });
    };

    const settle = () => {
      if (state.settled) return;
      state.settled = true;
      const last = lastAssistantMessage(session);
      const lastContent = last?.content[0];
      const partial = finalOutput(session) || undefined;
      if (lastContent?.stopReason === "aborted") { emit({ _tag: "RunSettled", outcome: { _tag: "Interrupted", partialText: partial } }); return; }
      const err = state.runError ?? (lastContent?.stopReason === "error" ? (lastContent.errorMessage ?? "Run failed") : undefined);
      if (err !== undefined) { emit({ _tag: "RunSettled", outcome: { _tag: "Failed", errorText: boundedError(err), partialText: partial } }); return; }
      emit({ _tag: "RunSettled", outcome: { _tag: "Completed", finalText: finalOutput(session) } });
    };

    const handleEvent = (event: AgentSessionEvent) => {
      if (state.closed) return;
      switch (event.type) {
        case "agent_start": state.settled = false; emit({ _tag: "RunStarted" }); break;
        case "message_update": {
          const se = (event as { assistantMessageEvent?: { type: string; delta?: string } }).assistantMessageEvent;
          if (!se) break;
          if (se.type === "text_delta") emit({ _tag: "AssistantDelta", kind: "text", delta: se.delta ?? "" });
          else if (se.type === "thinking_delta") emit({ _tag: "AssistantDelta", kind: "thinking", delta: se.delta ?? "" });
          break;
        }
        case "message_end": {
          const msg = (event as { message: unknown }).message as Message;
          if (msg.role === "user") { const t = (typeof msg.content === "string" ? msg.content : "").trim(); if (t) emit({ _tag: "UserMessage", text: t }); }
          else if (msg.role === "assistant") { emit({ _tag: "AssistantMessage", parts: assistantParts(msg as AssistantMessage) }); emitUsage(); emit({ _tag: "MetaChanged", meta: currentMeta() }); }
          break;
        }
        case "tool_execution_start": {
          const e = event as { toolCallId?: string; toolName?: string; args?: unknown };
          emit({ _tag: "ToolStart", toolId: e.toolCallId ?? "", name: e.toolName ?? "", argsPreview: safeJson(e.args) });
          break;
        }
        case "tool_execution_update": {
          const e = event as { toolCallId?: string; partialResult?: unknown };
          emit({ _tag: "ToolUpdate", toolId: e.toolCallId ?? "", outputPreview: toolPreview(e.partialResult) });
          break;
        }
        case "tool_execution_end": {
          const e = event as { toolCallId?: string; toolName?: string; isError?: boolean; result?: unknown };
          emit({ _tag: "ToolEnd", toolId: e.toolCallId ?? "", name: e.toolName ?? "", isError: e.isError ?? false, outputPreview: toolPreview(e.result) });
          break;
        }
        case "queue_update": {
          const e = event as { steering?: readonly string[]; followUp?: readonly string[] };
          emit({ _tag: "QueueChanged", queued: [...(e.steering ?? []).map(t => ({ text: t, kind: "steer" as const })), ...(e.followUp ?? []).map(t => ({ text: t, kind: "follow-up" as const }))] });
          break;
        }
        case "agent_settled": settle(); break;
      }
    };
    const unsubscribe = session.subscribe(handleEvent as (e: unknown) => void);

    yield* Effect.addFinalizer(() => Effect.promise(async () => {
      state.closed = true;
      unsubscribe();
      try { session.clearQueue(); } catch { /* */ }
      try { await session.abort(); } catch { /* */ }
      try { session.dispose(); } catch { /* */ }
      Queue.endUnsafe(events);
    }));

    const startRun = (text: string) => {
      state.runError = undefined;
      state.settled = false;
      emit({ _tag: "RunStarted" });
      void session.prompt(text).catch((error: unknown) => {
        state.runError = boundedError(error);
        if (!session.isStreaming) settle();
      });
    };

    yield* Effect.try(() => session.sessionManager.appendSessionInfo(`subagent: ${task.title}`)).pipe(Effect.ignore);
    emit({ _tag: "MetaChanged", meta: currentMeta() });
    startRun(task.prompt);

    return {
      meta: Effect.sync(currentMeta),
      events: Stream.fromQueue(events),
      send: (text) => Effect.suspend((): Effect.Effect<void, SendError> => {
        if (state.closed) return new SendError({ message: "Subagent session is closed." });
        if (session.isStreaming) return Effect.tryPromise({ try: () => session.steer(text), catch: e => new SendError({ message: boundedError(e) }) }).pipe(Effect.asVoid);
        return Effect.sync(() => startRun(text));
      }),
      interrupt: Effect.promise(async () => {
        if (state.closed) return;
        try { session.clearQueue(); } catch { /* */ }
        await session.abort().catch(() => undefined);
        while (!state.closed && session.isStreaming) await new Promise(r => setTimeout(r, 50));
        if (!state.closed && !state.settled) { state.settled = true; emit({ _tag: "RunSettled", outcome: { _tag: "Interrupted" } }); }
      }),
    } satisfies SubagentSession;
  });

export const piBackend: SubagentBackend = {
  name: "pi",
  capabilities: { steering: true, modelSelection: true, reasoningEffort: true },
  available: Effect.succeed(true),
  spawn: makePiSession,
};