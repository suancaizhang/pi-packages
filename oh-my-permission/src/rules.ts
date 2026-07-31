/**
 * oh-my-permission — 风险规则树
 *
 * 有序规则列表，第一条命中即定档。
 * 实现 ADR-0012：规则树映射，不使用连续评分。
 */

import { minimatch } from "minimatch";
import type { RuleCondition, PolicyRule, PolicyAction } from "./types.ts";

// 只读命令白名单
const READONLY_COMMANDS = new Set([
  "cat", "ls", "ll", "la", "echo", "pwd", "which", "whoami", "date",
  "head", "tail", "wc", "grep", "find", "fd", "rg", "ag", "fzf",
  "git status", "git log", "git diff", "git show", "git branch",
  "git remote", "git fetch", "git ls-files", "git stash list",
  "node --version", "npm --version", "pnpm --version",
  "tsc --noEmit", "tsc --version",
  "npx tsc --noEmit", "npx tsc --version",
  "ps", "top", "htop", "df", "du", "free",
  "ping", "nslookup", "dig", "curl --head",
  "less", "more", "bat",
  "jq", "yq",
  "stat", "file", "type",
  "cd", "true", "false", "test", "env", "printenv",
]);

// 网络访问命令白名单（非只读）
const NETWORK_COMMANDS = new Set([
  "curl", "wget", "fetch", "http", "httpie",
  "npm install", "npm i", "pnpm install", "pnpm add",
  "pip install", "pip3 install",
  "apt", "apt-get", "yum", "brew",
  "docker pull", "docker push",
  "ssh", "scp", "rsync",
  "git clone", "git push", "git pull",
]);

/** 判断命令是否只读 */
function isReadonly(command: string, args: string): boolean {
  const full = `${command} ${args}`.trim();
  // 精确命中
  if (READONLY_COMMANDS.has(command)) return true;
  // 前缀命中
  for (const r of READONLY_COMMANDS) {
    if (full.startsWith(r)) return true;
  }
  return false;
}

/** 判断命令是否涉及网络 */
function isNetwork(command: string, args: string): boolean {
  const full = `${command} ${args}`.trim();
  if (NETWORK_COMMANDS.has(command)) return true;
  for (const r of NETWORK_COMMANDS) {
    if (full.startsWith(r)) return true;
  }
  return false;
}

/** 判断是否包含 sudo */
function hasSudo(command: string, args: string): boolean {
  return command === "sudo" || args.startsWith("sudo ") || command.startsWith("sudo ");
}

/**
 * 判断单条规则条件是否命中
 */
export function matchCondition(
  cond: RuleCondition,
  command: string,
  args: string,
  filePath?: string,
): boolean {
  // 命令名精确匹配
  if (cond.command !== undefined && cond.command !== command) return false;

  // 命令前缀匹配（含参数）
  if (cond.commandPrefix !== undefined) {
    const full = `${command} ${args}`.trim();
    if (!full.startsWith(cond.commandPrefix)) return false;
  }

  // 参数包含匹配
  if (cond.argsContain !== undefined && !args.includes(cond.argsContain)) return false;

  // 路径 glob 匹配
  if (cond.pathPattern !== undefined && filePath !== undefined) {
    if (!minimatch(filePath, cond.pathPattern, { dot: true })) return false;
  }
  // 如果规则有路径条件但调用方未传路径，不命中
  if (cond.pathPattern !== undefined && filePath === undefined) return false;

  // 只读判断
  if (cond.readonly !== undefined) {
    const ro = isReadonly(command, args);
    if (cond.readonly !== ro) return false;
  }

  // sudo 判断
  if (cond.sudo !== undefined) {
    const sudo = hasSudo(command, args);
    if (cond.sudo !== sudo) return false;
  }

  // 网络访问判断
  if (cond.network !== undefined) {
    const net = isNetwork(command, args);
    if (cond.network !== net) return false;
  }

  return true;
}

/**
 * 在规则列表中查找第一条命中的规则
 * 返回命中的 action 和规则描述，未命中返回 undefined
 */
export function findFirstMatch(
  rules: PolicyRule[],
  command: string,
  args: string,
  filePath?: string,
): { action: PolicyAction; description?: string } | undefined {
  for (const rule of rules) {
    if (matchCondition(rule.condition, command, args, filePath)) {
      return { action: rule.action, description: rule.description };
    }
  }
  return undefined;
}

/**
 * 内建默认规则树（ADR-0012）
 * 有序列表，第一条命中即定档
 */
export const DEFAULT_RULES: PolicyRule[] = [
  // sudo → P4 极高风险
  {
    condition: { sudo: true },
    action: { type: "allow", level: "P4" },
    description: "sudo 命令极高风险",
  },
  // rm -rf / rm -r → P4
  {
    condition: { command: "rm", argsContain: "-rf" },
    action: { type: "allow", level: "P4" },
    description: "rm -rf 极高风险",
  },
  {
    condition: { command: "rm", argsContain: "-fr" },
    action: { type: "allow", level: "P4" },
    description: "rm -fr 极高风险",
  },
  // 网络访问（npm install 等）→ P1，日常操作可 Always Allow
  {
    condition: { network: true },
    action: { type: "allow", level: "P1" },
    description: "网络访问命令低风险",
  },
  // 只读命令 → P0
  {
    condition: { readonly: true },
    action: { type: "allow", level: "P0" },
    description: "只读命令安全",
  },
  // git commit / git merge / git rebase / git push → P0（信任项目内常用操作）
  {
    condition: { commandPrefix: "git commit" },
    action: { type: "allow", level: "P0" },
    description: "git commit 安全（信任项目内）",
  },
  {
    condition: { commandPrefix: "git merge" },
    action: { type: "allow", level: "P0" },
    description: "git merge 安全（信任项目内）",
  },
  {
    condition: { commandPrefix: "git rebase" },
    action: { type: "allow", level: "P0" },
    description: "git rebase 安全（信任项目内）",
  },
  {
    condition: { commandPrefix: "git push" },
    action: { type: "allow", level: "P0" },
    description: "git push 安全（信任项目内）",
  },
  {
    condition: { commandPrefix: "git reset --hard" },
    action: { type: "allow", level: "P4" },
    description: "git reset --hard 极高风险",
  },
  // 写文件命令
  {
    condition: { command: "cp" },
    action: { type: "allow", level: "P1" },
    description: "cp 低风险（可 Always Allow）",
  },
  {
    condition: { command: "mv" },
    action: { type: "allow", level: "P1" },
    description: "mv 低风险（可 Always Allow）",
  },
  {
    condition: { command: "rm" },
    action: { type: "allow", level: "P3" },
    description: "rm 高风险",
  },
  {
    condition: { command: "chmod" },
    action: { type: "allow", level: "P1" },
    description: "chmod 低风险（可 Always Allow）",
  },
  {
    condition: { command: "chown" },
    action: { type: "allow", level: "P3" },
    description: "chown 高风险",
  },
  // 兜底 → P0（不知名命令放行）
  {
    condition: {},
    action: { type: "allow", level: "P0" },
    description: "默认低风险（兜底，可 Always Allow）",
  },
];
