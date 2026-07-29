/**
 * 自定义工具输出截断助手（V3 · ADR-0022）
 *
 * 用途：给用户注册的自定义工具（含未来 MCP 工具）返回值加一层"超限落盘"，
 * 防止长输出撑爆 LLM 上下文。
 *
 * 策略：
 *   - 内容 ≤ 限额  → 原样返回，无副作用
 *   - 内容 > 限额  → 截取 head（复用 pi 内置 `truncateHead`），
 *                    将完整原文写入 os.tmpdir() 下的临时文件，
 *                    在返回内容尾部追加"已截断 + tmp 文件路径 + 使用提示"，
 *                    LLM 可用 read 工具读取完整原文
 *
 * 复用 pi 内置：DEFAULT_MAX_LINES / DEFAULT_MAX_BYTES / truncateHead / formatSize
 *
 * 关于 tmp 文件生命周期：不主动清理，交给 OS 的 tmpdir 生命周期
 * （多数系统重启即清；容器/CI 场景本进程生命周期结束不影响）。
 * 若用户对磁盘敏感，可通过 options.writeOverflowToTmp = false 关闭落盘，
 * 此时截断后仅返回摘要说明，不写文件。
 */

import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  formatSize,
  truncateHead,
  type TruncationOptions,
} from "@earendil-works/pi-coding-agent";

// ── 类型 ───────────────────────────────────────────────────────────────────

export interface TruncateToolOutputOptions extends TruncationOptions {
  /**
   * 用于生成 tmp 文件名前缀，帮助排查（例如 "my-tool"）。
   * 默认 "omt-tool-output"。
   */
  toolName?: string;
  /**
   * 是否把超限的完整原文写入 tmp 文件（默认 true）。
   * 关闭时截断后不落盘，仅在摘要里提示已被截断。
   */
  writeOverflowToTmp?: boolean;
}

export interface TruncateToolOutputResult {
  /** 面向 LLM 的最终输出（未超限时 = 原样；超限时 = 截断内容 + 摘要说明） */
  content: string;
  /** 是否发生了截断 */
  truncated: boolean;
  /** 触发截断的原因：null / "lines" / "bytes" */
  truncatedBy: "lines" | "bytes" | null;
  /** 超限时写入的 tmp 文件路径（未超限或 writeOverflowToTmp=false 时为 undefined） */
  overflowPath?: string;
  /** 原始内容的总行数（诊断用） */
  totalLines: number;
  /** 原始内容的总字节数（诊断用） */
  totalBytes: number;
}

// ── 实现 ───────────────────────────────────────────────────────────────────

/**
 * 对工具输出执行"超限落盘"截断。
 *
 * @param content    工具原始输出（字符串）
 * @param options    截断上限 + tmp 文件行为
 * @returns          { content, truncated, overflowPath, ... }
 */
export function truncateToolOutput(
  content: string,
  options: TruncateToolOutputOptions = {},
): TruncateToolOutputResult {
  const maxLines = options.maxLines ?? DEFAULT_MAX_LINES;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const writeOverflowToTmp = options.writeOverflowToTmp ?? true;

  const truncation = truncateHead(content, { maxLines, maxBytes });

  if (!truncation.truncated) {
    return {
      content,
      truncated: false,
      truncatedBy: null,
      totalLines: truncation.totalLines,
      totalBytes: truncation.totalBytes,
    };
  }

  // 尝试落盘
  let overflowPath: string | undefined;
  if (writeOverflowToTmp) {
    try {
      const prefix = options.toolName ? sanitizeName(options.toolName) : "omt-tool-output";
      const suffix = randomBytes(4).toString("hex");
      const path = join(tmpdir(), `${prefix}-${suffix}.txt`);
      writeFileSync(path, content, "utf8");
      overflowPath = path;
    } catch {
      // 落盘失败不阻塞主流程；LLM 收到的仍然是截断后的内容
      overflowPath = undefined;
    }
  }

  const summary = buildSummary(
    truncation.totalLines,
    truncation.totalBytes,
    truncation.truncatedBy,
    truncation.maxLines,
    truncation.maxBytes,
    overflowPath,
  );
  return {
    content: `${truncation.content}\n\n${summary}`,
    truncated: true,
    truncatedBy: truncation.truncatedBy,
    overflowPath,
    totalLines: truncation.totalLines,
    totalBytes: truncation.totalBytes,
  };
}

// ── 辅助 ───────────────────────────────────────────────────────────────────

function sanitizeName(name: string): string {
  // 只保留 [a-zA-Z0-9_-]，避免 tmp 文件名注入
  return name.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40) || "omt-tool-output";
}

function buildSummary(
  totalLines: number,
  totalBytes: number,
  truncatedBy: "lines" | "bytes" | null,
  maxLines: number,
  maxBytes: number,
  overflowPath: string | undefined,
): string {
  const reason =
    truncatedBy === "lines"
      ? `exceeded ${maxLines} lines`
      : truncatedBy === "bytes"
        ? `exceeded ${formatSize(maxBytes)}`
        : "exceeded limits";
  const stats = `[truncated · ${reason} · total ${totalLines} lines / ${formatSize(totalBytes)}]`;
  if (overflowPath) {
    return `${stats}\nFull output written to: ${overflowPath}\nUse the read tool on this path to see the rest.`;
  }
  return `${stats}\n(Full output not persisted; enable writeOverflowToTmp to save it.)`;
}
