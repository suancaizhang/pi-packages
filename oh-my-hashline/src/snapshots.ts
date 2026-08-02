/**
 * oh-my-hashline — SnapshotStore 实现
 *
 * 借鉴 omp SnapshotStore 及 pi-hashline-edit (MIT) 的 read-snapshot.ts：
 * - 多版本存储：每个 path 保留最多 MAX_VERSIONS_PER_PATH 个历史快照
 * - LRU 淘汰：pathOrder 追踪 MRU 顺序，超限时 evict LRU path 的最老 version
 * - 内存预算：MAX_TOTAL_BYTES 软上限，超出时循环 evict
 * - Read fusion：内容与最新版本相同 → 提升 MRU，不新增
 * - Seen-line guard：记录模型看过的行，防止编辑未见行
 * - 3-way merge recovery：文件被外部修改时从多个历史版本依次尝试合并
 */

import { computeTag, hashFile, normalizeForHash, computeAllLineHashes } from "./hash.ts";
import type { Snapshot, SnapshotStore } from "./types.ts";

// ── 容量限制 ────────────────────────────────────────────────────────────

/** 单个 path 最多保留的历史版本数 */
const MAX_VERSIONS_PER_PATH = 4;

/** 全局最多追踪的 path 数（LRU 淘汰） */
const MAX_PATHS = 32;

/**
 * 全局字节软上限（32 MiB，用 UTF-16 code unit 长度估算）。
 * 超出时循环 evict 最老 path 的最老 version。
 */
const MAX_TOTAL_BYTES = 32 * 1024 * 1024;

/**
 * 内存快照存储（session 级别，多版本 LRU）。
 */
export class InMemorySnapshotStore implements SnapshotStore {
  /** path → tag → Snapshot */
  private store = new Map<string, Map<string, Snapshot>>();
  /** path → 最新 tag */
  private latestTags = new Map<string, string>();
  /**
   * path 的 MRU 顺序（index 0 = 最近使用）。
   * 用于 LRU 淘汰决策。
   */
  private pathOrder: string[] = [];

  /**
   * 记录文件快照。
   *
   * - 若内容与该 path 的最新版本 byte-identical → read fusion：只提升 MRU，不新增
   * - 否则：追加为最新版本，超版本数则删除该 path 的最老版本
   * - 若为新 path 且已达 MAX_PATHS → 淘汰 LRU path 整个删除
   * - 全局字节超预算 → 循环 evict 最老版本
   *
   * @returns 4 hex tag
   */
  record(path: string, content: string, seenLines?: Set<number>): string {
    const normalized = normalizeForHash(content);
    const contentHash = hashFile(content);
    const tag = computeTag(content);

    // Read fusion：内容与最新版本一致 → 只提升 MRU
    const existingLatestTag = this.latestTags.get(path);
    if (existingLatestTag) {
      const latestSnap = this.store.get(path)?.get(existingLatestTag);
      if (latestSnap && latestSnap.content === normalized) {
        // 合并 seenLines（追加，不覆盖）
        if (seenLines) {
          for (const line of seenLines) latestSnap.seenLines.add(line);
        }
        this.promoteMRU(path);
        return latestSnap.tag;
      }
    }

    const snapshot: Snapshot = {
      path,
      content: normalized,
      contentHash,
      tag,
      seenLines: seenLines ?? new Set(),
      // 逐行 context hash：一次性计算 O(N)，后续 stale 分支兜底可直接查表
      lineHashes: computeAllLineHashes(normalized.split("\n")),
      recordedAt: Date.now(),
    };

    let tagMap = this.store.get(path);
    if (!tagMap) {
      // 新 path：先做 path 数量淘汰
      if (this.pathOrder.length >= MAX_PATHS) {
        this.evictLRUPath();
      }
      tagMap = new Map();
      this.store.set(path, tagMap);
      this.pathOrder.unshift(path);
    } else {
      this.promoteMRU(path);
    }

    // 若 tag 已存在（内容不同但 hash 前 4 字符碰撞），保守覆盖新记录
    tagMap.set(tag, snapshot);
    this.latestTags.set(path, tag);

    // 版本数淘汰：删除超出的最老版本
    this.trimVersions(path);

    // 字节预算淘汰
    while (this.totalSize() > MAX_TOTAL_BYTES && this.pathOrder.length > 0) {
      this.evictOldestVersion();
    }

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
   * 获取指定文件所有历史版本（newest-first）。
   * 供 3-way merge recovery 遍历尝试。
   */
  versions(path: string): Snapshot[] {
    const tagMap = this.store.get(path);
    if (!tagMap) return [];
    // 按 recordedAt 降序（最新优先）
    return [...tagMap.values()].sort((a, b) => b.recordedAt - a.recordedAt);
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
  dump(): Array<{ path: string; tag: string; seenCount: number; versionCount: number }> {
    const result: Array<{ path: string; tag: string; seenCount: number; versionCount: number }> = [];
    for (const [path, tagMap] of this.store) {
      for (const [tag, snapshot] of tagMap) {
        result.push({
          path,
          tag,
          seenCount: snapshot.seenLines.size,
          versionCount: tagMap.size,
        });
      }
    }
    return result;
  }

  // ── 内部：LRU 与淘汰 ──────────────────────────────────────────────────

  /** 把 path 提到 MRU 头部 */
  private promoteMRU(path: string): void {
    const idx = this.pathOrder.indexOf(path);
    if (idx > 0) {
      this.pathOrder.splice(idx, 1);
      this.pathOrder.unshift(path);
    } else if (idx < 0) {
      this.pathOrder.unshift(path);
    }
  }

  /** 淘汰整个 LRU path */
  private evictLRUPath(): void {
    const lru = this.pathOrder.pop();
    if (lru) {
      this.store.delete(lru);
      this.latestTags.delete(lru);
    }
  }

  /**
   * 修剪指定 path 的版本数至 MAX_VERSIONS_PER_PATH。
   * 删除按 recordedAt 排序后最老的（不是最新 tag 的）。
   */
  private trimVersions(path: string): void {
    const tagMap = this.store.get(path);
    if (!tagMap || tagMap.size <= MAX_VERSIONS_PER_PATH) return;
    const latestTag = this.latestTags.get(path);
    // 按 recordedAt 升序，最老在前
    const sorted = [...tagMap.entries()].sort(
      ([, a], [, b]) => a.recordedAt - b.recordedAt,
    );
    let toRemove = tagMap.size - MAX_VERSIONS_PER_PATH;
    for (const [tag] of sorted) {
      if (toRemove <= 0) break;
      // 不删最新 tag
      if (tag === latestTag) continue;
      tagMap.delete(tag);
      toRemove--;
    }
  }

  /**
   * 全局最老版本淘汰：从 LRU path 尾部开始，删掉最老的一个版本。
   * 若该 path 版本清空则整个 path 移除。
   */
  private evictOldestVersion(): void {
    for (let i = this.pathOrder.length - 1; i >= 0; i--) {
      const path = this.pathOrder[i]!;
      const tagMap = this.store.get(path);
      if (!tagMap || tagMap.size === 0) continue;
      const latestTag = this.latestTags.get(path);
      // 找到最老版本（跳过 latestTag，除非只剩它一个）
      const sorted = [...tagMap.entries()].sort(
        ([, a], [, b]) => a.recordedAt - b.recordedAt,
      );
      let victim: string | null = null;
      for (const [tag] of sorted) {
        if (tag !== latestTag) {
          victim = tag;
          break;
        }
      }
      // 只剩 latestTag 一个版本：直接整个 path evict
      if (!victim) {
        this.store.delete(path);
        this.latestTags.delete(path);
        this.pathOrder.splice(i, 1);
      } else {
        tagMap.delete(victim);
      }
      return;
    }
  }

  /** 估算总内存占用（UTF-16 code units） */
  private totalSize(): number {
    let n = 0;
    for (const tagMap of this.store.values()) {
      for (const snap of tagMap.values()) {
        n += snap.content.length;
      }
    }
    return n;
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
