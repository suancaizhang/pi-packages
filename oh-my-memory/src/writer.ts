/**
 * 写回主管道：模型生成 → 校验 → diff 预览 → 确认 → 原子写入。
 *
 * 模型调用与用户交互通过依赖注入解耦，方便测试。
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import type { Stats } from "node:fs";
import type { Catalog, CatalogEntry, DiscoveryResult, MemoryConfig } from "./types.ts";
import {
  parseCandidate,
  resolveTarget,
  type ResolveTargetResult,
  type WriteCandidate,
} from "./writer-schema.ts";
import { unifiedDiff } from "./diff.ts";
import { atomicWrite } from "./atomic-write.ts";

/** 模型生成回调：接受 system+user prompt，返回原始输出文本 */
export type GenerateFn = (input: {
  system: string;
  user: string;
}) => Promise<string>;

/** 用户交互回调 */
export interface WriteInteractionProvider {
  hasUI: boolean;
  /** 用户确认，返回是否继续 */
  confirm: (title: string, body: string) => Promise<boolean>;
  /** 通知（成功/失败） */
  notify: (message: string, level: "info" | "warning" | "error") => void;
}

export interface WritePipelineOptions {
  config: MemoryConfig;
  discovery: DiscoveryResult;
  catalog: Catalog;
  system: string;
  user: string;
  generate: GenerateFn;
  ui: WriteInteractionProvider;
  /** 命令类型，用于日志和 UI 提示 */
  commandLabel: string;
  /** 可选：外部指定的 dry-run（跳过实际写入） */
  dryRun?: boolean;
}

export type WriteOutcome =
  | { status: "written"; absPath: string; candidate: WriteCandidate }
  | { status: "cancelled"; reason: string }
  | { status: "failed"; error: string };

/**
 * 执行写回流程。返回结果供命令 handler 输出。
 */
export async function runWritePipeline(opts: WritePipelineOptions): Promise<WriteOutcome> {
  if (!opts.ui.hasUI) {
    return { status: "cancelled", reason: "当前模式无 UI，无法确认写入（TUI/RPC 才支持）" };
  }
  if (opts.discovery.knowledgeRoots.length === 0) {
    return { status: "cancelled", reason: "未发现知识库根，无法写入" };
  }

  // 1. 调用模型
  let raw: string;
  try {
    raw = await opts.generate({ system: opts.system, user: opts.user });
  } catch (e) {
    return { status: "failed", error: `模型调用失败: ${(e as Error).message}` };
  }
  if (!raw || !raw.trim()) {
    return { status: "failed", error: "模型输出为空" };
  }

  // 2. 解析 JSON
  const parsed = parseCandidate(raw);
  if (!parsed.ok) {
    return { status: "failed", error: `候选无效: ${parsed.error}\n原始输出:\n${raw}` };
  }
  const candidate = parsed.candidate;

  // 3. 路径校验
  const resolved = resolveTarget({
    candidate,
    directories: opts.config.directories,
    knowledgeRoots: opts.discovery.knowledgeRoots,
    projectName: opts.discovery.projectName,
  });
  if (!resolved.ok) {
    return { status: "failed", error: `目标校验失败: ${resolved.error}` };
  }

  // 4. update 目标必须在 prompt 中提供过全文（简单规则：目标必须已在 catalog 中，且尚未变化）
  //    这里 catalog 已含全部条目；不再额外锁定 prompt 内容，交由 caller 决定何时打包 update 内容。

  // 5. 生成 diff
  const oldText = candidate.mode === "create" ? "" : readSafe(resolved.absPath);
  const diff = unifiedDiff(oldText, candidate.content, {
    oldLabel: `${candidate.target} (${candidate.mode === "create" ? "empty" : "current"})`,
    newLabel: `${candidate.target} (proposed)`,
  });
  // 记录 update 目标的初始 stats，用于并发保护
  const initialStat = candidate.mode === "update" ? tryStat(resolved.absPath) : undefined;

  // 6. 用户确认
  const preview = buildPreview({ commandLabel: opts.commandLabel, candidate, resolved, diff });
  const ok = await opts.ui.confirm(`${opts.commandLabel}: 确认写入 ${candidate.target}?`, preview);
  if (!ok) {
    return { status: "cancelled", reason: "用户取消" };
  }

  // 7. 二次并发检查
  if (candidate.mode === "update") {
    const nowStat = tryStat(resolved.absPath);
    if (!nowStat) {
      return { status: "failed", error: "预览后目标文件消失，拒绝写入" };
    }
    if (initialStat && (
      nowStat.mtimeMs !== initialStat.mtimeMs || nowStat.size !== initialStat.size
    )) {
      return { status: "failed", error: "预览后源文件已改变，请重新执行" };
    }
  } else {
    // create：目标不能突然出现
    if (existsSync(resolved.absPath)) {
      return { status: "failed", error: "预览后目标突然出现，拒绝覆盖" };
    }
  }

  if (opts.dryRun) {
    return { status: "written", absPath: resolved.absPath, candidate };
  }

  // 8. 写入
  try {
    atomicWrite(resolved.absPath, candidate.content);
  } catch (e) {
    return { status: "failed", error: `写入失败: ${(e as Error).message}` };
  }
  opts.ui.notify(`已写入 ${candidate.target}`, "info");
  return { status: "written", absPath: resolved.absPath, candidate };
}

function readSafe(absPath: string): string {
  try { return readFileSync(absPath, "utf-8"); } catch { return ""; }
}

function tryStat(absPath: string): Stats | undefined {
  try { return statSync(absPath); } catch { return undefined; }
}

function buildPreview(input: {
  commandLabel: string;
  candidate: WriteCandidate;
  resolved: ResolveTargetResult;
  diff: string;
}): string {
  const lines: string[] = [];
  lines.push(`[${input.commandLabel}]`);
  lines.push(`类别: ${input.candidate.kind}`);
  lines.push(`模式: ${input.candidate.mode}`);
  lines.push(`目标: ${input.candidate.target}`);
  lines.push(`绝对路径: ${input.resolved.absPath}`);
  lines.push(`原因: ${input.candidate.reason}`);
  lines.push("");
  lines.push(input.diff);
  return lines.join("\n");
}

/** 内部工具：从当前项目视角挑一个可能的 update 目标全文（项目背景） */
export function readPotentialUpdateTarget(
  entries: CatalogEntry[],
  projectName: string,
  projectsDir: string,
): { relPath: string; content: string } | undefined {
  const target = entries.find(e =>
    e.kind === "projects" &&
    e.relPath === `${projectsDir}/${projectName}.md`,
  );
  if (!target) return undefined;
  return { relPath: target.relPath, content: readSafe(target.absPath) };
}
