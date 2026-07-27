/**
 * SummaryPanel — 操作摘要面板组件
 *
 * 在 Pi TUI 编辑区上方渲染实时操作摘要：
 * - 已完成任务压缩为计数行
 * - 当前进行中的 tool call 显示详情
 * - 连续同类 tool 合并显示（Verb Grouping）
 * - 同文件 Edit 合并 Diffstat
 * - Agent 结束时显示最终摘要
 *
 * 设计参考：docs/decisions/2026-07-25-pi-tui-summary-panel.md
 */

import { matchesKey, Key, truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";
import { currentTheme } from "../../theme/index.js";

// ── 类型定义 ───────────────────────────────────────────────────────────────

export type ToolCallStatus = "running" | "done" | "error";

export interface DiffStat {
  added: number;
  removed: number;
}

export interface ToolCallRecord {
  toolName: string;
  args: Record<string, unknown>;
  startTime: number;
  endTime?: number;
  status: ToolCallStatus;
  summary?: string;
  /** 针对 edit/write 工具，提取的文件路径 */
  filePath?: string;
  /** 针对 edit 工具，diff 统计 */
  diffStat?: DiffStat;
}

export type AgentPhase = "idle" | "running" | "done";

export interface SummaryPanelState {
  phase: AgentPhase;
  records: ToolCallRecord[];
  completedCount: number;
  /** 去重后的修改文件列表 */
  modifiedFiles: Map<string, DiffStat>;
}

// ── 工具函数 ───────────────────────────────────────────────────────────────

/** 判断是否是"可读类"工具（连续出现时可合并） */
const READ_LIKE_TOOLS = new Set([
  "read", "search", "batch_search", "list", "ls", "grep", "find",
  "get_sub_domains", "extract",
]);

function isReadLike(toolName: string): boolean {
  return READ_LIKE_TOOLS.has(toolName);
}

/** 从 args 中提取简洁摘要 */
export function summarizeArgs(toolName: string, args: Record<string, unknown>): string {
  switch (toolName) {
    case "read":
      return typeof args.path === "string" ? args.path : "";
    case "edit":
    case "write":
      return typeof args.path === "string" ? args.path : "";
    case "bash":
      return typeof args.command === "string"
        ? args.command.slice(0, 120)
        : "";
    case "search":
      return typeof args.query === "string" ? args.query.slice(0, 80) : "";
    case "batch_search":
      return "批量搜索";
    case "extract":
      return typeof args.url === "string" ? args.url.slice(0, 60) : "";
    case "ls":
      return typeof args.path === "string" ? args.path : ".";
    case "grep":
      return typeof args.query === "string" ? args.query : "";
    case "find":
      return typeof args.pattern === "string" ? args.pattern : "";
    default:
      return "";
  }
}

/** 从 tool result 提取 diff stat */
function extractDiffStat(_toolName: string, result?: unknown): DiffStat | undefined {
  if (!result || typeof result !== "object") return undefined;

  const r = result as Record<string, unknown>;

  // 内置 edit 工具的 details
  const details = r.details as Record<string, unknown> | undefined;
  if (details) {
    if (typeof details.added === "number" && typeof details.removed === "number") {
      return { added: details.added as number, removed: details.removed as number };
    }
  }

  // 从 content 中正则提取 +N/-M 模式
  const content = r.content;
  if (Array.isArray(content)) {
    for (const item of content) {
      if (typeof item === "object" && item !== null) {
        const text = (item as Record<string, unknown>).text;
        if (typeof text === "string") {
          const match = text.match(/\+\s*(\d+)\s*\/\s*-\s*(\d+)/);
          if (match) {
            return { added: Number(match[1]), removed: Number(match[2]) };
          }
        }
      }
    }
  }

  return undefined;
}

/** 从 tool result 和 args 提取文件路径 */
function extractFilePath(
  _toolName: string,
  args: Record<string, unknown>,
  result?: unknown,
): string | undefined {
  if (typeof args.path === "string") return args.path;

  if (!result || typeof result !== "object") return undefined;
  const r = result as Record<string, unknown>;
  const details = r.details as Record<string, unknown> | undefined;
  if (details && typeof details.path === "string") return details.path;

  return undefined;
}

// ── 分组工具调用记录 ───────────────────────────────────────────────────────

interface GroupedLine {
  type: "read-like" | "edit" | "single";
  count: number;
  toolName: string;
  summary: string;
  status: ToolCallStatus;
  filePath?: string;
  diffStat?: DiffStat;
}

/** 将原始记录压缩为显示行 */
function groupRecords(records: ToolCallRecord[]): GroupedLine[] {
  const lines: GroupedLine[] = [];
  let i = 0;

  while (i < records.length) {
    const record = records[i]!;

    if (isReadLike(record.toolName)) {
      // 合并连续 read-like 工具
      let count = 1;
      while (i + count < records.length && isReadLike(records[i + count]!.toolName)) {
        count++;
      }

      const status = record.status;

      // 聚合所有文件路径做摘要
      const paths = records
        .slice(i, i + count)
        .map((r) => summarizeArgs(r.toolName, r.args))
        .filter(Boolean);
      const summary = paths.length > 0 ? `×${count} 文件` : `×${count}`;

      lines.push({
        type: "read-like",
        count,
        toolName: record.toolName,
        summary,
        status,
      });

      i += count;
    } else if (record.toolName === "edit" || record.toolName === "write") {
      // 合并对同一文件的连续编辑
      const filePath = record.filePath ?? summarizeArgs(record.toolName, record.args);
      let count = 1;
      let totalAdded = record.diffStat?.added ?? 0;
      let totalRemoved = record.diffStat?.removed ?? 0;

      while (
        i + count < records.length &&
        (records[i + count]!.toolName === "edit" || records[i + count]!.toolName === "write")
      ) {
        const next = records[i + count]!;
        const nextFile = next.filePath ?? summarizeArgs(next.toolName, next.args);
        if (nextFile === filePath) {
          totalAdded += next.diffStat?.added ?? 0;
          totalRemoved += next.diffStat?.removed ?? 0;
          count++;
        } else {
          break;
        }
      }

      const status = record.status;
      const diffPart =
        totalAdded > 0 || totalRemoved > 0
          ? ` +${totalAdded}/-${totalRemoved}`
          : "";

      lines.push({
        type: "edit",
        count,
        toolName: "edit",
        summary: filePath + diffPart,
        status,
        filePath,
        diffStat: { added: totalAdded, removed: totalRemoved },
      });

      i += count;
    } else {
      // 单个工具
      const summary = summarizeArgs(record.toolName, record.args);
      lines.push({
        type: "single",
        count: 1,
        toolName: record.toolName,
        summary,
        status: record.status,
      });

      i++;
    }
  }

  return lines;
}

// ── 状态指示器图标 ──────────────────────────────────────────────────────────

function statusIcon(status: ToolCallStatus): string {
  switch (status) {
    case "running":
      return currentTheme.fg("textDim", "○");
    case "done":
      return currentTheme.fg("success", "✓");
    case "error":
      return currentTheme.fg("error", "✗");
  }
}

// ── SummaryPanel 组件 ──────────────────────────────────────────────────────

export class SummaryPanelComponent implements Component {
  private state: SummaryPanelState;
  private renderCache: { width: number; lines: string[] } | undefined;
  /** 状态变更回调，通知外部（如 WorkingIndicator）状态已更新 */
  private onChange: (() => void) | undefined;

  constructor(onChange?: () => void) {
    this.state = {
      phase: "idle",
      records: [],
      completedCount: 0,
      modifiedFiles: new Map(),
    };
    this.onChange = onChange;
  }

  /** 重置面板（agent_start 时调用） */
  reset(): void {
    this.state = {
      phase: "idle",
      records: [],
      completedCount: 0,
      modifiedFiles: new Map(),
    };
    this.renderCache = undefined;
    this.notifyChange();
  }

  /** tool 开始执行 */
  startTool(toolName: string, args: Record<string, unknown>): void {
    this.state.phase = "running";
    this.state.records.push({
      toolName,
      args,
      startTime: Date.now(),
      status: "running",
      summary: summarizeArgs(toolName, args),
    });
    this.renderCache = undefined;
    this.notifyChange();
  }

  /** tool 执行结束 */
  endTool(
    toolName: string,
    args: Record<string, unknown>,
    result?: unknown,
    isError?: boolean,
  ): void {
    // 找到最后一个匹配的 running 记录
    const record = this.state.records
      .slice()
      .reverse()
      .find((r) => r.toolName === toolName && r.status === "running");

    if (record) {
      record.status = isError ? "error" : "done";
      record.endTime = Date.now();
      record.diffStat = extractDiffStat(toolName, result);
      record.filePath = extractFilePath(toolName, args, result);

      this.state.completedCount++;

      // 记录文件修改
      if (record.filePath) {
        const existing = this.state.modifiedFiles.get(record.filePath);
        if (existing && record.diffStat) {
          existing.added += record.diffStat.added;
          existing.removed += record.diffStat.removed;
        } else if (record.diffStat) {
          this.state.modifiedFiles.set(record.filePath, { ...record.diffStat });
        } else {
          this.state.modifiedFiles.set(record.filePath, { added: 0, removed: 0 });
        }
      }
    }

    this.renderCache = undefined;
    this.notifyChange();
  }

  /** Agent 结束，生成最终摘要 */
  finishAgent(): void {
    this.state.phase = "done";
    this.renderCache = undefined;
    this.notifyChange();
  }

  /** 获取统一的工具调用记录（用于 overlay 面板） */
  getRecords(): ToolCallRecord[] {
    return this.state.records;
  }

  /** 获取当前完整状态快照 */
  getState(): SummaryPanelState {
    return this.state;
  }

  /** 生成状态行列表，供 WorkingIndicatorComponent 显示子任务摘要 */
  getStatusLines(): string[] {
    const lines: string[] = [];
    const { records, completedCount } = this.state;

    if (completedCount > 0) {
      const grouped = groupRecords(records.filter((r) => r.status !== "running"));
      const recent = grouped.slice(-2);
      for (const gl of recent) {
        const icon = gl.status === "done" ? "✓" : gl.status === "error" ? "✗" : "○";
        let line = `${icon} ${gl.toolName}`;
        if (gl.count > 1) line += ` ×${gl.count}`;
        if (gl.summary) line += ` ${gl.summary}`;
        lines.push(line);
      }
    }

    // 当前进行中的工具
    const running = this.getCurrentRunning();
    if (running) {
      const summary = summarizeArgs(running.toolName, running.args);
      let line = `▶ ${running.toolName}`;
      if (summary) line += ` ${summary}`;
      lines.push(line);
    }

    return lines;
  }

  /** 通知外部状态已变更 */
  private notifyChange(): void {
    this.onChange?.();
  }

  /** 获取当前进行中的工具 */
  getCurrentRunning(): ToolCallRecord | undefined {
    return this.state.records.find((r) => r.status === "running");
  }

  invalidate(): void {
    this.renderCache = undefined;
  }

  render(width: number): string[] {
    const safeWidth = Math.max(1, width);
    if (this.renderCache?.width === safeWidth) {
      return this.renderCache.lines;
    }

    const lines: string[] = [];
    const { phase, records, completedCount, modifiedFiles } = this.state;

    if (phase === "idle") {
      lines.push("");
      this.renderCache = { width: safeWidth, lines };
      return lines;
    }

    if (phase === "done") {
      // Agent 结束 — 最终摘要
      const fileCount = modifiedFiles.size;
      const toolCount = records.length;

      let summary = currentTheme.fg("success", "✓") + " 完成";
      if (fileCount > 0) {
        summary += ` · ${currentTheme.boldFg("text", String(fileCount))} 文件修改`;
      }
      summary += ` · ${currentTheme.boldFg("text", String(toolCount))} 次操作`;

      // 详细信息：修改的文件列表
      const fileLines: string[] = [];
      if (fileCount > 0 && fileCount <= 5) {
        for (const [filePath, diff] of modifiedFiles) {
          const diffStr =
            diff.added > 0 || diff.removed > 0
              ? ` ${currentTheme.fg("success", `+${diff.added}`)} ${currentTheme.fg("error", `-${diff.removed}`)}`
              : "";
          fileLines.push(
            truncateToWidth(
              `  ${currentTheme.fg("textDim", "·")} ${currentTheme.fg("text", filePath)}${diffStr}`,
              safeWidth,
              "…",
            ),
          );
        }
      } else if (fileCount > 5) {
        fileLines.push(
          `  ${currentTheme.fg("textDim", `· ${fileCount} 个文件被修改`)}`,
        );
      }

      const separator = currentTheme.fg("border", "─".repeat(Math.min(safeWidth, 40)));
      lines.push(separator);
      lines.push(summary);
      lines.push(...fileLines);
      lines.push(separator);

      this.renderCache = { width: safeWidth, lines };
      return lines;
    }

    // running 阶段 — 实时更新
    if (completedCount > 0) {
      const grouped = groupRecords(records.filter((r) => r.status !== "running"));
      const countLine = currentTheme.fg("success", "✓") + ` ${completedCount} 完成`;
      lines.push(countLine);

      // 显示已完成的分组摘要（最多 3 行）
      const displayLines = grouped.slice(-3);
      for (const gl of displayLines) {
        let line = `  ${statusIcon(gl.status)} ${currentTheme.boldFg("roleTool", gl.toolName)}`;
        if (gl.count > 1) {
          line += ` ×${gl.count}`;
        }
        if (gl.summary) {
          line += ` ${currentTheme.fg("textDim", gl.summary)}`;
        }
        lines.push(truncateToWidth(line, safeWidth, "…"));
      }
    }

    // 当前进行中的工具
    const running = this.getCurrentRunning();
    if (running) {
      const summary = summarizeArgs(running.toolName, running.args);
      let line = `  ${currentTheme.fg("textDim", "▶")} ${currentTheme.boldFg("roleTool", running.toolName)}`;
      if (summary) {
        line += ` ${currentTheme.fg("textDim", summary)}`;
      }
      lines.push(truncateToWidth(line, safeWidth, "…"));
    }

    if (lines.length === 0) {
      lines.push("");
    }

    this.renderCache = { width: safeWidth, lines };
    return lines;
  }
}

// ── Overlay 面板（完整历史） ────────────────────────────────────────────────

export class SummaryOverlayComponent implements Component {
  private records: ToolCallRecord[];
  private renderCache: { width: number; lines: string[] } | undefined;
  private onClose: (() => void) | undefined;

  constructor(records: ToolCallRecord[], onClose?: () => void) {
    this.records = records;
    this.onClose = onClose;
  }

  handleInput(data: string): void {
    if (matchesKey(data, Key.escape) || matchesKey(data, "q")) {
      this.onClose?.();
    }
  }

  setRecords(records: ToolCallRecord[]): void {
    this.records = records;
    this.renderCache = undefined;
  }

  invalidate(): void {
    this.renderCache = undefined;
  }

  render(width: number): string[] {
    const safeWidth = Math.max(1, width);
    if (this.renderCache?.width === safeWidth) {
      return this.renderCache.lines;
    }

    const lines: string[] = [];

    // 标题
    const title = currentTheme.boldFg("primary", " 操作历史 ");
    const titleWidth = visibleWidth(title);
    const sep = currentTheme.fg("border", "─".repeat(Math.min(safeWidth - titleWidth, 60)));
    lines.push(` ${title}${sep}`);
    lines.push("");

    if (this.records.length === 0) {
      lines.push(` ${currentTheme.fg("textDim", "暂无操作记录")}`);
      this.renderCache = { width: safeWidth, lines };
      return lines;
    }

    // 按分组显示
    const grouped = groupRecords(this.records);

    for (const gl of grouped) {
      const icon = statusIcon(gl.status);
      const name = currentTheme.boldFg("roleTool", gl.toolName);
      const count = gl.count > 1 ? ` ×${gl.count}` : "";
      const summary = gl.summary ? ` ${currentTheme.fg("textDim", gl.summary)}` : "";

      let line = ` ${icon} ${name}${count}${summary}`;
      lines.push(truncateToWidth(line, safeWidth, "…"));
    }

    // 底部统计
    lines.push("");
    const doneCount = this.records.filter((r) => r.status === "done").length;
    const errorCount = this.records.filter((r) => r.status === "error").length;
    const totalCount = this.records.length;

    let stats = currentTheme.fg("textDim", ` 总计 ${totalCount} 次操作`);
    if (doneCount > 0) stats += ` · ${currentTheme.fg("success", `${doneCount} 成功`)}`;
    if (errorCount > 0) stats += ` · ${currentTheme.fg("error", `${errorCount} 失败`)}`;
    lines.push(stats);

    // 按键提示
    lines.push("");
    lines.push(` ${currentTheme.fg("textMuted", "按 Esc 关闭")}`);

    this.renderCache = { width: safeWidth, lines };
    return lines;
  }
}