/**
 * 知识库目录扫描与增量索引。
 *
 * 只处理 Markdown 文件；排除隐藏目录/文件、超大文件、非配置目录。
 * 多知识库根同 relPath 时按合并顺序保留高优先级来源（后来居上）。
 */

import { readFileSync, readdirSync, statSync, Stats } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import type {
  Catalog,
  CatalogEntry,
  Diagnostic,
  DirectoryKind,
  DirectoryMap,
  MemoryConfig,
} from "./types.ts";
import { parseFrontmatter } from "./frontmatter.ts";
import { tokenize, uniqTokens } from "./tokenize.ts";

/** 单文件最大字节数，超出跳过（防御性上限，独立于 maxFileChars） */
const MAX_FILE_BYTES = 1024 * 1024; // 1 MiB

export interface BuildCatalogOptions {
  /** 知识库根，按合并顺序（低→高优先级） */
  knowledgeRoots: string[];
  /** 生效配置 */
  config: MemoryConfig;
  /** 可选：复用旧索引以避免重复读取未变化文件 */
  previous?: Catalog;
}

/**
 * 从零或增量构建整个 catalog。
 * previous 用于对比 version：文件版本一致时跳过重新读取。
 */
export function buildCatalog(opts: BuildCatalogOptions): Catalog {
  const diagnostics: Diagnostic[] = [];
  const byRel = new Map<string, CatalogEntry>();
  const prevByAbs = new Map<string, CatalogEntry>();
  if (opts.previous) {
    for (const e of opts.previous.entries) {
      prevByAbs.set(e.absPath, e);
    }
  }

  // 反向映射：相对目录 → kind（供路径判断）
  const dirToKind = new Map<string, DirectoryKind>();
  for (const key of Object.keys(opts.config.directories) as Array<keyof DirectoryMap>) {
    const relDir = opts.config.directories[key];
    dirToKind.set(relDir, key);
  }

  for (const root of opts.knowledgeRoots) {
    for (const [dirKey, relDir] of Object.entries(opts.config.directories)) {
      const kind = dirKey as DirectoryKind;
      const absDir = join(root, relDir);
      walkMarkdown(absDir, (absPath, stats) => {
        if (stats.size > MAX_FILE_BYTES) {
          diagnostics.push({
            level: "info",
            message: `跳过超大文件（>${MAX_FILE_BYTES} bytes）`,
            location: absPath,
          });
          return;
        }
        const rel = relative(root, absPath).split(sep).join("/");
        const version = `${stats.mtimeMs}:${stats.size}`;
        const previous = prevByAbs.get(absPath);
        let entry: CatalogEntry;
        if (previous && previous.version === version && previous.kind === kind) {
          entry = previous;
        } else {
          entry = readEntry(absPath, root, rel, kind, stats, diagnostics);
        }
        // 覆盖策略：低优先级先写入，高优先级覆盖并记录
        const existing = byRel.get(rel);
        if (existing) {
          diagnostics.push({
            level: "info",
            message: `逻辑路径 ${rel} 被高优先级根覆盖`,
            location: `${existing.absPath} ← ${entry.absPath}`,
          });
        }
        byRel.set(rel, entry);
      }, diagnostics);
    }
  }

  return {
    entries: [...byRel.values()],
    diagnostics,
  };
}

/** 递归遍历目录下的 Markdown 文件；跳过隐藏项和非常规文件 */
function walkMarkdown(
  dir: string,
  visit: (absPath: string, stats: Stats) => void,
  diagnostics: Diagnostic[],
): void {
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    diagnostics.push({
      level: "warn",
      message: `无法读取目录: ${(err as Error).message}`,
      location: dir,
    });
    return;
  }
  for (const dirent of entries) {
    // 跳过隐藏项
    if (dirent.name.startsWith(".")) continue;
    const abs = join(dir, dirent.name);
    // 只处理常规文件与目录，符号链接直接跳过（避免越界与循环）
    if (dirent.isSymbolicLink()) continue;
    if (dirent.isDirectory()) {
      walkMarkdown(abs, visit, diagnostics);
      continue;
    }
    if (!dirent.isFile()) continue;
    if (!isMarkdown(dirent.name)) continue;
    let stats: Stats;
    try {
      stats = statSync(abs);
    } catch (err) {
      diagnostics.push({
        level: "warn",
        message: `stat 失败: ${(err as Error).message}`,
        location: abs,
      });
      continue;
    }
    visit(abs, stats);
  }
}

function isMarkdown(name: string): boolean {
  return /\.(md|markdown)$/i.test(name);
}

/** 读取并解析单个文件，构造 CatalogEntry */
function readEntry(
  absPath: string,
  root: string,
  relPath: string,
  kind: DirectoryKind,
  stats: Stats,
  diagnostics: Diagnostic[],
): CatalogEntry {
  let content = "";
  try {
    content = readFileSync(absPath, "utf-8");
  } catch (err) {
    diagnostics.push({
      level: "warn",
      message: `读取失败: ${(err as Error).message}`,
      location: absPath,
    });
  }
  const fm = parseFrontmatter(content);
  for (const w of fm.warnings) {
    diagnostics.push({
      level: "info",
      message: `frontmatter: ${w}`,
      location: absPath,
    });
  }
  const body = content.slice(fm.bodyStart);
  const title = extractTitle(body);
  const fileName = basename(absPath);

  // 项目名集合：frontmatter.project / related_projects / projects
  const projects = new Set<string>();
  for (const key of ["project", "related_projects", "projects"]) {
    const val = fm.data[key];
    if (Array.isArray(val)) {
      for (const s of val) projects.add(s);
    } else if (typeof val === "string" && val.length > 0) {
      projects.add(val);
    }
  }
  // projects/<name>.md 的文件名本身也算项目
  if (kind === "projects") {
    projects.add(basename(fileName, ".md").replace(/\.markdown$/i, ""));
  }
  // sessions/<name>/... 中 <name> 也算项目
  if (kind === "sessions") {
    const parts = relPath.split("/");
    // 相对根的路径首段是 directories.sessions（如 "sessions"），第二段是项目名
    if (parts.length >= 3) {
      projects.add(parts[1]!);
    }
  }

  // 任务编号集合：frontmatter.task/tasks 显式声明 + 路径与文件名中的匹配
  const taskIds = new Set<string>();
  for (const key of ["task", "tasks", "issue", "jira"]) {
    const val = fm.data[key];
    if (Array.isArray(val)) {
      for (const s of val) if (s) taskIds.add(s);
    } else if (typeof val === "string" && val.length > 0) {
      taskIds.add(val);
    }
  }
  // tasks/<taskId>/context.md 里 <taskId> 也算
  if (kind === "tasks") {
    const parts = relPath.split("/");
    if (parts.length >= 3) {
      taskIds.add(parts[1]!);
    }
  }

  // 关键词：文件名 + 标题 + frontmatter 值 + 正文
  const tokens: string[] = [];
  tokens.push(...tokenize(fileName));
  if (title) tokens.push(...tokenize(title));
  for (const val of Object.values(fm.data)) {
    if (Array.isArray(val)) {
      for (const s of val) tokens.push(...tokenize(s));
    } else {
      tokens.push(...tokenize(val));
    }
  }
  tokens.push(...tokenize(body));
  const keywords = uniqTokens(tokens);

  return {
    absPath,
    root,
    relPath,
    kind,
    fileName,
    title,
    frontmatter: fm.data,
    projects: [...projects],
    taskIds: [...taskIds],
    keywords,
    mtimeMs: stats.mtimeMs,
    size: stats.size,
    version: `${stats.mtimeMs}:${stats.size}`,
  };
}

/** 提取正文中第一个 `#` 一级标题 */
function extractTitle(body: string): string | undefined {
  const lines = body.split(/\r?\n/);
  for (const line of lines) {
    const m = line.match(/^\s*#\s+(.+?)\s*$/);
    if (m) return m[1]!.trim();
    // 遇到非空非标题的正文，认为没有标题
    if (line.trim() && !line.startsWith("#")) return undefined;
  }
  return undefined;
}

/**
 * 按 kind 分组返回。
 */
export function groupByKind(catalog: Catalog): Record<DirectoryKind, CatalogEntry[]> {
  const out: Record<DirectoryKind, CatalogEntry[]> = {
    projects: [],
    tasks: [],
    patterns: [],
    decisions: [],
    domain: [],
    sessions: [],
  };
  for (const e of catalog.entries) {
    out[e.kind].push(e);
  }
  return out;
}
