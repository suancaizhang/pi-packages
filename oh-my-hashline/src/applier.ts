/**
 * oh-my-hashline — 补丁应用器
 *
 * 实现 ADR-0008 两级冲突判定：
 *   整文件 hash 短路 → 目标 chunk hash 精判 → SEARCH 精确匹配 → 模糊定位
 *
 * 实现 ADR-0006 多点匹配歧义规则：
 *   SEARCH 命中 0 次或 ≥2 次均判为格式错误
 */

import { readFileSync, writeFileSync } from "node:fs";
import { hashContent, hashFile } from "./hash.ts";
import { chunkFile } from "./chunker.ts";
import type { PatchRequest, PatchResult, PatchError, Chunk } from "./types.ts";

/**
 * 模糊匹配相似度阈值（0-1）
 * SEARCH 片段与 chunk 内容的最低相似度
 */
const FUZZY_THRESHOLD = 0.7;

/**
 * 应用补丁到文件
 * @param request 补丁请求
 * @returns 应用结果
 */
export async function applyPatch(request: PatchRequest): Promise<PatchResult> {
  // 读取当前文件内容
  let currentContent: string;
  try {
    currentContent = readFileSync(request.filePath, "utf-8");
  } catch {
    return err({ type: "file-not-found", filePath: request.filePath });
  }

  const currentFileHash = hashFile(currentContent);

  // ── 两级冲突判定（ADR-0008）────────────────────────────────────────────

  // 第一级：整文件 hash 短路（性能优化，不是安全边界）
  const fileHashMatch = currentFileHash === request.fileHash;

  if (!fileHashMatch) {
    // 整文件 hash 不一致，进行第二级：目标 chunk hash 精判
    const chunked = chunkFile(request.filePath, currentContent);

    for (const block of request.blocks) {
      // 在当前分块中查找目标 chunk
      const chunk = findChunkByHash(chunked.chunks, block.chunkHash);
      if (!chunk) {
        // chunk 不存在（可能文件结构变化太大）
        return err({
          type: "chunk-hash-mismatch",
          chunkHash: block.chunkHash,
          expected: block.chunkHash,
          actual: "(not found)",
        });
      }
      // chunk 内容 hash 与请求不符（用户修改了同一 chunk）
      if (chunk.hash !== block.chunkHash) {
        return err({
          type: "chunk-hash-mismatch",
          chunkHash: block.chunkHash,
          expected: block.chunkHash,
          actual: chunk.hash,
        });
      }
    }
    // 所有目标 chunk hash 均命中，继续应用
  }

  // ── 原子应用所有补丁块 ──────────────────────────────────────────────────

  let workingContent = currentContent;

  for (const block of request.blocks) {
    const result = applyBlock(workingContent, block.search, block.replace, block.chunkHash);
    if (!result.ok) return result;
    workingContent = result.content;
  }

  const newFileHash = hashFile(workingContent);

  return {
    ok: true,
    newContent: workingContent,
    newFileHash,
  };
}

/**
 * 将补丁应用结果写入磁盘
 */
export function writePatchResult(filePath: string, newContent: string): void {
  writeFileSync(filePath, newContent, "utf-8");
}

/**
 * 应用单个补丁块到文件内容
 * 1. 精确匹配 SEARCH
 * 2. 精确匹配失败时，走模糊定位
 */
function applyBlock(
  content: string,
  search: string,
  replace: string,
  chunkHash: string,
): { ok: true; content: string } | { ok: false; error: PatchError } {
  // ── 精确匹配 ─────────────────────────────────────────────────────────────

  const exactMatches = findAllOccurrences(content, search);

  if (exactMatches.length === 0) {
    // 精确匹配失败，尝试模糊定位（ADR-0006：SEARCH 片段近似匹配）
    const fuzzyResult = fuzzyApply(content, search, replace, chunkHash);
    return fuzzyResult;
  }

  if (exactMatches.length >= 2) {
    // ADR-0006：命中 ≥2 次判为格式错误，禁止静默取第一个
    return err({
      type: "search-ambiguous",
      chunkHash,
      search,
      matchCount: exactMatches.length,
    });
  }

  // 唯一精确匹配
  const [matchIdx] = exactMatches;
  if (matchIdx === undefined) {
    return err({ type: "search-not-found", chunkHash, search });
  }

  const newContent =
    content.slice(0, matchIdx) +
    replace +
    content.slice(matchIdx + search.length);

  return { ok: true, content: newContent };
}

/**
 * 模糊定位（ADR-0006 §"offset 模糊定位"）
 * 在全文中基于行相似度找到最接近 SEARCH 的位置
 */
function fuzzyApply(
  content: string,
  search: string,
  replace: string,
  chunkHash: string,
): { ok: true; content: string } | { ok: false; error: PatchError } {
  const contentLines = content.split("\n");
  const searchLines = search.split("\n");

  if (searchLines.length === 0) {
    return err({ type: "search-not-found", chunkHash, search });
  }

  let bestScore = 0;
  let bestStart = -1;

  // 滑动窗口计算相似度
  const windowSize = searchLines.length;
  for (let i = 0; i <= contentLines.length - windowSize; i++) {
    const window = contentLines.slice(i, i + windowSize);
    const score = lineSimilarity(window, searchLines);
    if (score > bestScore) {
      bestScore = score;
      bestStart = i;
    }
  }

  if (bestScore < FUZZY_THRESHOLD || bestStart < 0) {
    return err({ type: "fuzzy-match-failed", chunkHash, search });
  }

  // 用模糊匹配到的窗口替换
  const before = contentLines.slice(0, bestStart).join("\n");
  const after = contentLines.slice(bestStart + windowSize).join("\n");
  const newContent = [before, replace, after].filter((s, i) => i === 1 || s !== "").join("\n");

  return { ok: true, content: newContent };
}

/**
 * 找到字符串在文本中所有出现位置的起始索引
 */
function findAllOccurrences(text: string, search: string): number[] {
  const results: number[] = [];
  let start = 0;
  while (true) {
    const idx = text.indexOf(search, start);
    if (idx < 0) break;
    results.push(idx);
    start = idx + 1;
  }
  return results;
}

/**
 * 计算两组行的相似度（0-1）
 * 使用逐行 Jaccard 相似度的平均值
 */
function lineSimilarity(a: string[], b: string[]): number {
  if (a.length !== b.length) return 0;
  if (a.length === 0) return 1;

  let total = 0;
  for (let i = 0; i < a.length; i++) {
    const lineA = (a[i] ?? "").trim();
    const lineB = (b[i] ?? "").trim();
    total += tokenJaccard(lineA, lineB);
  }
  return total / a.length;
}

/**
 * 计算两个字符串的 token Jaccard 相似度
 */
function tokenJaccard(a: string, b: string): number {
  if (a === b) return 1;
  if (!a && !b) return 1;
  if (!a || !b) return 0;

  const tokensA = new Set(tokenize(a));
  const tokensB = new Set(tokenize(b));

  let intersection = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) intersection++;
  }

  const union = tokensA.size + tokensB.size - intersection;
  return union === 0 ? 1 : intersection / union;
}

function tokenize(s: string): string[] {
  return s.split(/[\s,;(){}[\]<>]+/).filter(Boolean);
}

function findChunkByHash(chunks: Chunk[], hash: string): Chunk | undefined {
  return chunks.find(c => c.hash === hash);
}

function err(error: PatchError): { ok: false; error: PatchError } {
  return { ok: false, error };
}
