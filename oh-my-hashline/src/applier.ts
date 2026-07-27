/**
 * oh-my-hashline — 补丁应用器 v2
 *
 * 借鉴 omp 设计：
 * - 行号锚点精确定位（不依赖文本匹配）
 * - 行号指向原始文件（编辑不互相偏移）
 * - SnapshotStore tag 验证
 * - Seen-line guard
 * - 3-way merge recovery
 * - No-op 循环检测
 * - 原子应用：全部 section 预检通过后才写盘
 *
 * 同时保留旧格式（chunk hash + SEARCH/REPLACE）向后兼容
 */

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { hashFile, hashChunk, computeTag, normalizeForHash, normalizeForEdit, denormalize } from "./hash.ts";
import { chunkFile } from "./chunker.ts";
import { threeWayMerge } from "./snapshots.ts";
import type {
  Edit, PatchSection, PatchResult, PatchError, SectionResult,
  LegacyPatchRequest, LegacyPatchResult, LegacyPatchError,
  Chunk, SnapshotStore,
} from "./types.ts";

// ── 配置 ──────────────────────────────────────────────────────────────────

/** 模糊匹配阈值（旧格式用） */
const FUZZY_THRESHOLD = 0.7;

/** No-op 循环检测阈值 */
const NOOP_HARD_LIMIT = 3;

/** 每个文件的 no-op 计数器 */
const noopCounters = new Map<string, { hash: string; count: number }>();

// ── 新格式应用器 ──────────────────────────────────────────────────────────

export interface ApplyOptions {
  /** 快照存储（验证 tag、seen-line guard、recovery） */
  snapshots?: SnapshotStore;
  /** 是否强制 seen-line guard（默认 true，无 snapshot 时自动关闭） */
  enforceSeenLines?: boolean;
  /** 是否尝试 3-way merge recovery（默认 true） */
  enableRecovery?: boolean;
}

/**
 * 应用新格式补丁到文件系统
 * 原子性：预检所有 section 后再写盘
 */
export async function applyPatchV2(
  sections: PatchSection[],
  cwd: string,
  options: ApplyOptions = {},
): Promise<PatchResult> {
  const { snapshots, enforceSeenLines = true, enableRecovery = true } = options;

  // 预检阶段：在内存中应用所有 section
  const prepared: Array<{
    path: string;
    fullPath: string;
    newContent: string;
    originalContent: string;
    lineEnding: ReturnType<typeof normalizeForEdit>["lineEnding"];
    hasBom: boolean;
    warnings: string[];
  }> = [];

  for (const section of sections) {
    const fullPath = resolvePath(cwd, section.path);

    if (!existsSync(fullPath)) {
      return err({ type: "file-not-found", path: section.path });
    }

    const rawContent = readFileSync(fullPath, "utf-8");
    const { normalized, lineEnding, hasBom } = normalizeForEdit(rawContent);
    const fileLines = normalized.split("\n");
    const sectionWarnings: string[] = [];

    // ── Tag 验证 ────────────────────────────────────────────────────────
    if (snapshots) {
      const snapshot = snapshots.resolve(section.path, section.tag);
      if (!snapshot) {
        // 没有快照记录，可能是首次编辑或 tag 错误
        // 宽松模式：直接用当前文件 hash 验证
        const currentTag = computeTagFromContent(rawContent);
        if (currentTag !== section.tag) {
          return err({
            type: "stale-tag",
            path: section.path,
            expectedTag: section.tag,
            actualTag: currentTag,
            hint: `TAG 不匹配，请重新 read 文件获取最新 TAG`,
          });
        }
      } else {
        // 有快照：验证当前文件内容是否与快照一致
        const currentNormalized = normalizeForHash(rawContent);
        if (currentNormalized !== snapshot.content) {
          // 文件已被外部修改
          if (enableRecovery) {
            // 尝试 3-way merge
            const patched = applyEditsToContent(normalized, section.edits, section.path, undefined);
            if (!patched.ok) return patched.result;

            const mergeResult = threeWayMerge(snapshot.content, patched.content, currentNormalized);
            if (mergeResult.ok) {
              sectionWarnings.push(`文件已被外部修改，3-way merge 成功`);
              prepared.push({
                path: section.path,
                fullPath,
                newContent: denormalize(mergeResult.merged, lineEnding, hasBom),
                originalContent: rawContent,
                lineEnding,
                hasBom,
                warnings: sectionWarnings,
              });
              continue;
            } else {
              return err({
                type: "stale-tag",
                path: section.path,
                expectedTag: section.tag,
                actualTag: computeTagFromContent(rawContent),
                hint: `文件已被外部修改（${mergeResult.conflicts} 处冲突），3-way merge 失败，请重新 read`,
              });
            }
          } else {
            return err({
              type: "stale-tag",
              path: section.path,
              expectedTag: section.tag,
              actualTag: computeTagFromContent(rawContent),
              hint: `文件已被外部修改，请重新 read`,
            });
          }
        }

        // ── Seen-line guard ───────────────────────────────────────────────
        if (enforceSeenLines && snapshot.seenLines.size > 0) {
          for (const edit of section.edits) {
            const touchedLines = getEditTouchedLines(edit);
            for (const line of touchedLines) {
              if (line > 0 && line <= fileLines.length && !snapshot.seenLines.has(line)) {
                return err({
                  type: "unseen-line",
                  path: section.path,
                  line,
                  hint: `第 ${line} 行未在 read/search 中显示过，请先 read 该范围`,
                });
              }
            }
          }
        }
      }
    } else {
      // 无 snapshots：简单 tag 验证（直接计算当前文件 tag）
      const currentTag = computeTagFromContent(rawContent);
      if (currentTag !== section.tag) {
        return err({
          type: "stale-tag",
          path: section.path,
          expectedTag: section.tag,
          actualTag: currentTag,
          hint: `TAG 不匹配（无快照模式），请重新 read 文件`,
        });
      }
    }

    // ── 应用编辑 ─────────────────────────────────────────────────────────
    const result = applyEditsToContent(normalized, section.edits, section.path, fileLines.length);
    if (!result.ok) return result.result;

    prepared.push({
      path: section.path,
      fullPath,
      newContent: denormalize(result.content, lineEnding, hasBom),
      originalContent: rawContent,
      lineEnding,
      hasBom,
      warnings: [...sectionWarnings, ...result.warnings],
    });
  }

  // ── No-op 检测 ──────────────────────────────────────────────────────────
  for (const entry of prepared) {
    if (entry.newContent === entry.originalContent) {
      const key = entry.fullPath;
      const contentHash = hashFile(entry.originalContent);
      const counter = noopCounters.get(key);
      if (counter && counter.hash === contentHash) {
        counter.count++;
        if (counter.count >= NOOP_HARD_LIMIT) {
          return err({
            type: "noop-loop",
            path: entry.path,
            count: counter.count,
            hint: `补丁对 ${entry.path} 已连续 ${counter.count} 次无效（内容没变化），停止重试，请重新 read 文件确认行号`,
          });
        }
      } else {
        noopCounters.set(key, { hash: contentHash, count: 1 });
      }
    } else {
      // 成功编辑，清除计数器
      noopCounters.delete(entry.fullPath);
    }
  }

  // ── 提交阶段：写盘 ─────────────────────────────────────────────────────
  const results: SectionResult[] = [];

  for (const entry of prepared) {
    const isNoop = entry.newContent === entry.originalContent;
    if (!isNoop) {
      writeFileSync(entry.fullPath, entry.newContent, "utf-8");
    }

    // 记录新快照
    const newTag = computeTagFromContent(entry.newContent);
    if (snapshots) {
      snapshots.record(entry.path, entry.newContent);
    }

    results.push({
      path: entry.path,
      op: isNoop ? "noop" : "update",
      newContent: entry.newContent,
      newTag,
      warnings: entry.warnings,
    });
  }

  return { ok: true, sections: results };
}

/**
 * 将编辑操作应用到内容（纯函数，不涉及 FS）
 * 行号指向原始文件——所有编辑基于同一份原始 lines 数组定位
 */
function applyEditsToContent(
  content: string,
  edits: Edit[],
  path: string,
  totalLines: number | undefined,
): { ok: true; content: string; warnings: string[] } | { ok: false; result: { ok: false; error: PatchError } } {
  const originalLines = content.split("\n");
  const total = totalLines ?? originalLines.length;
  const warnings: string[] = [];

  // 验证行号边界
  for (const edit of edits) {
    const lines = getEditAnchorLines(edit);
    for (const line of lines) {
      if (line < 1 || line > total) {
        return {
          ok: false,
          result: err({ type: "line-out-of-bounds", path, line, totalLines: total }),
        };
      }
    }
  }

  // 范围校验：SWAP 和 DEL 的 startLine <= endLine
  for (const edit of edits) {
    if ((edit.kind === "swap" || edit.kind === "delete") && edit.startLine > edit.endLine) {
      return {
        ok: false,
        result: err({
          type: "apply-error",
          path,
          message: `${edit.kind.toUpperCase()} ${edit.startLine}.=${edit.endLine}: startLine > endLine`,
        }),
      };
    }
  }

  // 按原始行号应用所有编辑，构建结果
  // 策略：标记每行的最终状态（保留/删除/替换），然后顺序输出
  // 这样行号不会互相偏移（omp 设计核心）

  type LineAction =
    | { type: "keep" }
    | { type: "delete" }
    | { type: "replace"; body: string[] };

  // 初始化所有行为 keep
  const actions: LineAction[] = originalLines.map(() => ({ type: "keep" }));

  // 每行前后的插入队列
  const insertsBefore = new Map<number, string[]>(); // line → 在该行前插入
  const insertsAfter = new Map<number, string[]>();  // line → 在该行后插入
  let headInserts: string[] = [];
  let tailInserts: string[] = [];

  for (const edit of edits) {
    switch (edit.kind) {
      case "swap": {
        // 标记 startLine..endLine 为 replace（第一行携带 body）
        for (let i = edit.startLine; i <= edit.endLine; i++) {
          if (i === edit.startLine) {
            actions[i - 1] = { type: "replace", body: edit.body };
          } else {
            actions[i - 1] = { type: "delete" };
          }
        }
        break;
      }
      case "delete": {
        for (let i = edit.startLine; i <= edit.endLine; i++) {
          actions[i - 1] = { type: "delete" };
        }
        break;
      }
      case "insert-before": {
        const existing = insertsBefore.get(edit.anchorLine) ?? [];
        existing.push(...edit.body);
        insertsBefore.set(edit.anchorLine, existing);
        break;
      }
      case "insert-after": {
        const existing = insertsAfter.get(edit.anchorLine) ?? [];
        existing.push(...edit.body);
        insertsAfter.set(edit.anchorLine, existing);
        break;
      }
      case "insert-head": {
        headInserts.push(...edit.body);
        break;
      }
      case "insert-tail": {
        tailInserts.push(...edit.body);
        break;
      }
    }
  }

  // 构建输出
  const output: string[] = [];

  // 检测 trailing newline（"a\nb\n".split("\n") → ["a","b",""]）
  // 最后的空字符串是 phantom line，不是真实内容行
  const hasTrailingNewline = originalLines.length > 0 && originalLines[originalLines.length - 1] === "";
  const realLineCount = hasTrailingNewline ? originalLines.length - 1 : originalLines.length;

  // HEAD inserts
  output.push(...headInserts);

  for (let i = 0; i < realLineCount; i++) {
    const lineNum = i + 1;

    // 该行前的插入
    const before = insertsBefore.get(lineNum);
    if (before) output.push(...before);

    // 该行本身
    const action = actions[i]!;
    switch (action.type) {
      case "keep":
        output.push(originalLines[i]!);
        break;
      case "delete":
        // 不输出
        break;
      case "replace":
        output.push(...action.body);
        break;
    }

    // 该行后的插入
    const after = insertsAfter.get(lineNum);
    if (after) output.push(...after);
  }

  // TAIL inserts
  output.push(...tailInserts);

  // 还原 trailing newline
  if (hasTrailingNewline) {
    output.push("");
  }

  return { ok: true, content: output.join("\n"), warnings };
}

// ── 旧格式应用器（向后兼容） ──────────────────────────────────────────────

/**
 * 旧格式补丁应用（chunk hash + SEARCH/REPLACE）
 */
export async function applyLegacyPatch(request: LegacyPatchRequest): Promise<LegacyPatchResult> {
  let currentContent: string;
  try {
    currentContent = readFileSync(request.filePath, "utf-8");
  } catch {
    return legacyErr({ type: "file-not-found", filePath: request.filePath });
  }

  const currentFileHash = hashFile(currentContent);
  const fileHashMatch = currentFileHash === request.fileHash;

  if (!fileHashMatch) {
    const chunked = chunkFile(request.filePath, currentContent);
    for (const block of request.blocks) {
      const chunk = findChunkByHash(chunked.chunks, block.chunkHash);
      if (!chunk) {
        return legacyErr({
          type: "chunk-hash-mismatch",
          chunkHash: block.chunkHash,
          expected: block.chunkHash,
          actual: "(not found)",
        });
      }
      if (chunk.hash !== block.chunkHash) {
        return legacyErr({
          type: "chunk-hash-mismatch",
          chunkHash: block.chunkHash,
          expected: block.chunkHash,
          actual: chunk.hash,
        });
      }
    }
  }

  let workingContent = currentContent;

  for (const block of request.blocks) {
    const result = applyLegacyBlock(workingContent, block.search, block.replace, block.chunkHash);
    if (!result.ok) return result;
    workingContent = result.content;
  }

  const newFileHash = hashFile(workingContent);
  return { ok: true, newContent: workingContent, newFileHash };
}

/**
 * 将旧格式补丁结果写入磁盘
 */
export function writePatchResult(filePath: string, newContent: string): void {
  writeFileSync(filePath, newContent, "utf-8");
}

// ── 旧格式内部函数 ────────────────────────────────────────────────────────

function applyLegacyBlock(
  content: string,
  search: string,
  replace: string,
  chunkHash: string,
): { ok: true; content: string } | { ok: false; error: LegacyPatchError } {
  const exactMatches = findAllOccurrences(content, search);

  if (exactMatches.length === 0) {
    return fuzzyApply(content, search, replace, chunkHash);
  }

  if (exactMatches.length >= 2) {
    return legacyErr({
      type: "search-ambiguous",
      chunkHash,
      search,
      matchCount: exactMatches.length,
    });
  }

  const [matchIdx] = exactMatches;
  if (matchIdx === undefined) {
    return legacyErr({ type: "search-not-found", chunkHash, search });
  }

  const newContent = content.slice(0, matchIdx) + replace + content.slice(matchIdx + search.length);
  return { ok: true, content: newContent };
}

function fuzzyApply(
  content: string,
  search: string,
  replace: string,
  chunkHash: string,
): { ok: true; content: string } | { ok: false; error: LegacyPatchError } {
  const contentLines = content.split("\n");
  const searchLines = search.split("\n");

  if (searchLines.length === 0) {
    return legacyErr({ type: "search-not-found", chunkHash, search });
  }

  let bestScore = 0;
  let bestStart = -1;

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
    return legacyErr({ type: "fuzzy-match-failed", chunkHash, search });
  }

  const before = contentLines.slice(0, bestStart).join("\n");
  const after = contentLines.slice(bestStart + windowSize).join("\n");
  const newContent = [before, replace, after].filter((s, i) => i === 1 || s !== "").join("\n");

  return { ok: true, content: newContent };
}

// ── 工具函数 ──────────────────────────────────────────────────────────────

function computeTagFromContent(content: string): string {
  return computeTag(content);
}

function resolvePath(cwd: string, filePath: string): string {
  if (filePath.startsWith("/")) return filePath;
  return resolve(cwd, filePath);
}

/** 获取编辑操作涉及的锚点行号（用于 seen-line guard） */
function getEditTouchedLines(edit: Edit): number[] {
  switch (edit.kind) {
    case "swap": {
      const lines: number[] = [];
      for (let i = edit.startLine; i <= edit.endLine; i++) lines.push(i);
      return lines;
    }
    case "delete": {
      const lines: number[] = [];
      for (let i = edit.startLine; i <= edit.endLine; i++) lines.push(i);
      return lines;
    }
    case "insert-before":
      return [edit.anchorLine];
    case "insert-after":
      return [edit.anchorLine];
    case "insert-head":
    case "insert-tail":
      return []; // 不需要看过特定行
  }
}

/** 获取编辑操作的锚点行号（用于边界校验） */
function getEditAnchorLines(edit: Edit): number[] {
  switch (edit.kind) {
    case "swap":
      return [edit.startLine, edit.endLine];
    case "delete":
      return [edit.startLine, edit.endLine];
    case "insert-before":
      return [edit.anchorLine];
    case "insert-after":
      return [edit.anchorLine];
    case "insert-head":
    case "insert-tail":
      return [];
  }
}

function findChunkByHash(chunks: Chunk[], hash: string): Chunk | undefined {
  return chunks.find(c => c.hash === hash);
}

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

function err(error: PatchError): { ok: false; error: PatchError } {
  return { ok: false, error };
}

function legacyErr(error: LegacyPatchError): { ok: false; error: LegacyPatchError } {
  return { ok: false, error };
}
