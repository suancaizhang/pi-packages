/**
 * oh-my-hashline — hash 工具 v2
 *
 * - 完整 hash：SHA-256 hex（用于内部比对）
 * - 短 tag：4 字符大写 hex（模型面向的 section header）
 * - 文本归一化：统一换行符、去 BOM、去行尾空白
 */

import { createHash } from "node:crypto";

/**
 * 计算内容完整 hash（SHA-256 hex，64 字符）
 */
export function hashContent(content: string): string {
  return createHash("sha256")
    .update(content, "utf-8")
    .digest("hex");
}

/**
 * 计算短 tag（4 字符大写 hex）
 * 借鉴 omp：模型面向的 tag 只需要 4 hex 就够区分（65536 种组合）
 * 实际碰撞概率在单 session 内可忽略
 */
export function computeTag(content: string): string {
  const full = hashContent(normalizeForHash(content));
  return full.slice(0, 4).toUpperCase();
}

/**
 * 计算整文件 hash（归一化后）
 */
export function hashFile(content: string): string {
  return hashContent(normalizeForHash(content));
}

/**
 * 计算旧格式 chunk hash（兼容 v1：SHA-256 前 16 字节 hex，32 字符）
 */
export function hashChunk(content: string): string {
  return createHash("sha256")
    .update(content, "utf-8")
    .digest("hex")
    .slice(0, 32);
}

// ── 文本归一化（借鉴 omp normalize.ts） ─────────────────────────────────────

/** BOM 字符 */
const BOM = "\uFEFF";

/** 检测换行符类型 */
export type LineEnding = "lf" | "crlf" | "cr";

export function detectLineEnding(content: string): LineEnding {
  const crlfCount = (content.match(/\r\n/g) ?? []).length;
  const crCount = (content.match(/\r(?!\n)/g) ?? []).length;
  const lfCount = (content.match(/(?<!\r)\n/g) ?? []).length;

  if (crlfCount >= lfCount && crlfCount >= crCount) return "crlf";
  if (crCount > lfCount) return "cr";
  return "lf";
}

/** 去 BOM */
export function stripBom(content: string): string {
  return content.startsWith(BOM) ? content.slice(1) : content;
}

/** 归一化为 LF */
export function normalizeToLF(content: string): string {
  return content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

/** 还原换行符 */
export function restoreLineEndings(content: string, ending: LineEnding): string {
  if (ending === "lf") return content;
  if (ending === "crlf") return content.replace(/\n/g, "\r\n");
  return content.replace(/\n/g, "\r");
}

/**
 * 归一化用于 hash 计算：
 * - 去 BOM
 * - 统一为 LF
 * - 去每行行尾空白（空格、tab、CR）
 * - 去文件末尾多余空行（保留最后一个 \n）
 */
export function normalizeForHash(content: string): string {
  let normalized = stripBom(content);
  normalized = normalizeToLF(normalized);
  // 去每行行尾空白
  normalized = normalized.replace(/[ \t\r]+$/gm, "");
  // 去末尾多余空行，但保留一个 trailing newline
  normalized = normalized.replace(/\n+$/, "\n");
  return normalized;
}

/**
 * 归一化用于编辑操作（保留语义不变）：
 * - 去 BOM
 * - 统一为 LF（内部处理后再还原）
 */
export function normalizeForEdit(content: string): { normalized: string; lineEnding: LineEnding; hasBom: boolean } {
  const hasBom = content.startsWith(BOM);
  const stripped = hasBom ? content.slice(1) : content;
  const lineEnding = detectLineEnding(stripped);
  const normalized = normalizeToLF(stripped);
  return { normalized, lineEnding, hasBom };
}

/**
 * 还原编辑后的内容
 */
export function denormalize(content: string, lineEnding: LineEnding, hasBom: boolean): string {
  let result = restoreLineEndings(content, lineEnding);
  if (hasBom) result = BOM + result;
  return result;
}
