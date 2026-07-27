/**
 * Diff 渲染器（Unified 布局）
 *
 * 为 edit/write 工具结果提供彩色 unified diff 显示。
 * 借鉴 pi-tool-display 的 diff-renderer.ts 核心算法，简化为仅 unified 布局。
 */

import { Text } from "@earendil-works/pi-tui";
import { currentTheme, type ColorToken } from "../theme/index.js";
import type { ToolRenderConfig } from "./types.js";
import { pluralize, sanitizeAnsiForThemedOutput } from "./render-utils.js";

// ── 类型定义 ───────────────────────────────────────────────────────────────

export type DiffLineKind = "add" | "remove" | "context";

export interface DiffLine {
  kind: DiffLineKind;
  oldLineNumber: number | null;
  newLineNumber: number | null;
  content: string;
}

export interface DiffStats {
  added: number;
  removed: number;
  context: number;
}

export interface ParsedDiff {
  lines: DiffLine[];
  stats: DiffStats;
}

// ── Diff 解析 ──────────────────────────────────────────────────────────────

/** Pi canonical diff 格式：+  12|content 或 -  12|content */
const CANONICAL_LINE_PATTERN = /^([+ \-])(\s*\d+)\|(.*)$/;
/** 标准 hunk header */
const HUNK_HEADER_PATTERN = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@(.*)$/;

/**
 * 解析 diff 文本为结构化数据
 */
export function parseDiff(diffText: string): ParsedDiff {
  const stats: DiffStats = { added: 0, removed: 0, context: 0 };
  const lines: DiffLine[] = [];

  if (!diffText.trim()) return { lines, stats };

  let oldCursor: number | null = null;
  let newCursor: number | null = null;

  for (const rawLine of diffText.replace(/\r/g, "").split("\n")) {
    // 跳过 meta 行
    if (
      rawLine.startsWith("diff --git") ||
      rawLine.startsWith("index ") ||
      rawLine.startsWith("--- ") ||
      rawLine.startsWith("+++ ") ||
      rawLine.startsWith("new file") ||
      rawLine.startsWith("deleted file")
    ) {
      continue;
    }

    // Hunk header — 重置行号游标
    const hunkMatch = rawLine.match(HUNK_HEADER_PATTERN);
    if (hunkMatch) {
      oldCursor = Number.parseInt(hunkMatch[1]!, 10);
      newCursor = Number.parseInt(hunkMatch[3]!, 10);
      continue;
    }

    // Pi canonical 格式
    const canonical = rawLine.match(CANONICAL_LINE_PATTERN);
    if (canonical) {
      const prefix = canonical[1]!;
      const lineNum = Number.parseInt(canonical[2]!.trim(), 10);
      const content = canonical[3]!;

      if (prefix === "+") {
        stats.added++;
        lines.push({ kind: "add", oldLineNumber: null, newLineNumber: lineNum, content });
        if (newCursor !== null) newCursor++;
      } else if (prefix === "-") {
        stats.removed++;
        lines.push({ kind: "remove", oldLineNumber: lineNum, newLineNumber: null, content });
        if (oldCursor !== null) oldCursor++;
      } else {
        stats.context++;
        lines.push({ kind: "context", oldLineNumber: lineNum, newLineNumber: lineNum, content });
        if (oldCursor !== null) oldCursor++;
        if (newCursor !== null) newCursor++;
      }
      continue;
    }

    // 标准 unified diff 格式
    if (rawLine.startsWith("-") && !rawLine.startsWith("---")) {
      stats.removed++;
      lines.push({
        kind: "remove",
        oldLineNumber: oldCursor,
        newLineNumber: null,
        content: rawLine.slice(1),
      });
      if (oldCursor !== null) oldCursor++;
      continue;
    }
    if (rawLine.startsWith("+") && !rawLine.startsWith("+++")) {
      stats.added++;
      lines.push({
        kind: "add",
        oldLineNumber: null,
        newLineNumber: newCursor,
        content: rawLine.slice(1),
      });
      if (newCursor !== null) newCursor++;
      continue;
    }
    if (rawLine.startsWith(" ")) {
      stats.context++;
      lines.push({
        kind: "context",
        oldLineNumber: oldCursor,
        newLineNumber: newCursor,
        content: rawLine.slice(1),
      });
      if (oldCursor !== null) oldCursor++;
      if (newCursor !== null) newCursor++;
      continue;
    }
  }

  return { lines, stats };
}

// ── Inline Diff（行内差异高亮） ─────────────────────────────────────────

interface DiffSpan {
  start: number;
  end: number;
}

/**
 * Token 化文本用于行内 diff 比较
 */
function tokenize(text: string): string[] {
  const tokens: string[] = [];
  const pattern = /(\s+|[A-Za-z0-9_]+|[^A-Za-z0-9_\s])/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match[0]) tokens.push(match[0]);
  }
  return tokens;
}

/**
 * 计算两行之间的行内差异 span
 * 使用 LCS 算法找公共子序列，标记差异部分
 */
export function computeInlineDiffSpans(
  leftLine: string,
  rightLine: string,
): { left: DiffSpan[]; right: DiffSpan[] } {
  if (leftLine === rightLine) return { left: [], right: [] };
  // 行太长不做行内 diff
  if (leftLine.length > 500 || rightLine.length > 500) return { left: [], right: [] };

  const leftTokens = tokenize(leftLine);
  const rightTokens = tokenize(rightLine);
  if (leftTokens.length === 0 || rightTokens.length === 0) {
    return { left: [], right: [] };
  }

  // LCS 表
  const m = leftTokens.length;
  const n = rightTokens.length;
  const table: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0) as number[]);

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (leftTokens[i - 1] === rightTokens[j - 1]) {
        table[i]![j] = (table[i - 1]?.[j - 1] ?? 0) + 1;
      } else {
        table[i]![j] = Math.max(table[i - 1]?.[j] ?? 0, table[i]?.[j - 1] ?? 0);
      }
    }
  }

  // 回溯找差异 token
  const changedLeft = new Set<number>();
  const changedRight = new Set<number>();
  let li = m, ri = n;
  while (li > 0 && ri > 0) {
    if (leftTokens[li - 1] === rightTokens[ri - 1]) {
      li--; ri--;
    } else if ((table[li - 1]?.[ri] ?? 0) >= (table[li]?.[ri - 1] ?? 0)) {
      changedLeft.add(li - 1);
      li--;
    } else {
      changedRight.add(ri - 1);
      ri--;
    }
  }
  while (li > 0) { changedLeft.add(li - 1); li--; }
  while (ri > 0) { changedRight.add(ri - 1); ri--; }

  // 将 token index 转为字符 span
  const toSpans = (tokens: string[], changed: Set<number>): DiffSpan[] => {
    const spans: DiffSpan[] = [];
    let pos = 0;
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!;
      if (changed.has(i)) {
        // 合并相邻 span
        if (spans.length > 0 && spans[spans.length - 1]!.end === pos) {
          spans[spans.length - 1]!.end = pos + token.length;
        } else {
          spans.push({ start: pos, end: pos + token.length });
        }
      }
      pos += token.length;
    }
    return spans;
  };

  return {
    left: toSpans(leftTokens, changedLeft),
    right: toSpans(rightTokens, changedRight),
  };
}

// ── Unified Diff 渲染 ──────────────────────────────────────────────────────

/**
 * 对文本应用 inline diff 高亮 span
 */
function applyInlineHighlight(
  text: string,
  spans: DiffSpan[],
  highlightColor: ColorToken,
): string {
  if (spans.length === 0) return text;

  let result = "";
  let lastEnd = 0;
  for (const span of spans) {
    // span 之前的普通文本
    result += text.slice(lastEnd, span.start);
    // span 内的高亮文本
    const highlighted = text.slice(span.start, span.end);
    result += currentTheme.boldFg(highlightColor, highlighted);
    lastEnd = span.end;
  }
  result += text.slice(lastEnd);
  return result;
}

/**
 * 渲染 unified diff 为带颜色的文本行
 */
export function renderUnifiedDiff(
  diffText: string,
  filePath: string | undefined,
  config: ToolRenderConfig,
  options: { expanded?: boolean },
): Text {
  const parsed = parseDiff(diffText);
  const { lines: diffLines, stats } = parsed;

  if (diffLines.length === 0) {
    return new Text(currentTheme.fg("textMuted", "↳ (no changes)"), 0, 0);
  }

  const outputLines: string[] = [];

  // Header: 文件路径 + 统计
  const header = formatDiffHeader(filePath, stats);
  outputLines.push(header);

  // 计算行号宽度
  const maxLineNum = diffLines.reduce((max, line) => {
    return Math.max(max, line.oldLineNumber ?? 0, line.newLineNumber ?? 0);
  }, 0);
  const lineNumWidth = Math.max(2, String(maxLineNum).length);

  // 预计算行内 diff（只对相邻的 remove+add 对计算）
  const inlineHighlights = buildInlineHighlights(diffLines);

  // 渲染行数限制
  const maxRenderedLines = options.expanded ? diffLines.length : config.diffCollapsedLines;

  for (let i = 0; i < Math.min(diffLines.length, maxRenderedLines); i++) {
    const line = diffLines[i]!;
    const content = sanitizeAnsiForThemedOutput(line.content);
    const highlight = inlineHighlights.get(i);

    switch (line.kind) {
      case "add": {
        const num = formatLineNum(line.newLineNumber, lineNumWidth);
        const text = highlight
          ? applyInlineHighlight(content, highlight, "success")
          : content;
        outputLines.push(
          currentTheme.fg("textMuted", num) + currentTheme.fg("success", "+") + " " +
          currentTheme.fg("success", text),
        );
        break;
      }
      case "remove": {
        const num = formatLineNum(line.oldLineNumber, lineNumWidth);
        const text = highlight
          ? applyInlineHighlight(content, highlight, "error")
          : content;
        outputLines.push(
          currentTheme.fg("textMuted", num) + currentTheme.fg("error", "-") + " " +
          currentTheme.fg("error", text),
        );
        break;
      }
      case "context": {
        const num = formatLineNum(line.oldLineNumber, lineNumWidth);
        outputLines.push(
          currentTheme.fg("textMuted", num) + " " + " " +
          currentTheme.fg("textDim", content),
        );
        break;
      }
    }
  }

  // 折叠提示
  const remaining = diffLines.length - maxRenderedLines;
  if (remaining > 0) {
    const hint = options.expanded ? "" : " • Ctrl+O to expand";
    outputLines.push(
      currentTheme.fg("textMuted", `... (${remaining} more ${pluralize(remaining, "line")}${hint})`),
    );
  }

  return new Text(outputLines.join("\n"), 0, 0);
}

// ── 辅助函数 ───────────────────────────────────────────────────────────────

function formatDiffHeader(filePath: string | undefined, stats: DiffStats): string {
  const parts: string[] = [];
  if (filePath) {
    parts.push(currentTheme.boldFg("text", filePath));
  }
  const statParts: string[] = [];
  if (stats.added > 0) statParts.push(currentTheme.fg("success", `+${stats.added}`));
  if (stats.removed > 0) statParts.push(currentTheme.fg("error", `-${stats.removed}`));
  if (statParts.length > 0) {
    parts.push(statParts.join(" "));
  }
  return parts.join(" ");
}

function formatLineNum(num: number | null, width: number): string {
  if (num === null) return " ".repeat(width);
  return String(num).padStart(width, " ");
}

/**
 * 预计算相邻 remove+add 对的行内差异 span
 */
function buildInlineHighlights(diffLines: DiffLine[]): Map<number, DiffSpan[]> {
  const highlights = new Map<number, DiffSpan[]>();

  let i = 0;
  while (i < diffLines.length) {
    // 收集连续 remove
    const removeStart = i;
    while (i < diffLines.length && diffLines[i]!.kind === "remove") i++;
    const removeEnd = i;

    // 收集紧随的连续 add
    const addStart = i;
    while (i < diffLines.length && diffLines[i]!.kind === "add") i++;
    const addEnd = i;

    // 对配对的行计算 inline diff
    const removeCount = removeEnd - removeStart;
    const addCount = addEnd - addStart;
    const pairCount = Math.min(removeCount, addCount);

    for (let p = 0; p < pairCount; p++) {
      const removeIdx = removeStart + p;
      const addIdx = addStart + p;
      const removeLine = diffLines[removeIdx]!.content;
      const addLine = diffLines[addIdx]!.content;

      const spans = computeInlineDiffSpans(removeLine, addLine);
      if (spans.left.length > 0) highlights.set(removeIdx, spans.left);
      if (spans.right.length > 0) highlights.set(addIdx, spans.right);
    }

    // 如果没有 remove/add 对，跳过 context 行
    if (removeCount === 0 && addCount === 0) {
      i++;
    }
  }

  return highlights;
}
