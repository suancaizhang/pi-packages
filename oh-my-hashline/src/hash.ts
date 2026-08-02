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

// ── 逐行 context hash（借鉴 pi-hashline-edit）────────────────────────

/**
 * 归一化单行作为 hash 输入：去除 CR + 行尾空白。
 * 与 normalizeForHash 保持一致（同一行内容的 tag hash 与 per-line hash 使用相同归一化）。
 */
function normalizeLine(line: string): string {
  return line.replace(/\r/g, "").replace(/[ \t]+$/, "");
}

/**
 * 基于 prev + curr + next 上下文计算行 hash（6 hex 字符）。
 *
 * 关键性质（借鉴 pi-hashline-edit）：
 * - 相同内容的行在不同上下文得到不同 hash → 可唳别同内容行重复
 * - 编辑第 N 行只会失效 N-1 / N / N+1 三个行的 hash → 远处修改不影响
 * - 行头/行尾 prev/next 用 "" 充当边界
 *
 * 使用 SHA-256 而非 xxHash：
 * - 无新依赖（现有已有 crypto）
 * - 行 hash 只在 snapshot record 时算一次，非热路径
 * - 6 hex = 24 bit 熵，碰撞概率对单文件可忽略
 */
export function computeLineHash(prev: string, curr: string, next: string): string {
  const input = normalizeLine(prev) + "\u0000" + normalizeLine(curr) + "\u0000" + normalizeLine(next);
  return createHash("sha256")
    .update(input, "utf-8")
    .digest("hex")
    .slice(0, 6);
}

/**
 * 为整个文件的每一行计算 context hash。
 * 返回长度与 lines 一致的 hash 数组。
 */
export function computeAllLineHashes(lines: string[]): string[] {
  const result: string[] = new Array(lines.length);
  for (let i = 0; i < lines.length; i++) {
    const prev = i > 0 ? lines[i - 1]! : "";
    const curr = lines[i]!;
    const next = i < lines.length - 1 ? lines[i + 1]! : "";
    result[i] = computeLineHash(prev, curr, next);
  }
  return result;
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
