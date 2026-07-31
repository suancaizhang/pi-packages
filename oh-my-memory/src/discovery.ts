/**
 * 项目根与知识库发现。
 *
 * 规则：
 *   - 项目根优先取 Git 仓库根，回退到 cwd
 *   - 项目名取项目根目录名
 *   - 从项目根向上逐级查找 knowledge/，找到第一个即止
 *   - 与显式 knowledgeRoots 合并去重
 *   - 索引越大优先级越高：[自动发现, ...knowledgeRoots]
 */

import { execSync } from "node:child_process";
import { statSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import type { Diagnostic, DiscoveryResult } from "./types.ts";

export interface DiscoverOptions {
  /** 起始工作目录 */
  cwd: string;
  /** 用户显式配置的知识库根 */
  knowledgeRoots: string[];
}

/**
 * 执行发现流程，返回项目根、项目名和合并后的知识库根列表。
 */
export function discover(opts: DiscoverOptions): DiscoveryResult {
  const diagnostics: Diagnostic[] = [];

  const git = detectGitRoot(opts.cwd);
  const projectRoot = git ?? opts.cwd;
  const inGitRepo = git !== undefined;
  const projectName = basename(projectRoot);

  // 从项目根向上找 knowledge/
  const autoRoot = findKnowledgeRoot(projectRoot);
  const roots: string[] = [];
  if (autoRoot) {
    roots.push(autoRoot);
  }

  // 合并显式配置，去重，非法项记录诊断
  for (const r of opts.knowledgeRoots) {
    const abs = resolve(r);
    if (!isDirectory(abs)) {
      diagnostics.push({
        level: "warn",
        message: "knowledgeRoots 项不存在或不是目录，已忽略",
        location: abs,
      });
      continue;
    }
    if (!roots.includes(abs)) {
      roots.push(abs);
    }
  }

  return {
    projectRoot,
    projectName,
    inGitRepo,
    knowledgeRoots: roots,
    diagnostics,
  };
}

/** 检测 Git 仓库根目录，非仓库或命令失败返回 undefined */
function detectGitRoot(cwd: string): string | undefined {
  try {
    const out = execSync("git rev-parse --show-toplevel", {
      cwd,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const line = out.trim();
    return line ? line : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 从 start 向上逐级查找第一个存在的 knowledge/ 目录。
 * 找到即止，不继续向上遍历。
 */
export function findKnowledgeRoot(start: string): string | undefined {
  let current = resolve(start);
  while (true) {
    const candidate = resolve(current, "knowledge");
    if (isDirectory(candidate)) {
      return candidate;
    }
    const parent = dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}

function isDirectory(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}
