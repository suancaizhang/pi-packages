/**
 * oh-my-lsp — 类型定义
 *
 * tsserver LRU 池 + 生成前 LSP 三件套上下文注入
 * 实现 ADR-0009 / ADR-0010 / ADR-0011 / ADR-0016 / ADR-0018
 */

/** LSP 位置 */
export interface LspPosition {
  line: number;       // 0-indexed
  character: number;  // 0-indexed
}

/** LSP 范围 */
export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

/** LSP 位置请求 */
export interface LspRequest {
  /** 文件路径（绝对路径） */
  filePath: string;
  /** 光标位置 */
  position: LspPosition;
  /** tsconfig.json 路径（用于确定实例） */
  tsconfigPath?: string;
}

/** 单个定义 */
export interface LspDefinition {
  filePath: string;
  range: LspRange;
  /** 定义处代码片段 */
  snippet: string;
}

/** 单个引用（使用现场） */
export interface LspReference {
  filePath: string;
  range: LspRange;
  /** 使用现场代码片段（上下各 3 行，ADR-0010） */
  snippet: string;
}

/** hover 签名信息 */
export interface LspHover {
  /** 签名文本 */
  signature: string;
  /** 文档注释 */
  documentation?: string;
}

/** LSP 三件套结果（ADR-0010） */
export interface LspContextResult {
  filePath: string;
  position: LspPosition;
  /** 跳转定义结果 */
  definitions: LspDefinition[];
  /** 查找引用结果（最多 N=5，同文件优先，ADR-0010） */
  references: LspReference[];
  /** hover 签名 */
  hover?: LspHover;
  /** LSP 查询是否降级（tsserver 不可用时） */
  degraded: boolean;
  /** 降级原因 */
  degradeReason?: string;
}

/** LSP 上下文块（注入 prompt 的格式，ADR-0010） */
export interface LspContextBlock {
  /** 注释行（如 `// src/foo.ts:12 - definition of foo`） */
  comment: string;
  /** 代码片段 */
  code: string;
}

/** tsserver 实例状态 */
export type TsserverStatus = "starting" | "ready" | "error" | "idle";

/** tsserver 实例描述 */
export interface TsserverInstance {
  /** tsconfig.json 路径 */
  tsconfigPath: string;
  /** 当前状态 */
  status: TsserverStatus;
  /** 最近一次访问时间戳（LRU 排序用，ADR-0018） */
  lastAccessAt: number;
  /** 最近一次访问的生成周期 ID（ADR-0018：同周期内多次调用不累加） */
  lastGenerationCycleId?: string;
}

/** LRU 池配置（ADR-0011） */
export interface LruPoolConfig {
  /** 最大活跃实例数（默认 3） */
  maxConcurrentServers: number;
  /** 空闲超时分钟数（默认 15） */
  idleTimeoutMinutes: number;
}
