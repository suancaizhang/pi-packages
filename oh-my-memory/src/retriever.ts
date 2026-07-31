/**
 * 本地关键词检索。
 *
 * 输入：当前提示、项目名、任务编号、目录索引。
 * 输出：带分数与命中原因的候选列表，只包含 patterns/decisions/domain 三种类型。
 *
 * 评分信号（可解释、可测试）：
 *   S_task     — 任务编号在 taskIds 集合中精确命中
 *   S_project  — 当前项目名在 projects 集合中命中
 *   S_titleName — 查询词在文件名或标题中命中
 *   S_body     — 查询词与 keywords 集合重合
 *   S_mtime    — 最近修改时间弱因子
 */

import type { CatalogEntry, DirectoryKind, MemoryConfig } from "./types.ts";
import { STOPWORDS, tokenize, uniqTokens } from "./tokenize.ts";

/** 只在这三类目录中检索普通相关知识 */
const RELATED_KINDS: ReadonlySet<DirectoryKind> = new Set(["patterns", "decisions", "domain"]);

/** 最低分数阈值：低于此值的候选直接丢弃 */
export const MIN_SCORE = 1.0;

/** 单个信号的权重 */
const W = {
  task: 100,
  project: 20,
  titleName: 5,
  body: 1,
  bodyStopword: 0.2,
  mtime: 0.5, // 最大值 0.5，不会盖过其它信号
} as const;

export interface QueryInput {
  prompt: string;
  projectName: string;
  taskIds: string[];
  /** 当前时间戳，用于 mtime 归一化 */
  now?: number;
}

export interface ScoredCandidate {
  entry: CatalogEntry;
  score: number;
  hits: {
    task?: string[];
    project?: string[];
    titleName?: string[];
    body?: string[];
  };
}

/**
 * 构造查询词元集合：中英文标准化 + 去重。
 * 项目名、任务编号一并放入以便命中。
 */
export function buildQueryTokens(input: QueryInput): string[] {
  const raw = [input.prompt, input.projectName, ...input.taskIds].join(" ");
  return uniqTokens(tokenize(raw));
}

export interface RetrieveOptions {
  query: QueryInput;
  entries: CatalogEntry[];
  config: MemoryConfig;
}

/**
 * 执行检索并返回按分数排序的候选。
 * 只从 patterns/decisions/domain 中选，最多返回 maxRelatedFiles 个高于阈值的结果。
 */
export function retrieve(opts: RetrieveOptions): ScoredCandidate[] {
  const tokens = buildQueryTokens(opts.query);
  const tokenSet = new Set(tokens);
  const now = opts.query.now ?? Date.now();
  const results: ScoredCandidate[] = [];

  for (const entry of opts.entries) {
    if (!RELATED_KINDS.has(entry.kind)) continue;

    let score = 0;
    const hits: ScoredCandidate["hits"] = {};

    // 1. 任务编号精确命中
    const taskHits = opts.query.taskIds.filter(t => entry.taskIds.includes(t));
    if (taskHits.length > 0) {
      score += W.task * taskHits.length;
      hits.task = taskHits;
    }

    // 2. 项目名命中（当前项目 + frontmatter）
    if (opts.query.projectName && entry.projects.includes(opts.query.projectName)) {
      score += W.project;
      hits.project = [opts.query.projectName];
    }

    // 3. 文件名与标题命中
    const nameTokens = new Set(tokenize(entry.fileName));
    if (entry.title) {
      for (const t of tokenize(entry.title)) nameTokens.add(t);
    }
    const nameHits: string[] = [];
    for (const t of tokens) {
      if (nameTokens.has(t)) nameHits.push(t);
    }
    if (nameHits.length > 0) {
      score += W.titleName * nameHits.length;
      hits.titleName = nameHits;
    }

    // 4. 正文关键词重合（停用词降权）
    const bodyHits: string[] = [];
    let bodyContribution = 0;
    const entryKeywords = new Set(entry.keywords);
    for (const t of tokens) {
      if (nameTokens.has(t)) continue; // 已计入 titleName
      if (!entryKeywords.has(t)) continue;
      bodyHits.push(t);
      bodyContribution += STOPWORDS.has(t) ? W.bodyStopword : W.body;
    }
    if (bodyHits.length > 0) {
      score += bodyContribution;
      hits.body = bodyHits;
    }

    // 5. mtime 弱因子（越新越高，最多 W.mtime）
    // 半衰期约 7 天
    const ageMs = Math.max(0, now - entry.mtimeMs);
    const halfLifeMs = 7 * 24 * 60 * 60 * 1000;
    const decay = Math.pow(0.5, ageMs / halfLifeMs);
    if (score > 0) {
      score += W.mtime * decay;
    }

    if (score < MIN_SCORE) continue;
    results.push({ entry, score, hits });
    // 静默忽略 tokenSet（保留以便后续扩展精确/短语匹配）
    void tokenSet;
  }

  // 排序：分数降序；同分按 titleName 命中数 > project 命中 > 相对路径字典序
  results.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const nameA = a.hits.titleName?.length ?? 0;
    const nameB = b.hits.titleName?.length ?? 0;
    if (nameA !== nameB) return nameB - nameA;
    const projA = a.hits.project?.length ?? 0;
    const projB = b.hits.project?.length ?? 0;
    if (projA !== projB) return projB - projA;
    return a.entry.relPath.localeCompare(b.entry.relPath);
  });

  return results.slice(0, opts.config.limits.maxRelatedFiles);
}
