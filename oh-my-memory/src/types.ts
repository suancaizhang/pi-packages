/**
 * 公共类型定义
 */

/** 已知的知识目录类型（config.directories 的键） */
export type DirectoryKind =
  | "projects"
  | "tasks"
  | "patterns"
  | "decisions"
  | "domain"
  | "sessions";

/** 目录逻辑名 → 相对路径的映射 */
export type DirectoryMap = Record<DirectoryKind, string>;

/** 字符预算与选择上限 */
export interface Limits {
  /** 单轮新增记忆内容的字符上限 */
  maxInjectedChars: number;
  /** 单个知识文件可注入的字符上限 */
  maxFileChars: number;
  /** 普通相关知识最多注入的文件数 */
  maxRelatedFiles: number;
}

/** 生效配置（合并后的完整形态，字段全部可用） */
export interface MemoryConfig {
  /** 是否启用自动索引和注入。false 时命令仍可给出禁用原因 */
  enabled: boolean;
  /** 显式知识库根路径，绝对路径，为空时依赖自动发现 */
  knowledgeRoots: string[];
  /** 目录逻辑名 → 相对路径 */
  directories: DirectoryMap;
  /** 任务编号正则列表 */
  taskIdPatterns: string[];
  /** 预算与上限 */
  limits: Limits;
}

/** 配置合并的来源标记 */
export type ConfigSourceKind = "default" | "global" | "project";

/** 配置合并的单个来源 */
export interface ConfigSource {
  kind: ConfigSourceKind;
  /** 文件路径；default 来源为 undefined */
  path?: string;
  /** 是否成功加载（false 表示存在但被忽略/无效） */
  loaded: boolean;
  /** 未加载的原因（如“项目未受信任”“JSON 无效”） */
  reason?: string;
}

/** 合并配置的完整结果 */
export interface LoadedConfig {
  config: MemoryConfig;
  sources: ConfigSource[];
  /** 字段级诊断（非致命） */
  diagnostics: Diagnostic[];
}

/** 单条诊断消息 */
export interface Diagnostic {
  level: "info" | "warn" | "error";
  message: string;
  /** 相关的路径或字段位置 */
  location?: string;
}

/** Markdown 文件的索引记录 */
export interface CatalogEntry {
  /** 绝对路径 */
  absPath: string;
  /** 知识库根（绝对路径） */
  root: string;
  /** 相对知识库根的逻辑路径（POSIX 分隔符） */
  relPath: string;
  /** 知识类型（配置目录键） */
  kind: DirectoryKind;
  /** 文件名（不含目录） */
  fileName: string;
  /** 一级标题，取不到时为 undefined */
  title?: string;
  /** 解析后的 frontmatter 键值 */
  frontmatter: Record<string, string | string[]>;
  /** 项目名集合（来自 frontmatter 或路径） */
  projects: string[];
  /** 任务编号集合 */
  taskIds: string[];
  /** 标准化后的关键词集合（去重） */
  keywords: string[];
  /** 文件修改时间戳（ms） */
  mtimeMs: number;
  /** 文件大小（字节） */
  size: number;
  /** 内容版本，由 mtime 和 size 组合，值变化即视为文件变化 */
  version: string;
}

/** 目录索引 */
export interface Catalog {
  entries: CatalogEntry[];
  /** 索引期间产生的诊断（被覆盖、跳过等） */
  diagnostics: Diagnostic[];
}

/** 单条注入候选 */
export interface InjectionCandidate {
  entry: CatalogEntry;
  /** 候选类型（用于优先级与展示） */
  reason:
    | "project"
    | "task-context"
    | "task-prd"
    | "handoff"
    | "pattern"
    | "decision"
    | "domain";
  /** 是否为文件更新版本（true 表示会话中已注入过旧版本） */
  isUpdate: boolean;
  /** 展示给 LLM 的正文（可能已按 maxFileChars 截断） */
  body: string;
  /** 是否被截断 */
  truncated: boolean;
  /** 触发原因说明（如“意图词命中”“任务编号命中”），用于 status */
  hint?: string;
}

/** 发现结果 */
export interface DiscoveryResult {
  /** 当前项目根（Git 根或 cwd） */
  projectRoot: string;
  /** 当前项目名 */
  projectName: string;
  /** 是否位于 Git 仓库中 */
  inGitRepo: boolean;
  /** 生效知识库根，按优先级从低到高排序 [自动发现, ...knowledgeRoots] */
  knowledgeRoots: string[];
  /** 发现过程中的诊断 */
  diagnostics: Diagnostic[];
}
