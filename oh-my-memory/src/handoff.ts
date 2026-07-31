/**
 * handoff 触发检测与候选选择。
 *
 * 触发条件（任一命中）：
 *   - 提示包含继续/恢复类意图词（子串匹配，case-insensitive）
 *   - 提示中新识别到的任务编号出现在 handoff 文件名或正文/frontmatter 中
 *
 * 候选范围：sessions/<项目名>/handoff_*.md
 * 多候选排序：任务编号内容命中 > 文件名任务命中 > mtime 降序
 */

import { readFileSync } from "node:fs";
import type { CatalogEntry } from "./types.ts";

/** 意图词（简单子串匹配，case-insensitive） */
export const INTENT_WORDS: readonly string[] = [
  "继续", "接着", "上次", "上一次", "恢复", "接续", "延续",
  "resume", "continue", "pick up", "carry on",
];

export interface HandoffMatch {
  entry: CatalogEntry;
  /** 触发理由 */
  reasons: string[];
  /** 精确任务命中（内容或文件名） */
  taskMatch: "content" | "filename" | "none";
}

/** 检测意图，返回 { hit, words } */
export function detectContinueIntent(prompt: string): { hit: boolean; words: string[] } {
  if (!prompt) return { hit: false, words: [] };
  const lower = prompt.toLowerCase();
  const words: string[] = [];
  for (const w of INTENT_WORDS) {
    if (lower.includes(w.toLowerCase())) words.push(w);
  }
  return { hit: words.length > 0, words };
}

/** handoff 文件名前缀（不区分大小写） */
export function isHandoffFile(entry: CatalogEntry): boolean {
  return /^handoff_/i.test(entry.fileName);
}

/**
 * 挑选当前项目下最合适的 handoff。
 *
 * @param entries 全部 catalog 条目
 * @param projectName 当前项目名
 * @param newTaskIds 提示中新识别到的任务编号
 * @param sessionsDir directories.sessions 的相对路径
 * @param prompt 用户提示（用于意图检测）
 * @returns 命中即返回，无候选或无触发条件返回 undefined
 */
export function selectHandoff(
  entries: CatalogEntry[],
  projectName: string,
  newTaskIds: string[],
  sessionsDir: string,
  prompt: string,
): HandoffMatch | undefined {
  const intent = detectContinueIntent(prompt);
  if (!intent.hit && newTaskIds.length === 0) return undefined;

  const prefix = `${sessionsDir}/${projectName}/`;
  const candidates = entries.filter(e =>
    e.kind === "sessions" &&
    e.relPath.startsWith(prefix) &&
    isHandoffFile(e),
  );
  if (candidates.length === 0) return undefined;

  // 对每个候选评估任务命中情况
  const scored = candidates.map(entry => {
    const reasons: string[] = [];
    let contentTaskHit = false;
    let filenameTaskHit = false;
    if (newTaskIds.length > 0) {
      for (const taskId of newTaskIds) {
        // 文件名命中
        if (entry.fileName.includes(taskId)) {
          filenameTaskHit = true;
          reasons.push(`文件名命中任务 ${taskId}`);
        }
        // 内容命中：taskIds 集合（frontmatter + 路径 + 文件名派生）
        if (entry.taskIds.includes(taskId)) {
          contentTaskHit = true;
          reasons.push(`内容命中任务 ${taskId}`);
        }
        // 额外扫描文件正文（成本可控，只在有 taskId 命中意图时扫）
        if (!contentTaskHit && !filenameTaskHit) {
          try {
            const body = readFileSync(entry.absPath, "utf-8");
            if (body.includes(taskId)) {
              contentTaskHit = true;
              reasons.push(`正文命中任务 ${taskId}`);
            }
          } catch {
            /* 忽略读取失败 */
          }
        }
      }
    }
    if (intent.hit) {
      reasons.push(`意图词: ${intent.words.join(", ")}`);
    }
    return { entry, reasons, contentTaskHit, filenameTaskHit };
  });

  // 若只有意图命中（无 taskId），全部候选按 mtime 降序
  // 若有 taskId：content > filename > mtime
  scored.sort((a, b) => {
    const aContent = a.contentTaskHit ? 1 : 0;
    const bContent = b.contentTaskHit ? 1 : 0;
    if (aContent !== bContent) return bContent - aContent;
    const aName = a.filenameTaskHit ? 1 : 0;
    const bName = b.filenameTaskHit ? 1 : 0;
    if (aName !== bName) return bName - aName;
    return b.entry.mtimeMs - a.entry.mtimeMs;
  });

  const top = scored[0];
  if (!top) return undefined;
  // 若 newTaskIds 非空但顶部候选没有任何 taskId 命中，且意图词未触发，跳过
  if (!intent.hit && !top.contentTaskHit && !top.filenameTaskHit) {
    return undefined;
  }
  const taskMatch: HandoffMatch["taskMatch"] =
    top.contentTaskHit ? "content" : top.filenameTaskHit ? "filename" : "none";
  return { entry: top.entry, reasons: top.reasons, taskMatch };
}
