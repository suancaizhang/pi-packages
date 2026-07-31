/**
 * oh-my-memory — Pi 本地记忆扩展
 *
 * 能力：
 *   - 三层配置合并（默认 / ~/.pi/agent/oh-my-memory.json / 项目受信时的 .pi/oh-my-memory.json）
 *   - 项目根与知识库自动发现
 *   - Markdown 目录索引与增量刷新
 *   - 分层增量注入：项目背景、任务 context/PRD、handoff、相关知识
 *   - 写回命令经当前 Pi 模型生成候选， diff 预览后用户确认
 *
 * 命令：
 *   /memory:status    — 显示配置、当前项目、知识库和本会话已注入内容
 *   /memory:reload    — 重建配置与索引
 *   /memory:remember  — 从会话提取一个知识候选并写回（需确认）
 *   /memory:handoff   — 生成当前会话的 handoff 交接文档（需确认）
 *
 * 自动注入在所有模式下工作；写回命令需要 UI（TUI/RPC）。
 */

import type { ExtensionAPI, ExtensionContext, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { uuidv7 } from "@earendil-works/pi-ai";
import { complete } from "@earendil-works/pi-ai/compat";
import { loadConfig } from "../../src/config.ts";
import { discover } from "../../src/discovery.ts";
import { buildCatalog } from "../../src/catalog.ts";
import { InjectionState } from "../../src/injection-state.ts";
import { commitInjection, selectContext } from "../../src/injector.ts";
import { serializeSession } from "../../src/serialize.ts";
import { REMEMBER_SYSTEM, HANDOFF_SYSTEM, buildRememberUser, buildHandoffUser, projectRelatedFileList } from "../../src/prompts.ts";
import {
  readPotentialUpdateTarget,
  runWritePipeline,
  type GenerateFn,
  type WriteInteractionProvider,
} from "../../src/writer.ts";
import { buildHandoffPath, slugify } from "../../src/handoff-target.ts";
import type {
  Catalog,
  Diagnostic,
  DiscoveryResult,
  LoadedConfig,
} from "../../src/types.ts";

/** 会话级运行时状态 */
interface RuntimeState {
  cwd: string;
  loaded: LoadedConfig;
  discovery: DiscoveryResult;
  catalog: Catalog;
  injection: InjectionState;
  /** 汇总诊断（配置 + 发现 + 索引） */
  diagnostics: Diagnostic[];
}

/** 用当前上下文重建运行时状态 */
function buildState(ctx: ExtensionContext, previous?: RuntimeState): RuntimeState {
  const loaded = loadConfig({
    projectRoot: ctx.cwd,
    isProjectTrusted: ctx.isProjectTrusted(),
  });
  const discovery = discover({
    cwd: ctx.cwd,
    knowledgeRoots: loaded.config.knowledgeRoots,
  });
  const catalog = buildCatalog({
    knowledgeRoots: discovery.knowledgeRoots,
    config: loaded.config,
    previous: previous?.catalog,
  });
  return {
    cwd: ctx.cwd,
    loaded,
    discovery,
    catalog,
    injection: previous?.injection ?? new InjectionState(),
    diagnostics: [
      ...loaded.diagnostics,
      ...discovery.diagnostics,
      ...catalog.diagnostics,
    ],
  };
}

export default function (pi: ExtensionAPI) {
  let state: RuntimeState | undefined;

  pi.on("session_start", (_event, ctx) => {
    state = buildState(ctx);
  });

  pi.on("session_compact", (_event, _ctx) => {
    if (state) {
      state.injection.resetForCompact();
    }
  });

  pi.on("before_agent_start", (event, ctx) => {
    if (!state) {
      state = buildState(ctx);
    }
    // 增量刷新（低成本：全量重扫但复用 previous 版本一致的条目）
    state.catalog = buildCatalog({
      knowledgeRoots: state.discovery.knowledgeRoots,
      config: state.loaded.config,
      previous: state.catalog,
    });
    const candidates = selectContext({
      config: state.loaded.config,
      discovery: state.discovery,
      catalog: state.catalog,
      state: state.injection,
      prompt: event.prompt,
    });
    const msg = commitInjection(candidates, state.injection);
    if (!msg) return;
    return {
      message: {
        customType: "oh-my-memory",
        content: msg,
        display: true,
      },
    };
  });

  pi.registerCommand("memory:status", {
    description: "oh-my-memory: 显示配置、当前项目、知识库和本会话已注入内容",
    handler: async (_args, ctx) => {
      if (!state) {
        state = buildState(ctx);
      }
      ctx.ui.notify(formatStatus(state), "info");
    },
  });

  pi.registerCommand("memory:reload", {
    description: "oh-my-memory: 重新读取配置并重建索引",
    handler: async (_args, ctx) => {
      state = buildState(ctx);
      state.injection.clear();
      ctx.ui.notify(
        [
          "已重建索引与配置。",
          `索引文件: ${state.catalog.entries.length}`,
          `知识库根: ${state.discovery.knowledgeRoots.length}`,
          state.diagnostics.length ? `诊断: ${state.diagnostics.length} 条` : "",
        ].filter(Boolean).join("\n"),
        "info",
      );
    },
  });

  pi.registerCommand("memory:remember", {
    description: "oh-my-memory: 从当前会话提取一个知识候选并写入（需确认）",
    handler: async (args, ctx) => {
      if (!state) state = buildState(ctx);
      await handleRemember(ctx, state, args);
    },
  });

  pi.registerCommand("memory:handoff", {
    description: "oh-my-memory: 生成当前会话的 handoff 交接文档（需确认）",
    handler: async (args, ctx) => {
      if (!state) state = buildState(ctx);
      await handleHandoff(ctx, state, args);
    },
  });
}

/**
 * /memory:remember 实现：序列化会话 → 调用模型 → 运行写回管道。
 */
async function handleRemember(
  ctx: ExtensionCommandContext,
  state: RuntimeState,
  userHint: string,
): Promise<void> {
  if (!ctx.model) {
    ctx.ui.notify("当前无可用模型，无法写回。", "warning");
    return;
  }
  const auth = await ctx.modelRegistry.getApiKeyAndHeaders(ctx.model);
  if (!auth.ok || !auth.apiKey) {
    ctx.ui.notify(auth.ok ? `无 API key: ${ctx.model.provider}` : auth.error, "error");
    return;
  }

  // 序列化当前分支（含 compaction）
  const branch = ctx.sessionManager.buildContextEntries();
  const conversationText = serializeSession(branch as unknown as import("../../src/serialize.ts").AnyEntry[]);
  if (!conversationText.trim()) {
    ctx.ui.notify("当前会话为空，无法提取候选。", "warning");
    return;
  }

  const list = projectRelatedFileList(state.catalog.entries, state.discovery.projectName);
  const updateTarget = readPotentialUpdateTarget(
    state.catalog.entries,
    state.discovery.projectName,
    state.loaded.config.directories.projects,
  );

  const user = buildRememberUser({
    projectName: state.discovery.projectName,
    userHint,
    conversationText,
    projectFileList: list,
    updateTarget,
  });

  const generate: GenerateFn = async ({ system, user: u }) => {
    const response = await complete(
      ctx.model!,
      {
        systemPrompt: system,
        messages: [
          { role: "user", content: [{ type: "text", text: u }], timestamp: Date.now() } as never,
        ],
      },
      {
        apiKey: auth.apiKey!,
        headers: auth.headers,
        env: auth.env,
        sessionId: uuidv7(),
        cacheRetention: "none",
      },
    );
    const text = response.content
      .filter((c: unknown): c is { type: "text"; text: string } => (c as { type?: unknown }).type === "text")
      .map(c => c.text)
      .join("\n");
    return text;
  };

  const ui: WriteInteractionProvider = {
    hasUI: ctx.hasUI,
    confirm: (title, body) => ctx.ui.confirm(title, body),
    notify: (m, l) => ctx.ui.notify(m, l),
  };

  const outcome = await runWritePipeline({
    config: state.loaded.config,
    discovery: state.discovery,
    catalog: state.catalog,
    system: REMEMBER_SYSTEM,
    user,
    generate,
    ui,
    commandLabel: "memory:remember",
  });

  if (outcome.status === "failed") {
    ctx.ui.notify(outcome.error, "error");
  } else if (outcome.status === "cancelled") {
    ctx.ui.notify(outcome.reason, "info");
  } else {
    // 写入后刷新索引
    state.catalog = buildCatalog({
      knowledgeRoots: state.discovery.knowledgeRoots,
      config: state.loaded.config,
      previous: state.catalog,
    });
  }
}

/**
 * /memory:handoff 实现：序列化会话 → 调用模型 → 写回。
 */
async function handleHandoff(
  ctx: ExtensionCommandContext,
  state: RuntimeState,
  nextFocus: string,
): Promise<void> {
  if (!ctx.model) {
    ctx.ui.notify("当前无可用模型，无法写回。", "warning");
    return;
  }
  const auth = await ctx.modelRegistry.getApiKeyAndHeaders(ctx.model);
  if (!auth.ok || !auth.apiKey) {
    ctx.ui.notify(auth.ok ? `无 API key: ${ctx.model.provider}` : auth.error, "error");
    return;
  }
  if (state.discovery.knowledgeRoots.length === 0) {
    ctx.ui.notify("未发现知识库根，无法写入。", "error");
    return;
  }

  const branch = ctx.sessionManager.buildContextEntries();
  const conversationText = serializeSession(branch as unknown as import("../../src/serialize.ts").AnyEntry[]);
  if (!conversationText.trim()) {
    ctx.ui.notify("当前会话为空，无法生成 handoff。", "warning");
    return;
  }

  const slug = slugify(nextFocus || "session");
  const root = state.discovery.knowledgeRoots[state.discovery.knowledgeRoots.length - 1]!;
  const { relPath } = buildHandoffPath({
    sessionsDir: state.loaded.config.directories.sessions,
    projectName: state.discovery.projectName,
    slug,
    root,
  });

  const user = buildHandoffUser({
    projectName: state.discovery.projectName,
    suggestedTargetRelPath: relPath,
    nextFocus,
    conversationText,
  });

  const generate: GenerateFn = async ({ system, user: u }) => {
    const response = await complete(
      ctx.model!,
      {
        systemPrompt: system,
        messages: [
          { role: "user", content: [{ type: "text", text: u }], timestamp: Date.now() } as never,
        ],
      },
      {
        apiKey: auth.apiKey!,
        headers: auth.headers,
        env: auth.env,
        sessionId: uuidv7(),
        cacheRetention: "none",
      },
    );
    return response.content
      .filter((c: unknown): c is { type: "text"; text: string } => (c as { type?: unknown }).type === "text")
      .map(c => c.text)
      .join("\n");
  };

  const ui: WriteInteractionProvider = {
    hasUI: ctx.hasUI,
    confirm: (title, body) => ctx.ui.confirm(title, body),
    notify: (m, l) => ctx.ui.notify(m, l),
  };

  const outcome = await runWritePipeline({
    config: state.loaded.config,
    discovery: state.discovery,
    catalog: state.catalog,
    system: HANDOFF_SYSTEM,
    user,
    generate,
    ui,
    commandLabel: "memory:handoff",
  });

  if (outcome.status === "failed") {
    ctx.ui.notify(outcome.error, "error");
  } else if (outcome.status === "cancelled") {
    ctx.ui.notify(outcome.reason, "info");
  } else {
    state.catalog = buildCatalog({
      knowledgeRoots: state.discovery.knowledgeRoots,
      config: state.loaded.config,
      previous: state.catalog,
    });
  }
}

/** 格式化 status 输出，纯函数便于测试 */
export function formatStatus(state: RuntimeState): string {
  const lines: string[] = [];
  lines.push("oh-my-memory 状态");
  lines.push("");
  lines.push(`工作目录: ${state.cwd}`);
  lines.push(`项目根:   ${state.discovery.projectRoot}${state.discovery.inGitRepo ? " (Git)" : ""}`);
  lines.push(`项目名:   ${state.discovery.projectName}`);
  lines.push(`启用:     ${state.loaded.config.enabled ? "是" : "否"}`);
  lines.push("");
  lines.push("配置来源:");
  for (const s of state.loaded.sources) {
    const status = s.loaded ? "✓" : "○";
    const path = s.path ? ` ${s.path}` : "";
    const reason = s.reason ? ` (${s.reason})` : "";
    lines.push(`  ${status} ${s.kind}${path}${reason}`);
  }
  lines.push("");
  lines.push("知识库根 (低→高优先级):");
  if (state.discovery.knowledgeRoots.length === 0) {
    lines.push("  (无 — 请在配置 knowledgeRoots 中显式指定，或在项目祖先目录建立 knowledge/)");
  } else {
    state.discovery.knowledgeRoots.forEach((r, i) => {
      lines.push(`  ${i + 1}. ${r}`);
    });
  }
  lines.push("");

  // 索引概况
  const byKind = new Map<string, number>();
  for (const e of state.catalog.entries) {
    byKind.set(e.kind, (byKind.get(e.kind) ?? 0) + 1);
  }
  lines.push(`索引文件: ${state.catalog.entries.length}`);
  for (const [k, n] of [...byKind.entries()].sort()) {
    lines.push(`  ${k}: ${n}`);
  }
  lines.push("");

  const cfg = state.loaded.config;
  lines.push("目录映射:");
  for (const [k, v] of Object.entries(cfg.directories)) {
    lines.push(`  ${k.padEnd(10)} → ${v}`);
  }
  lines.push("");
  lines.push(`limits: injected=${cfg.limits.maxInjectedChars} file=${cfg.limits.maxFileChars} related=${cfg.limits.maxRelatedFiles}`);
  lines.push(`taskIdPatterns: ${cfg.taskIdPatterns.join(", ") || "(空)"}`);

  // 已注入
  const injected = state.injection.listInjected();
  const handledTasks = state.injection.listHandledTasks();
  if (injected.length > 0 || handledTasks.length > 0) {
    lines.push("");
    lines.push("本会话已注入:");
    if (state.injection.hasProjectInjected()) {
      lines.push("  ✓ 项目背景");
    }
    if (handledTasks.length > 0) {
      lines.push(`  已处理任务编号: ${handledTasks.join(", ")}`);
    }
    for (const i of injected) {
      lines.push(`  - ${i.absPath}`);
    }
  }

  if (state.diagnostics.length > 0) {
    lines.push("");
    lines.push("诊断:");
    for (const d of state.diagnostics) {
      const loc = d.location ? ` [${d.location}]` : "";
      lines.push(`  ${d.level}: ${d.message}${loc}`);
    }
  }

  return lines.join("\n");
}
