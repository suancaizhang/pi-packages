/**
 * oh-my-hashline — 类型定义
 *
 * Hashline 补丁编辑协议核心类型
 * 实现 ADR-0006 / ADR-0007 / ADR-0008
 */

/** chunk 粒度层级（ADR-0007） */
export type ChunkGranularity = "function" | "toplevel" | "fixed-lines";

/** 单个 chunk */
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
  /** chunk 列表（按行序） */
  chunks: Chunk[];
  /** 实际使用的粒度（降级后的） */
  granularity: ChunkGranularity;
}

/** 单个补丁块（ADR-0006） */
export interface PatchBlock {
  /** 目标 chunk hash */
  chunkHash: string;
  /** SEARCH 片段（必须在 chunk 内唯一精确匹配） */
  search: string;
  /** REPLACE 片段 */
  replace: string;
}

/** 补丁应用请求 */
export interface PatchRequest {
  /** 目标文件路径 */
  filePath: string;
  /** 提交补丁时的整文件 hash（用于两级冲突判定快速路径） */
  fileHash: string;
  /** 补丁块列表 */
  blocks: PatchBlock[];
}

/** 补丁应用结果 */
export type PatchResult =
  | { ok: true; newContent: string; newFileHash: string }
  | { ok: false; error: PatchError };

/** 补丁错误类型 */
export type PatchError =
  | { type: "file-not-found"; filePath: string }
  | { type: "file-hash-mismatch"; expected: string; actual: string }
  | { type: "chunk-not-found"; chunkHash: string }
  | { type: "chunk-hash-mismatch"; chunkHash: string; expected: string; actual: string }
  | { type: "search-not-found"; chunkHash: string; search: string }
  | { type: "search-ambiguous"; chunkHash: string; search: string; matchCount: number }
  | { type: "fuzzy-match-failed"; chunkHash: string; search: string }
  | { type: "apply-error"; message: string };

/** Hashline wire format 解析结果 */
export interface ParsedPatch {
  blocks: PatchBlock[];
  /** 解析警告 */
  warnings: string[];
}
