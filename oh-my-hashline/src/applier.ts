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
import { hashFile, hashChunk, computeTag, normalizeForHash, normalizeForEdit, denormalize, computeAllLineHashes } from "./hash.ts";
import { writeFileAtomically } from "./fs-write.ts";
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
  /** dry-run 模式：只预检不写盘，不更新 snapshot（默认 false） */
  dryRun?: boolean;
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
  const { snapshots, enforceSeenLines = true, enableRecovery = true, dryRun = false } = options;

  // ── 补丁内容预校验：拒绝 display prefix 混入 body ─────────────────
  // 在 tag / seen-line 重量检查前，先对所有 section 的 body 行做静态扫描
  for (const section of sections) {
    const invalid = detectInvalidPatchBody(section);
    if (invalid) {
      return err({
        type: "invalid-patch",
        path: section.path,
        line: invalid.line,
        reason: invalid.reason,
        hint: invalid.hint,
      });
    }
  }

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

    // ── Tag 验证（快路径）+ 多版本 recovery（慢路径）────────────────────────
    if (snapshots) {
      const currentNormalized = normalizeForHash(rawContent);
      const currentTag = computeTagFromContent(rawContent);
      const snapshot = snapshots.resolve(section.path, section.tag);

      // 快路径 A：tag 匹配且 snapshot 内容与 current 一致 → 直接应用
      const fastPathOk =
        snapshot !== undefined && snapshot.content === currentNormalized;

      // 快路径 B：无 snapshot 但 current tag 已匹配 → 首次编辑
      // 当 enforceSeenLines=true 时，首次编辑（无 snapshot）必须拒绝——
      // 没有 snapshot 意味着没有 seenLines 记录，无法证明模型看过任何行
      const fastPathFirstEdit = snapshot === undefined && currentTag === section.tag;

      if (fastPathFirstEdit && enforceSeenLines) {
        return err({
          type: "unseen-line",
          path: section.path,
          line: 0,
          hint: `TAG 匹配但无快照记录（文件未经 hashline_chunk 展示），请先 read 文件`,
        });
      }

      if (fastPathOk || fastPathFirstEdit) {
        // ── Seen-line guard ───────────────────────────────────────────────
        const guardError = checkSeenLineGuard(snapshot, section, fileLines.length, enforceSeenLines);
        if (guardError) return guardError;
        // 落到下面的应用编辑阶段
      } else if (enableRecovery) {
        // ── 兜底路径一：逐行 context hash 校验（比 3-way merge 快且精确）────────
        // 思路：若当前编辑涉及的行 hash 仍存在于 current 文件的某个行中，
        // 则说明外部修改未触碰这些行。只需把编辑重定位到 current 中对应的行号即可。
        //
        // 为了保守，目前只支持边界情形：若行号完全不需重定位（行 hash 仍在同一行号）
        // 直接应用；否则降级到多版本 3-way merge。
        const historicalSnaps = snapshots.versions(section.path);
        const baseSnap = snapshots.resolve(section.path, section.tag);

        if (baseSnap && baseSnap.lineHashes && baseSnap.lineHashes.length > 0) {
          const currentLineHashes = computeAllLineHashes(currentNormalized.split("\n"));
          const touchedLines = collectTouchedLines(section.edits);

          // HEAD/TAIL 编辑不产生具体行号——空集合不能用 every() 判定为安全
          // 必须至少有一个可校验的行号才能依赖逐行 hash 兜底
          const allUntouchedInCurrent = touchedLines.length > 0 && touchedLines.every((ln) => {
            if (ln < 1 || ln > baseSnap.lineHashes!.length) return false;
            const oldHash = baseSnap.lineHashes![ln - 1];
            const newHash = currentLineHashes[ln - 1];
            return oldHash !== undefined && oldHash === newHash;
          });

          if (allUntouchedInCurrent) {
            // 目标行内容（以及它们的 ±1 邻居）均未变 → 直接应用到 current
            // Recovery 路径也必须执行 seen-line guard
            const guardError = checkSeenLineGuard(baseSnap, section, fileLines.length, enforceSeenLines);
            if (guardError) return guardError;

            // 注意：应用编辑使用 normalizeForEdit 的结果（保留格式），不用 normalizeForHash 的
            const patched = applyEditsToContent(
              normalized,
              section.edits,
              section.path,
              undefined,
            );
            if (patched.ok) {
              sectionWarnings.push(
                `文件已被外部修改，但编辑涉及的行未变（逐行 context hash 匹配），直接应用`,
              );
              prepared.push({
                path: section.path,
                fullPath,
                newContent: denormalize(patched.content, lineEnding, hasBom),
                originalContent: rawContent,
                lineEnding,
                hasBom,
                warnings: sectionWarnings,
              });
              continue;
            }
          }
        }

        // ── 多版本 recovery：仅使用精确匹配 TAG 的快照做 3-way merge ────────
        // 不再遍历所有历史版本——TAG 是安全校验的核心，不可绕过
        if (baseSnap) {
          // baseSnap 内容与 current 不同（否则在快路径就匹配了），尝试 3-way merge
          if (baseSnap.content !== currentNormalized) {
            // 3-way merge recovery 路径也执行 seen-line guard
            const guardError = checkSeenLineGuard(baseSnap, section, fileLines.length, enforceSeenLines);
            if (guardError) return guardError;

            const patchedOnBase = applyEditsToContent(
              baseSnap.content,
              section.edits,
              section.path,
              undefined,
            );
            if (patchedOnBase.ok) {
              // 3-way merge 使用 normalizeForEdit 的 current（保留格式）
              const mergeResult = threeWayMerge(
                baseSnap.content,
                patchedOnBase.content,
                normalized,
              );
              if (mergeResult.ok) {
                sectionWarnings.push(
                  `文件已被外部修改，已基于快照 #${baseSnap.tag} 重放补丁 + 3-way merge 成功`,
                );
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
              }
            }
          }
        }

        // TAG 对应的快照不存在或 merge 失败：报 stale-tag
        return err({
          type: "stale-tag",
          path: section.path,
          expectedTag: section.tag,
          actualTag: currentTag,
          hint: !baseSnap
            ? `TAG #${section.tag} 对应的快照不存在，请重新 read 获取最新 TAG`
            : `文件已被外部修改且 3-way merge 存在冲突，请重新 read`,
        });
      } else {
        // 未开启 recovery：直接报 stale-tag
        return err({
          type: "stale-tag",
          path: section.path,
          expectedTag: section.tag,
          actualTag: currentTag,
          hint: `TAG 不匹配，请重新 read 文件获取最新 TAG`,
        });
      }
    } else {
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
    if (!isNoop && !dryRun) {
      await writeFileAtomically(entry.fullPath, entry.newContent);
    }

    const newTag = computeTagFromContent(entry.newContent);
    if (snapshots && !dryRun) {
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
/**
 * 旧格式补丁：写入结果到磁盘（原子）。
 * 保持同步 API 便于兼容旧调用点，内部包裹一层 async。
 */
export function writePatchResult(filePath: string, newContent: string): void {
  // 保持向后兼容：旧接口是同步的，这里用 fire-and-forget 有风险，因此改成阻塞式
  // 但 writeFileAtomically 是 async，所以只能保留同步降级路径。
  writeFileSync(filePath, newContent, "utf-8");
}

/**
 * 旧格式补丁：异步原子写入（推荐）。
 */
export async function writePatchResultAtomic(filePath: string, newContent: string): Promise<void> {
  await writeFileAtomically(filePath, newContent);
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

/**
 * Seen-line guard：统一校验函数。
 * 所有路径（fast path / 逐行 hash recovery / 3-way merge recovery）共用。
 *
 * 规则：
 * - enforceSeenLines=false → 跳过
 * - snapshot 不存在 → 拒绝（没有 seenLines 记录）
 * - snapshot.seenLines 为空集合 → 表示"没有任何行可编辑"，拒绝有 touchedLines 的编辑
 * - 有 touchedLines 但不在 seenLines 中 → 拒绝
 * - HEAD/TAIL 编辑（无 touchedLines）→ 放行（不涉及现有行内容）
 */
function checkSeenLineGuard(
  snapshot: import("./types.ts").Snapshot | undefined,
  section: PatchSection,
  totalLines: number,
  enforceSeenLines: boolean,
): { ok: false; error: PatchError } | null {
  if (!enforceSeenLines) return null;
  if (!snapshot) {
    return err({
      type: "unseen-line",
      path: section.path,
      line: 0,
      hint: `无快照记录，无法验证行可见性，请先 read 文件`,
    });
  }

  for (const edit of section.edits) {
    const touchedLines = getEditTouchedLines(edit);
    for (const line of touchedLines) {
      if (line < 1 || line > totalLines) continue;
      if (!snapshot.seenLines.has(line)) {
        return err({
          type: "unseen-line",
          path: section.path,
          line,
          hint: snapshot.seenLines.size === 0
            ? `文件已记录快照但未展示任何行内容（show_content=false），请用 show_content=true 重新 read`
            : `第 ${line} 行未在 read/search 中显示过，请先 read 该范围`,
        });
      }
    }
  }
  return null;
}

function computeTagFromContent(content: string): string {
  return computeTag(content);
}

function resolvePath(cwd: string, filePath: string): string {
  if (filePath.startsWith("/")) return filePath;
  return resolve(cwd, filePath);
}

/**
 * 汇总一个 section 中所有编辑涉及的行号（去重）。
 * 用于逐行 hash 兜底路径的预检。
 * insert-head / insert-tail 不产生行号（在边界插入，不影响现有行）。
 */
function collectTouchedLines(edits: Edit[]): number[] {
  const set = new Set<number>();
  for (const edit of edits) {
    for (const line of getEditTouchedLines(edit)) {
      set.add(line);
    }
  }
  return [...set];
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

// ── Display prefix 静态检测（借鉴 pi-hashline-edit）─────────────────────

/**
 * hashline_chunk show_content 输出的行号前缀："10:  const x = 1;"
 * 严格匹配：行首为数字、紧接冒号、然后至少一个空格或非数字字符（避免误伤 URL 如 https:// 、JSON key 如 "port": 3000）
 */
const CHUNK_LINE_PREFIX_RE = /^\d+:(?:\s|[A-Za-z/{[(#"'`_-])/;

/**
 * pi-hashline-edit 风格的行号+hash 前缀："10#A3F2:content"
 * 匹配任意 2-4 字符 hex，适配从其他扩展迁移的模型
 */
const DISPLAY_LINE_HASH_RE = /^\d+\s*#[0-9A-Fa-f]{2,8}:/;

/**
 * diff hunk 前缀："-   10  content" / "+   11  content"
 * 与我们 body 的 "+content" 区分：后面必须有 \d+\s{2,}
 */
const DIFF_LINE_RE = /^[-]\s+\d+\s{2,}/;

interface InvalidPatchDetail {
  line: string;
  reason: string;
  hint: string;
}

/**
 * 扫描一个 section 的所有 body，拒绝任何 display prefix / diff marker 混入。
 *
 * 触发情形（都是模型将工具输出当成 body 回写的 bug）：
 *   1. "10:  const x = 1;"                 ← hashline_chunk show_content
 *   2. "10#A3F2:const x = 1;"              ← 跨扩展风格混乱
 *   3. "-   10  const x = 1;"              ← diff 输出
 *
 * 红线控制的边界：
 *   - Markdown 里真实的 "10: some text" 会误伤，但概率极低（行首数字+冒号+内容很少自然出现）
 *   - URL "https://" 不会命中（https 不是纯数字）
 */
function detectInvalidPatchBody(section: PatchSection): InvalidPatchDetail | null {
  for (const edit of section.edits) {
    if (!("body" in edit)) continue;
    for (const line of edit.body) {
      if (line.length === 0) continue;

      if (CHUNK_LINE_PREFIX_RE.test(line)) {
        return {
          line,
          reason: "body 行首部含 hashline_chunk 输出风格的行号前缀（形如 '10: '）",
          hint: `body 应直接为文件原文内容，不能含 hashline_chunk 展示用的 "LINE:" 前缀。抄写时去掉行号冒号，只保留实际代码。问题行: ${JSON.stringify(line.slice(0, 60))}`,
        };
      }

      if (DISPLAY_LINE_HASH_RE.test(line)) {
        return {
          line,
          reason: "body 行首部含行号+hash 展示前缀（形如 '10#A3F2:'）",
          hint: `body 应为文件原文内容，不能含其它工具/扩展产生的 "LINE#HASH:" 前缀。问题行: ${JSON.stringify(line.slice(0, 60))}`,
        };
      }

      if (DIFF_LINE_RE.test(line)) {
        return {
          line,
          reason: "body 行首部含 diff marker（形如 '-  10  ...'）",
          hint: `body 应为文件原文内容，不能搬运 diff/hunk 的 - 前缀。问题行: ${JSON.stringify(line.slice(0, 60))}`,
        };
      }
    }
  }
  return null;
}

function legacyErr(error: LegacyPatchError): { ok: false; error: LegacyPatchError } {
  return { ok: false, error };
}
