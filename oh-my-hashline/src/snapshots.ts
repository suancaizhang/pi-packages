/**
 * oh-my-hashline — SnapshotStore 实现
 *
 * 借鉴 omp SnapshotStore 设计：
 * - 每次 read/edit 操作记录快照（path → content + tag）
 * - tag 是 4 hex 短 hash，用于补丁 section header [PATH#TAG]
 * - 支持 seen-line guard：记录模型看过的行
 * - 支持 3-way merge recovery：文件被外部修改时尝试恢复
 */

import { computeTag, hashFile, normalizeForHash } from "./hash.ts";
import type { Snapshot, SnapshotStore } from "./types.ts";

/**
 * 内存快照存储（session 级别）
 */
export class InMemorySnapshotStore implements SnapshotStore {
  /** path → tag → Snapshot */
  private store = new Map<string, Map<string, Snapshot>>();
  /** path → 最新 tag */
  private latestTags = new Map<string, string>();

  /**
   * 记录文件快照
   * @param path 文件路径
   * @param content 文件原始内容（未归一化）
   * @param seenLines 模型看过的行号集合
   * @returns 4 hex tag
   */
  record(path: string, content: string, seenLines?: Set<number>): string {
    const normalized = normalizeForHash(content);
    const contentHash = hashFile(content);
    const tag = computeTag(content);

    const snapshot: Snapshot = {
      path,
      content: normalized,
      contentHash,
      tag,
      seenLines: seenLines ?? new Set(),
      recordedAt: Date.now(),
    };

    if (!this.store.has(path)) {
      this.store.set(path, new Map());
    }
    this.store.get(path)!.set(tag, snapshot);
    this.latestTags.set(path, tag);

    return tag;
  }

  /**
   * 通过 path + tag 解析快照
   */
  resolve(path: string, tag: string): Snapshot | undefined {
    return this.store.get(path)?.get(tag.toUpperCase());
  }

  /**
   * 获取指定文件最新快照
   */
  latest(path: string): Snapshot | undefined {
    const tag = this.latestTags.get(path);
    if (!tag) return undefined;
    return this.store.get(path)?.get(tag);
  }

  /**
   * 标记行为已见（追加 seenLines）
   */
  markSeen(path: string, tag: string, lines: number[]): void {
    const snapshot = this.resolve(path, tag.toUpperCase());
    if (!snapshot) return;
    for (const line of lines) {
      snapshot.seenLines.add(line);
    }
  }

  /**
   * 获取所有路径的快照摘要（调试用）
   */
  dump(): Array<{ path: string; tag: string; seenCount: number }> {
    const result: Array<{ path: string; tag: string; seenCount: number }> = [];
    for (const [path, tagMap] of this.store) {
      for (const [tag, snapshot] of tagMap) {
        result.push({ path, tag, seenCount: snapshot.seenLines.size });
      }
    }
    return result;
  }
}

/**
 * 3-way merge recovery（借鉴 omp Recovery）
 *
 * 当文件 tag 过期时：
 * 1. 获取 tag 对应的旧快照内容（base）
 * 2. 将补丁应用到 base 得到 patched
 * 3. 获取当前文件内容（current）
 * 4. 3-way merge(base, patched, current)
 */
export function threeWayMerge(
  base: string,
  patched: string,
  current: string,
): { ok: true; merged: string } | { ok: false; conflicts: number } {
  const baseLines = base.split("\n");
  const patchedLines = patched.split("\n");
  const currentLines = current.split("\n");

  const merged: string[] = [];
  let conflicts = 0;

  // 简单的逐行 3-way merge
  const maxLen = Math.max(baseLines.length, patchedLines.length, currentLines.length);

  for (let i = 0; i < maxLen; i++) {
    const baseLine = baseLines[i] ?? "";
    const patchedLine = patchedLines[i] ?? "";
    const currentLine = currentLines[i] ?? "";

    if (baseLine === patchedLine) {
      // 补丁没改这行，用当前文件的版本（current 可能有外部改动）
      merged.push(currentLine);
    } else if (baseLine === currentLine) {
      // 外部没改这行，用补丁的版本
      merged.push(patchedLine);
    } else if (patchedLine === currentLine) {
      // 双方改成了一样，直接用
      merged.push(patchedLine);
    } else {
      // 真冲突：双方都改了且不同
      conflicts++;
      merged.push(currentLine); // 保守策略：保留当前
    }
  }

  if (conflicts > 0) {
    return { ok: false, conflicts };
  }
  return { ok: true, merged: merged.join("\n") };
}
