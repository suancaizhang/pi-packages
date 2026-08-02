/**
 * oh-my-hashline — 类型定义 v2
 *
 * 借鉴 omp hashline 设计：
 * - 行号锚点替代纯文本 SEARCH
 * - 短 tag（4 hex）替代 32 字符 chunk hash
 * - 多操作类型（SWAP / DEL / INS）
 * - SnapshotStore 抽象
 * - Seen-line guard
 */

// ── 分块相关（保留，用于 chunk 工具展示） ────────────────────────────────────

/** chunk 粒度层级 */
export type ChunkGranularity = "function" | "toplevel" | "fixed-lines";

/** 单个 chunk（分块工具返回用） */
export interface Chunk {
  /** chunk 内容 hash（SHA-256 前 16 字节 hex） */
  hash: string;
  /** chunk 内容 */
  content: string;
  /** 起始行（1-indexed） */
  startLine: number;
  /** 结束行（1-indexed，含） */
  endLine: number;
  /** 实际使用的粒度 */
  granularity: ChunkGranularity;
  /** 符号名（函数级/顶层级时有值） */
  symbolName?: string;
}

/** 文件分块结果 */
export interface ChunkedFile {
  /** 文件路径 */
  filePath: string;
  /** 整文件 hash */
  fileHash: string;
  /** 短 tag（4 hex） */
  tag: string;
  /** chunk 列表（按行序） */
  chunks: Chunk[];
  /** 实际使用的粒度（降级后的） */
  granularity: ChunkGranularity;
}

// ── 补丁操作类型（借鉴 omp） ─────────────────────────────────────────────

/** SWAP N.=M: — 替换 N 到 M 行（含）为 body 行 */
export interface SwapEdit {
  kind: "swap";
  /** 起始行（1-indexed，原始文件） */
  startLine: number;
  /** 结束行（1-indexed，含，原始文件） */
  endLine: number;
  /** 替换内容行 */
  body: string[];
}

/** DEL N.=M — 删除 N 到 M 行（含），无 body */
export interface DeleteEdit {
  kind: "delete";
  startLine: number;
  endLine: number;
}

/** INS.PRE N: — 在 N 行前插入 body */
export interface InsertBeforeEdit {
  kind: "insert-before";
  anchorLine: number;
  body: string[];
}

/** INS.POST N: — 在 N 行后插入 body */
export interface InsertAfterEdit {
  kind: "insert-after";
  anchorLine: number;
  body: string[];
}

/** INS.HEAD: — 在文件头部插入 body */
export interface InsertHeadEdit {
  kind: "insert-head";
  body: string[];
}

/** INS.TAIL: — 在文件尾部插入 body */
export interface InsertTailEdit {
  kind: "insert-tail";
  body: string[];
}

/** 所有编辑操作 */
export type Edit = SwapEdit | DeleteEdit | InsertBeforeEdit | InsertAfterEdit | InsertHeadEdit | InsertTailEdit;

// ── 补丁 Section（对应 omp 的 [PATH#TAG]） ──────────────────────────────────

/** 解析后的单个文件补丁 section */
export interface PatchSection {
  /** 文件路径 */
  path: string;
  /** 快照 tag（4 hex） */
  tag: string;
  /** 编辑操作列表 */
  edits: Edit[];
}

/** 完整补丁解析结果 */
export interface ParsedPatch {
  sections: PatchSection[];
  /** 解析警告 */
  warnings: string[];
}

// ── Snapshot Store 抽象（借鉴 omp） ──────────────────────────────────────

/** 快照记录 */
export interface Snapshot {
  /** 文件路径 */
  path: string;
  /** 归一化后的完整文件内容 */
  content: string;
  /** 内容 hash（完整 SHA-256 hex） */
  contentHash: string;
  /** 短 tag（4 hex） */
  tag: string;
  /** 模型看过的行号集合（seen-line guard） */
  seenLines: Set<number>;
  /**
   * 逐行 context hash（可选，record 时自动计算）。
   * lineHashes[i] = hash(lines[i-1] + lines[i] + lines[i+1])（6 hex）
   * 长度与 content.split("\n") 一致。
   * 用途：stale 分支的逐行校验兜底——若编辑涉及行的 hash 在 current 中仍能找到→可安全应用，无需 3-way merge。
   */
  lineHashes?: string[];
  /** 记录时间 */
  recordedAt: number;
}

/** 快照存储接口 */
export interface SnapshotStore {
  /** 记录快照，返回 tag */
  record(path: string, content: string, seenLines?: Set<number>): string;
  /** 通过 path + tag 解析快照 */
  resolve(path: string, tag: string): Snapshot | undefined;
  /** 获取指定文件的最新快照 */
  latest(path: string): Snapshot | undefined;
  /** 获取指定文件的所有快照（newest-first，用于 recovery 逐个尝试）*/
  versions(path: string): Snapshot[];
  /** 标记行为已见 */
  markSeen(path: string, tag: string, lines: number[]): void;
}

// ── 应用结果 ──────────────────────────────────────────────────────────────

/** 单 section 应用结果 */
export interface SectionResult {
  path: string;
  /** 操作类型 */
  op: "update" | "noop";
  /** 新内容 */
  newContent: string;
  /** 新 tag */
  newTag: string;
  /** 警告 */
  warnings: string[];
}

/** 完整补丁应用结果 */
export type PatchResult =
  | { ok: true; sections: SectionResult[] }
  | { ok: false; error: PatchError };

/** 补丁错误类型 */
export type PatchError =
  | { type: "file-not-found"; path: string }
  | { type: "stale-tag"; path: string; expectedTag: string; actualTag: string; hint: string }
  | { type: "line-out-of-bounds"; path: string; line: number; totalLines: number }
  | { type: "unseen-line"; path: string; line: number; hint: string }
  | { type: "parse-error"; message: string }
  | { type: "apply-error"; path: string; message: string }
  | { type: "noop-loop"; path: string; count: number; hint: string }
  | { type: "invalid-patch"; path: string; line: string; reason: string; hint: string };

// ── 向后兼容（旧 chunk-hash 格式） ───────────────────────────────────────

/** 旧格式补丁块（向后兼容 v1） */
export interface LegacyPatchBlock {
  chunkHash: string;
  search: string;
  replace: string;
}

/** 旧格式补丁请求 */
export interface LegacyPatchRequest {
  filePath: string;
  fileHash: string;
  blocks: LegacyPatchBlock[];
}

/** 旧格式应用结果 */
export type LegacyPatchResult =
  | { ok: true; newContent: string; newFileHash: string }
  | { ok: false; error: LegacyPatchError };

export type LegacyPatchError =
  | { type: "file-not-found"; filePath: string }
  | { type: "file-hash-mismatch"; expected: string; actual: string }
  | { type: "chunk-not-found"; chunkHash: string }
  | { type: "chunk-hash-mismatch"; chunkHash: string; expected: string; actual: string }
  | { type: "search-not-found"; chunkHash: string; search: string }
  | { type: "search-ambiguous"; chunkHash: string; search: string; matchCount: number }
  | { type: "fuzzy-match-failed"; chunkHash: string; search: string }
  | { type: "apply-error"; message: string };
