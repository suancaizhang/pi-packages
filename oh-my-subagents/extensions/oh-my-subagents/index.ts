/**
 * oh-my-subagents — pi 扩展入口
 *
 * 注册后台子代理工具（spawn / wait / cancel / check / list）
 * 以及 /subagents（仪表盘）和 /btw（顺便问一下）命令。
 *
 * 三个后端：pi（进程中）、claude（Claude Code）、kiro（kiro-cli ACP）
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, formatSize, getAgentDir, getMarkdownTheme, ProjectTrustStore, truncateHead } from "@earendil-works/pi-coding-agent";
import { Markdown, Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { BACKEND_NAMES, formatElapsed, latestText, REASONING_EFFORTS, type SubagentSnapshot } from "../../src/domain.ts";
import { formatActivityStatus, formatContextUtilization } from "../../src/format.ts";
import { SubagentManager, type SubagentManagerShape } from "../../src/manager.ts";
import { createRuntime, runTool, type SubagentRuntime } from "../../src/runtime.ts";
import { createDeferredResultDelivery } from "../../src/result-delivery.ts";
import { deriveBtwTitle, isModelVisible } from "../../src/by-the-way.ts";
import { piBackend } from "../../src/backends/pi.ts";
import { kiroBackend } from "../../src/backends/kiro.ts";
import { claudeBackend } from "../../src/backends/claude.ts";
import { openSubagentPicker, openSubagentTakeover } from "../../src/ui/takeover.ts";
import {
  buildSubagentResultMessage, buildSubagentSpawnResult,
  SUBAGENT_CANCEL_PARAMETER_DESCRIPTIONS, SUBAGENT_CANCEL_TOOL_DESCRIPTION,
  SUBAGENT_CHECK_PARAMETER_DESCRIPTIONS, SUBAGENT_CHECK_TOOL_DESCRIPTION,
  SUBAGENT_LIST_TOOL_DESCRIPTION,
  SUBAGENT_SPAWN_PARAMETER_DESCRIPTIONS, SUBAGENT_SPAWN_PROMPT_GUIDELINES, SUBAGENT_SPAWN_PROMPT_SNIPPET, SUBAGENT_SPAWN_TOOL_DESCRIPTION,
  SUBAGENT_WAIT_PARAMETER_DESCRIPTIONS, SUBAGENT_WAIT_TOOL_DESCRIPTION,
} from "../../src/prompt.ts";

const OUTPUT_MAX_BYTES = 24 * 1024;
const WAIT_MAX_BYTES = 48 * 1024;
const WAIT_PER_AGENT_MAX_BYTES = 16 * 1024;

function describeSubagent(snap: SubagentSnapshot) {
  const details = [`${snap.backend}: ${snap.meta.modelLabel ?? "?"}`, formatContextUtilization(snap.usage), formatElapsed(snap), snap.cwd].filter(Boolean);
  return `${snap.id} [${snap.status}] "${snap.title}" (${details.join(", ")})`;
}

function truncatedOutput(snap: SubagentSnapshot, maxBytes = OUTPUT_MAX_BYTES): string {
  const output = snap.finalText || "(no output)";
  const t = truncateHead(output, { maxBytes: Math.min(maxBytes, DEFAULT_MAX_BYTES), maxLines: 600 });
  let text = t.content;
  if (t.truncated) text += `\n\n[Output truncated: ${formatSize(t.outputBytes)} of ${formatSize(t.totalBytes)} shown. Full transcript: ${snap.meta.sessionFilePath ?? "?"}]`;
  return text;
}

function resolveChildTrust(opts: { parentCwd: string; childCwd: string; parentTrusted: boolean }) {
  if (path.resolve(opts.childCwd) === path.resolve(opts.parentCwd)) return opts.parentTrusted;
  try { const ts = new ProjectTrustStore(getAgentDir()); return ts.get(opts.childCwd) === true; } catch { return false; }
}

export default function (pi: ExtensionAPI) {
  let runtime: SubagentRuntime | undefined;
  let managerPromise: Promise<SubagentManagerShape> | undefined;
  let sessionContext: ExtensionContext | undefined;
  let ui: ExtensionUIContext | undefined;
  let unsubStatus: (() => void) | undefined;
  const resultDelivery = createDeferredResultDelivery<SubagentSnapshot>();

  const getRuntime = () => (runtime ??= createRuntime([piBackend, kiroBackend, claudeBackend]));

  const getManager = () => {
    managerPromise ??= getRuntime().runPromise(SubagentManager).then(manager => {
      manager.view.setOnSettled(onSettled);
      unsubStatus?.();
      unsubStatus = manager.view.subscribe(() => updateStatus(manager));
      updateStatus(manager);
      return manager;
    });
    return managerPromise;
  };

  const updateStatus = (manager: SubagentManagerShape) => {
    if (!ui) return;
    const subs = manager.view.list();
    if (subs.length === 0) { ui.setStatus("subagents", undefined); return; }
    const running = subs.filter(s => s.status === "running").length;
    const failed = subs.filter(s => s.status === "error").length;
    const done = subs.length - running - failed;
    ui.setStatus("subagents", formatActivityStatus(ui.theme, { running, done, failed }));
  };

  const deliverResult = (snap: SubagentSnapshot) => {
    pi.sendMessage({
      customType: "subagent-result",
      content: buildSubagentResultMessage({ id: snap.id, title: snap.title, status: snap.status, errorText: snap.errorText, output: truncatedOutput(snap) }),
      display: true,
      details: { id: snap.id, title: snap.title, status: snap.status },
    }, { deliverAs: "followUp", triggerTurn: true });
  };

  const flushResults = () => { for (const snap of resultDelivery.drain()) deliverResult(snap); };

  const onSettled = (snap: SubagentSnapshot, consumed: boolean) => {
    if (!sessionContext) return;
    if (consumed) { resultDelivery.consume([snap.id]); return; }
    resultDelivery.defer({ ...snap, meta: { ...snap.meta } });
    if (sessionContext?.isIdle()) flushResults();
  };

  pi.on("session_start", (_event, ctx) => {
    sessionContext = ctx;
    if (ctx.hasUI) ui = ctx.ui;
  });

  pi.on("agent_settled", flushResults);

  pi.on("session_shutdown", async () => {
    sessionContext = undefined;
    resultDelivery.clear();
    unsubStatus?.();
    unsubStatus = undefined;
    ui?.setStatus("subagents", undefined);
    ui = undefined;
    const closing = runtime;
    runtime = undefined;
    managerPromise = undefined;
    await closing?.dispose();
  });

  // ── Tools ───────────────────────────────────────────────────────────────

  pi.registerTool({
    name: "subagent_spawn",
    label: "Spawn Subagent",
    description: SUBAGENT_SPAWN_TOOL_DESCRIPTION,
    promptSnippet: SUBAGENT_SPAWN_PROMPT_SNIPPET,
    promptGuidelines: SUBAGENT_SPAWN_PROMPT_GUIDELINES,
    parameters: Type.Object({
      prompt: Type.String({ description: SUBAGENT_SPAWN_PARAMETER_DESCRIPTIONS.prompt }),
      name: Type.String({ description: SUBAGENT_SPAWN_PARAMETER_DESCRIPTIONS.name }),
      harness: Type.String({ description: SUBAGENT_SPAWN_PARAMETER_DESCRIPTIONS.harness }),
      working_dir: Type.Optional(Type.String({ description: SUBAGENT_SPAWN_PARAMETER_DESCRIPTIONS.workingDir })),
      model: Type.Optional(Type.String({ description: SUBAGENT_SPAWN_PARAMETER_DESCRIPTIONS.model })),
      reasoning_effort: Type.Optional(Type.String({ description: SUBAGENT_SPAWN_PARAMETER_DESCRIPTIONS.reasoningEffort })),
    }),
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const manager = await getManager();
      const harness = params.harness;
      if (!["pi", "kiro", "claude"].includes(harness)) throw new Error(`Unknown harness "${harness}". Supported: pi, kiro, claude`);

      const cwd = path.resolve(ctx.cwd, params.working_dir ?? ".");
      if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw new Error(`working_dir is not a directory: ${cwd}`);

      const title = params.name.trim().slice(0, 160) || "subagent";
      const snap = await runTool(getRuntime(), manager.spawn(harness as "pi" | "kiro" | "claude", {
        prompt: params.prompt, title, cwd,
        model: params.model,
        reasoningEffort: params.reasoning_effort as import("../../src/domain.ts").ReasoningEffort | undefined,
        parent: {
          parentCwd: ctx.cwd,
          projectTrusted: resolveChildTrust({ parentCwd: ctx.cwd, childCwd: cwd, parentTrusted: ctx.isProjectTrusted() }),
          inheritedModel: ctx.model ? { provider: ctx.model.provider, id: ctx.model.id } : undefined,
          inheritedThinkingLevel: pi.getThinkingLevel(),
          modelRegistry: ctx.modelRegistry,
        },
      }), { signal, interruptMessage: "Subagent spawn aborted." });

      return { content: [{ type: "text", text: buildSubagentSpawnResult({ id: snap.id, title: snap.title, harness, modelLabel: snap.meta.modelLabel ?? "?", cwd }) }], details: { id: snap.id, title: snap.title, cwd, harness, model: snap.meta.modelLabel } };
    },
  });

  pi.registerTool({
    name: "subagent_wait",
    label: "Wait for Subagents",
    description: SUBAGENT_WAIT_TOOL_DESCRIPTION,
    parameters: Type.Object({ ids: Type.Array(Type.String(), { maxItems: 64, description: SUBAGENT_WAIT_PARAMETER_DESCRIPTIONS.ids }) }),
    async execute(_toolCallId, params, signal, onUpdate) {
      const manager = await getManager();
      const ids = [...new Set(params.ids)];
      if (ids.length === 0) throw new Error("Provide at least one subagent id.");
      const known = manager.view.list().filter(isModelVisible).map(s => s.id);
      const unknown = ids.filter(id => { const s = manager.view.get(id); return !s || !isModelVisible(s); });
      if (unknown.length > 0) throw new Error(`Unknown subagent id(s): ${unknown.join(", ")}. Known: ${known.join(", ") || "none"}.`);

      await runTool(getRuntime(), manager.waitFor(ids, (pending) => { onUpdate?.({ content: [{ type: "text", text: `Waiting for ${pending.join(", ")}...` }], details: { pending } }); }), { signal, interruptMessage: "Wait aborted. Subagents keep running." });

      resultDelivery.consume(ids);
      const sections: string[] = [];
      let remaining = WAIT_MAX_BYTES;
      for (const id of ids) {
        const snap = manager.view.get(id);
        if (!snap) { sections.push(`## ${id}\n\n(no longer tracked)`); continue; }
        const verb = snap.status === "error" ? "failed" : "finished";
        let section = `## ${snap.id} "${snap.title}" ${verb}`;
        if (snap.errorText) section += `\nError: ${snap.errorText}`;
        const budget = Math.max(512, Math.min(WAIT_PER_AGENT_MAX_BYTES, remaining - Buffer.byteLength(section, "utf8") - 2));
        section += `\n\n${truncatedOutput(snap, budget)}`;
        const bytes = Buffer.byteLength(section, "utf8");
        if (bytes > remaining) { sections.push(`## ${snap.id} "${snap.title}"\n\n[omitted: total wait output limit reached]`); break; }
        sections.push(section);
        remaining -= bytes;
      }
      const combined = truncateHead(sections.join("\n\n---\n\n"), { maxBytes: WAIT_MAX_BYTES - 128, maxLines: DEFAULT_MAX_LINES });
      return { content: [{ type: "text", text: combined.truncated ? `${combined.content}\n\n[wait output truncated]` : combined.content }], details: { results: ids.map(id => { const s = manager.view.get(id); return { id, title: s?.title, status: s?.status }; }) } };
    },
  });

  pi.registerTool({
    name: "subagent_cancel",
    label: "Cancel Subagents",
    description: SUBAGENT_CANCEL_TOOL_DESCRIPTION,
    parameters: Type.Object({ ids: Type.Array(Type.String(), { description: SUBAGENT_CANCEL_PARAMETER_DESCRIPTIONS.ids }) }),
    async execute(_toolCallId, params, signal) {
      const manager = await getManager();
      const ids = [...new Set(params.ids)];
      if (ids.length === 0) throw new Error("Provide at least one subagent id.");
      const known = manager.view.list().filter(isModelVisible).map(s => s.id);
      const unknown = ids.filter(id => { const s = manager.view.get(id); return !s || !isModelVisible(s); });
      if (unknown.length > 0) throw new Error(`Unknown subagent id(s): ${unknown.join(", ")}. Known: ${known.join(", ") || "none"}.`);

      const report = await runTool(getRuntime(), manager.cancel(ids), { signal, interruptMessage: "Subagent cancellation aborted." });
      const lines = report.map(e => e.cancelled ? `Cancelled ${e.id} "${e.title}".` : `${e.id} "${e.title}" was already ${e.status}.`);
      return { content: [{ type: "text", text: lines.join("\n") }], details: { results: report.map(e => ({ id: e.id, title: e.title, status: e.status })) } };
    },
  });

  pi.registerTool({
    name: "subagent_check",
    label: "Check Subagent",
    description: SUBAGENT_CHECK_TOOL_DESCRIPTION,
    parameters: Type.Object({ id: Type.String({ description: SUBAGENT_CHECK_PARAMETER_DESCRIPTIONS.id }) }),
    async execute(_toolCallId, params) {
      const manager = await getManager();
      const snap = manager.view.get(params.id);
      if (!snap || !isModelVisible(snap)) {
        const known = manager.view.list().filter(isModelVisible).map(s => s.id);
        throw new Error(`Unknown subagent id "${params.id}". Known: ${known.join(", ") || "none"}.`);
      }
      let text = `${describeSubagent(snap)}\nTurns: ${snap.turns}`;
      if (snap.errorText) text += `\nError: ${snap.errorText}`;
      const output = latestText(snap);
      if (output) { const preview = truncateHead(output, { maxBytes: 2048, maxLines: 20 }); text += `\n\nLatest output:\n${preview.content}`; if (preview.truncated) text += "\n[...]"; }
      else if (snap.status === "running") text += "\n\n(no text output yet)";
      return { content: [{ type: "text", text }], details: { id: snap.id, status: snap.status, turns: snap.turns } };
    },
  });

  pi.registerTool({
    name: "subagent_list",
    label: "List Subagents",
    description: SUBAGENT_LIST_TOOL_DESCRIPTION,
    parameters: Type.Object({}),
    async execute() {
      const manager = await getManager();
      const subs = manager.view.list().filter(isModelVisible);
      const text = subs.length === 0 ? "No subagents." : subs.map(s => describeSubagent(s)).join("\n");
      return { content: [{ type: "text", text }], details: { subagents: subs.map(s => ({ id: s.id, title: s.title, harness: s.backend, status: s.status })) } };
    },
  });

  // ── Message renderer ────────────────────────────────────────────────────

  pi.registerMessageRenderer("subagent-result", (message, { expanded }, theme) => {
    const details = (message.details ?? {}) as { id?: string; title?: string; status?: string };
    const failed = details.status === "error";
    const icon = failed ? theme.fg("error", "x") : theme.fg("success", "■");
    const header = `${icon} ${theme.fg("accent", theme.bold(`subagent ${details.id ?? "?"}`))}${theme.fg("muted", ` · ${details.title ?? ""} · ${failed ? "failed" : "finished"}`)}`;
    const content = typeof message.content === "string" ? message.content : "";
    const body = content.split("\n").slice(1).join("\n").trim();
    if (expanded) {
      const md = new Markdown(body, 0, 0, getMarkdownTheme());
      const container = new Text(header, 0, 0);
      return { render: (w: number) => [...container.render(w), ...md.render(w)], invalidate: () => { container.invalidate(); md.invalidate(); } };
    }
    const lines = body.split("\n").slice(0, 8);
    let text = header;
    for (const line of lines) text += `\n${theme.fg("toolOutput", line)}`;
    if (body.split("\n").length > 8) text += `\n${theme.fg("dim", "... (ctrl+o to expand)")}`;
    return new Text(text, 0, 0);
  });

  // ── Commands ────────────────────────────────────────────────────────────

  pi.registerCommand("btw", {
    description: "Ask a one-off side question while the main agent keeps working",
    handler: async (args, ctx) => {
      const prompt = args.trim();
      if (!prompt) { ctx.ui.notify("Usage: /btw <question>", "warning"); return; }
      const manager = await getManager();
      const title = deriveBtwTitle(prompt);
      const snap = await runTool(getRuntime(), manager.spawn("pi", {
        prompt, title, cwd: ctx.cwd, origin: "btw",
        parent: {
          parentCwd: ctx.cwd,
          projectTrusted: resolveChildTrust({ parentCwd: ctx.cwd, childCwd: ctx.cwd, parentTrusted: ctx.isProjectTrusted() }),
          inheritedModel: ctx.model ? { provider: ctx.model.provider, id: ctx.model.id } : undefined,
          inheritedThinkingLevel: pi.getThinkingLevel(),
          modelRegistry: ctx.modelRegistry,
        },
      }));
      await openSubagentTakeover(ctx as unknown as import("@earendil-works/pi-coding-agent").ExtensionCommandContext, manager.view, snap.id, { badge: "btw" });
    },
  });

  pi.registerCommand("subagents", {
    description: "List and inspect subagents",
    handler: async (_args, ctx) => {
      const manager = await getManager();
      if (manager.view.size() === 0) { ctx.ui.notify("No subagents", "info"); return; }
      await openSubagentPicker(ctx as unknown as import("@earendil-works/pi-coding-agent").ExtensionCommandContext, manager.view);
    },
  });
}