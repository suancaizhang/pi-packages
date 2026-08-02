/**
 * SummaryPanel 数据模型 — 纯数据 + 聚合逻辑（可独立单测）
 *
 * 从 summary-panel.ts 中拆出：
 * - 类型定义（ToolCallRecord、SummaryPanelState 等）
 * - 纯函数（summarizeArgs、extractDiffStat、extractFilePath、groupRecords）
 */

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
  /** Agent 完成时间戳（用于折叠摘要的 3 秒窗口） */
  doneAt?: number;
}

// ── 分组输出行类型 ──────────────────────────────────────────────────────────

export interface GroupedLine {
  type: "read-like" | "edit" | "single";
  count: number;
  toolName: string;
  summary: string;
  status: ToolCallStatus;
  filePath?: string;
  diffStat?: DiffStat;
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
export function extractDiffStat(_toolName: string, result?: unknown): DiffStat | undefined {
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
export function extractFilePath(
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

/** 将原始记录压缩为显示行 */
export function groupRecords(records: ToolCallRecord[]): GroupedLine[] {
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
