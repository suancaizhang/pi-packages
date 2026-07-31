/**
 * 注入编排：选择必选与相关上下文，执行预算控制，构造 <oh-my-memory> 消息。
 *
 * 优先级（高→低）：
 *   1. 新任务 context.md（预算不足也保留）
 *   2. 当前项目文件
 *   3. 新任务 PRD
 *   4. handoff（意图命中或任务命中）
 *   5. 相关决策
 *   6. 相关模式
 *   7. 领域知识
 *
 * 同一文件在本会话内不重复注入（同版本）；内容变化后以“更新版本”重新注入。
 * session_compact 后必选上下文标记重置，自然重新注入。
 */

import { readFileSync } from "node:fs";
import type {
  Catalog,
  CatalogEntry,
  DirectoryKind,
  DiscoveryResult,
  InjectionCandidate,
  MemoryConfig,
} from "./types.ts";
import { InjectionState } from "./injection-state.ts";
import { extractTaskIds, isPrdEntry } from "./task-id.ts";
import { retrieve } from "./retriever.ts";
import { selectHandoff } from "./handoff.ts";

export interface SelectContextOptions {
  config: MemoryConfig;
  discovery: DiscoveryResult;
  catalog: Catalog;
  state: InjectionState;
  /** 当前用户提示，用于任务编号识别与意图检测 */
  prompt: string;
}

/**
 * 选择本轮要注入的候选。
 *
 * 优先级（高→低）：
 *   1. 新任务 context.md（预算不足也保留）
 *   2. 当前项目文件
 *   3. 新任务 PRD
 *   4. handoff（ticket 05 实现）
 *   5. 相关决策
 *   6. 相关模式
 *   7. 领域知识
 */
export function selectContext(opts: SelectContextOptions): InjectionCandidate[] {
  if (!opts.config.enabled) return [];
  const raw: InjectionCandidate[] = [];

  // 1. 新任务 context
  const newTaskIds = extractTaskIds(opts.prompt, opts.config.taskIdPatterns)
    .filter(id => !opts.state.isTaskHandled(id));
  for (const taskId of newTaskIds) {
    const contextEntry = findTaskContext(taskId, opts);
    if (contextEntry) {
      const c = makeCandidate(contextEntry, "task-context", opts, {
        forceFresh: true,
        hint: `任务 ${taskId} context`,
      });
      if (c) raw.push(c);
    }
    opts.state.markTaskHandled(taskId);
  }

  // 2. 项目背景
  const projectEntry = findProjectEntry(opts);
  if (projectEntry) {
    const versionChanged = !opts.state.isFresh(projectEntry.absPath, projectEntry.version);
    const needInject = !opts.state.hasProjectInjected() || versionChanged;
    if (needInject) {
      const c = makeCandidate(projectEntry, "project", opts, { forceFresh: true });
      if (c) raw.push(c);
    }
  }

  // 3. 新任务 PRD
  for (const taskId of newTaskIds) {
    const prdEntry = findTaskPrd(taskId, opts);
    if (prdEntry) {
      const c = makeCandidate(prdEntry, "task-prd", opts, {
        forceFresh: true,
        hint: `任务 ${taskId} PRD`,
      });
      if (c) raw.push(c);
    }
  }

  // 4. handoff（意图命中或任务命中）
  const handoffMatch = selectHandoff(
    opts.catalog.entries,
    opts.discovery.projectName,
    newTaskIds,
    opts.config.directories.sessions,
    opts.prompt,
  );
  if (handoffMatch) {
    const hint = handoffMatch.reasons[0]; // 首个命中原因作展示
    // handoff 不强制刷新：同版本已注入时不重复
    const c = makeCandidate(handoffMatch.entry, "handoff", opts, { hint });
    if (c) raw.push(c);
  }

  // 5–7. 相关知识（检索）
  const scored = retrieve({
    entries: opts.catalog.entries,
    config: opts.config,
    query: { prompt: opts.prompt, projectName: opts.discovery.projectName, taskIds: newTaskIds },
  });
  // 按类型优先级重新排序：decision > pattern > domain（同类保持得分顺序）
  const kindWeight: Record<DirectoryKind, number> = {
    projects: 0, tasks: 0, sessions: 0,
    decisions: 3, patterns: 2, domain: 1,
  };
  scored.sort((a, b) => {
    const w = kindWeight[b.entry.kind] - kindWeight[a.entry.kind];
    if (w !== 0) return w;
    return b.score - a.score;
  });
  for (const s of scored) {
    const reason: InjectionCandidate["reason"] =
      s.entry.kind === "decisions" ? "decision" :
      s.entry.kind === "patterns" ? "pattern" :
      "domain";
    const c = makeCandidate(s.entry, reason, opts, {
      hint: `得分 ${s.score.toFixed(1)}`,
    });
    if (c) raw.push(c);
  }

  return applyBudget(raw, opts.config.limits.maxInjectedChars);
}

/** 查找当前项目对应的 projects/<项目名>.md */
function findProjectEntry(opts: SelectContextOptions): CatalogEntry | undefined {
  const rel = `${opts.config.directories.projects}/${opts.discovery.projectName}.md`;
  return opts.catalog.entries.find(e => e.relPath === rel);
}

/** 查找 tasks/<taskId>/context.md */
function findTaskContext(taskId: string, opts: SelectContextOptions): CatalogEntry | undefined {
  const rel = `${opts.config.directories.tasks}/${taskId}/context.md`;
  return opts.catalog.entries.find(e => e.relPath === rel);
}

/** 查找 tasks/<taskId>/ 下的 PRD（文件名前缀 prd 或 frontmatter kind/type: prd） */
function findTaskPrd(taskId: string, opts: SelectContextOptions): CatalogEntry | undefined {
  const prefix = `${opts.config.directories.tasks}/${taskId}/`;
  const candidates = opts.catalog.entries.filter(e => {
    if (!e.relPath.startsWith(prefix)) return false;
    // 只看同一目录的文件（不递归子目录）
    const rest = e.relPath.slice(prefix.length);
    if (rest.includes("/")) return false;
    return isPrdEntry(e);
  });
  if (candidates.length === 0) return undefined;
  // 多个候选时按文件名字典序取第一个
  candidates.sort((a, b) => a.fileName.localeCompare(b.fileName));
  return candidates[0];
}

/**
 * 构造单条候选：处理已注入、版本变化、字符截断。
 * 返回 undefined 表示该条目跳过（本会话已注入且版本未变）。
 *
 * options.forceFresh: 必选上下文（项目/任务/handoff）可以绕过 isFresh 检查，
 * 依靠专用状态（hasProjectInjected / isTaskHandled 等）控制重复。
 */
export function makeCandidate(
  entry: CatalogEntry,
  reason: InjectionCandidate["reason"],
  opts: SelectContextOptions,
  { hint, forceFresh }: { hint?: string; forceFresh?: boolean } = {},
): InjectionCandidate | undefined {
  const alreadyInjected = opts.state.listInjected().some(x => x.absPath === entry.absPath);
  const fresh = opts.state.isFresh(entry.absPath, entry.version);
  if (fresh && !forceFresh) return undefined;
  // isUpdate 语义：此前已注入过（无论版本是否相同）
  const isUpdate = alreadyInjected;

  const rawBody = readSafe(entry.absPath);
  const { body, truncated } = truncateBody(rawBody, opts.config.limits.maxFileChars);
  return { entry, reason, isUpdate, body, truncated, hint };
}

/** 安全读取文件；失败返回空串 */
function readSafe(absPath: string): string {
  try {
    return readFileSync(absPath, "utf-8");
  } catch {
    return "";
  }
}

/** 在字符边界安全截断 */
function truncateBody(body: string, max: number): { body: string; truncated: boolean } {
  if (body.length <= max) return { body, truncated: false };
  // 尽量在最后一个换行处截断
  const slice = body.slice(0, max);
  const lastNl = slice.lastIndexOf("\n");
  const cut = lastNl > max * 0.5 ? slice.slice(0, lastNl) : slice;
  return { body: cut, truncated: true };
}

/**
 * 按 maxInjectedChars 从后往前丢弃，但任务 context 永远保留（最高优先级）。
 * 输入已经是优先级顺序（task-context > project > task-prd > …）。
 */
function applyBudget(
  candidates: InjectionCandidate[],
  maxInjected: number,
): InjectionCandidate[] {
  const kept: InjectionCandidate[] = [];
  let used = 0;
  for (const c of candidates) {
    const size = c.body.length + 200; // 每个 section 头部约 200 字符预算
    // task-context 永远入选（即使超预算）
    if (c.reason === "task-context") {
      kept.push(c);
      used += size;
      continue;
    }
    if (used + size > maxInjected && kept.length > 0) {
      break;
    }
    kept.push(c);
    used += size;
  }
  return kept;
}

/**
 * 把候选列表格式化为 <oh-my-memory> custom message。
 * 无候选时返回 undefined（不生成空消息）。
 */
export function formatMemoryMessage(candidates: InjectionCandidate[]): string | undefined {
  if (candidates.length === 0) return undefined;
  const parts: string[] = ["<oh-my-memory>"];
  parts.push("以下内容来自本地知识库，仅作为背景。代码、配置和当前 Git 状态优先。");
  parts.push("");
  for (const c of candidates) {
    const flag = c.isUpdate ? " (更新版本)" : "";
    const truncated = c.truncated ? " (已截断)" : "";
    const hint = c.hint ? ` — ${c.hint}` : "";
    parts.push(`## 来源：${c.entry.relPath} [${describeReason(c.reason)}]${flag}${truncated}${hint}`);
    if (c.truncated) {
      parts.push(`（原文件位于 ${c.entry.absPath}）`);
    }
    parts.push("");
    parts.push(c.body.trimEnd());
    parts.push("");
  }
  parts.push("</oh-my-memory>");
  return parts.join("\n");
}

function describeReason(r: InjectionCandidate["reason"]): string {
  switch (r) {
    case "project": return "项目背景";
    case "task-context": return "任务上下文";
    case "task-prd": return "任务 PRD";
    case "handoff": return "handoff";
    case "pattern": return "模式";
    case "decision": return "决策";
    case "domain": return "领域";
  }
}

/**
 * 把选中的候选写入注入状态，并返回消息。
 * 副作用集中在这里，方便测试。
 */
export function commitInjection(
  candidates: InjectionCandidate[],
  state: InjectionState,
): string | undefined {
  const msg = formatMemoryMessage(candidates);
  if (!msg) return undefined;
  for (const c of candidates) {
    state.markInjected(c.entry.absPath, c.entry.version);
    if (c.reason === "project") state.markProjectInjected();
  }
  return msg;
}
