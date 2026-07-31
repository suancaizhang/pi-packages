/**
 * 写回候选的 JSON schema 校验与路径校验。
 */

import { existsSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type { DirectoryKind, DirectoryMap } from "./types.ts";

export type CandidateKind = "project" | "task" | "pattern" | "decision" | "handoff";
export type CandidateMode = "create" | "update";

export interface WriteCandidate {
  kind: CandidateKind;
  target: string; // 逻辑相对路径（相对某个知识库根）
  mode: CandidateMode;
  content: string;
  reason: string;
}

export interface ParseResult {
  ok: true;
  candidate: WriteCandidate;
}

export interface ParseError {
  ok: false;
  error: string;
}

/**
 * 从模型自由文本中提取 JSON。
 * 支持：
 *   - 直接 JSON 文本
 *   - ```json …``` 或 ``` …``` 包裹
 */
export function extractJson(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("```")) return trimmed;
  const m = trimmed.match(/^```(?:json)?\s*\n([\s\S]*?)\n```$/);
  if (!m) return trimmed;
  return m[1]!.trim();
}

const ALLOWED_KINDS: ReadonlySet<CandidateKind> = new Set([
  "project", "task", "pattern", "decision", "handoff",
]);
const ALLOWED_MODES: ReadonlySet<CandidateMode> = new Set(["create", "update"]);

/**
 * 解析并校验模型输出。
 * 不通过时返回 { ok: false, error }。
 */
export function parseCandidate(raw: string): ParseResult | ParseError {
  const json = extractJson(raw);
  let obj: unknown;
  try {
    obj = JSON.parse(json);
  } catch (e) {
    return { ok: false, error: `JSON 解析失败: ${(e as Error).message}` };
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return { ok: false, error: "候选必须是 JSON 对象" };
  }
  const o = obj as Record<string, unknown>;
  if (typeof o.kind !== "string" || !ALLOWED_KINDS.has(o.kind as CandidateKind)) {
    return { ok: false, error: `kind 非法: ${String(o.kind)}` };
  }
  if (typeof o.target !== "string" || o.target.length === 0) {
    return { ok: false, error: "target 必须是非空字符串" };
  }
  if (typeof o.mode !== "string" || !ALLOWED_MODES.has(o.mode as CandidateMode)) {
    return { ok: false, error: `mode 非法: ${String(o.mode)}` };
  }
  if (typeof o.content !== "string") {
    return { ok: false, error: "content 必须是字符串" };
  }
  if (typeof o.reason !== "string") {
    return { ok: false, error: "reason 必须是字符串" };
  }
  return {
    ok: true,
    candidate: {
      kind: o.kind as CandidateKind,
      target: o.target,
      mode: o.mode as CandidateMode,
      content: o.content,
      reason: o.reason,
    },
  };
}

/** 期望的目录 kind → CandidateKind 映射（handoff 归 sessions） */
export function dirKindFor(kind: CandidateKind): DirectoryKind {
  switch (kind) {
    case "project": return "projects";
    case "task": return "tasks";
    case "pattern": return "patterns";
    case "decision": return "decisions";
    case "handoff": return "sessions";
  }
}

export interface ResolveTargetOptions {
  candidate: WriteCandidate;
  directories: DirectoryMap;
  /** 知识库根，按优先级从低到高排列；create 使用最高优先级根 */
  knowledgeRoots: string[];
  /** 可选：当前项目名，用于 handoff 目标一致性校验 */
  projectName?: string;
}

export interface ResolveTargetResult {
  ok: true;
  absPath: string;
  root: string;
  /** 目标目录 kind 期望值 */
  expectedKind: DirectoryKind;
}

export interface ResolveTargetError {
  ok: false;
  error: string;
}

/**
 * 校验并解析目标路径：
 *   - 相对路径 & 不含 ..
 *   - 落在配置目录映射对应的 kind 前缀下
 *   - update 目标必须已存在
 *   - create 目标必须不存在
 *   - 落在某个知识库根内
 *
 * 额外：handoff 必须是合法的 sessions/<projectName>/handoff_YYYYMMDD_HHmm_<slug>.md 模式
 * 并且与传入的 projectName 一致（若提供）。
 */
export function resolveTarget(
  opts: ResolveTargetOptions,
): ResolveTargetResult | ResolveTargetError {
  const { candidate, directories, knowledgeRoots } = opts;
  if (knowledgeRoots.length === 0) {
    return { ok: false, error: "没有可用的知识库根" };
  }
  if (isAbsolute(candidate.target) || candidate.target.includes("..")) {
    return { ok: false, error: `target 必须是相对路径且不含 ..: ${candidate.target}` };
  }
  const expectedKind = dirKindFor(candidate.kind);
  const relDir = directories[expectedKind];
  const prefix = `${relDir.replace(/\/+$/, "")}/`;
  if (!candidate.target.startsWith(prefix)) {
    return {
      ok: false,
      error: `${candidate.kind} 的 target 必须落在 ${prefix} 下: ${candidate.target}`,
    };
  }

  // handoff 专属格式校验
  if (candidate.kind === "handoff") {
    if (candidate.mode !== "create") {
      return { ok: false, error: `handoff 必须为 mode: create` };
    }
    const pattern = /^([^\/]+)\/([^\/]+)\/(handoff_\d{8}_\d{4}_[^\/]+\.md)$/;
    const rel = candidate.target;
    const m = rel.match(pattern);
    if (!m) {
      return { ok: false, error: `handoff target 格式错误: ${rel}` };
    }
    if (opts.projectName && m[2] !== opts.projectName) {
      return { ok: false, error: `handoff target 项目名不一致：期望 ${opts.projectName}，实际 ${m[2]}` };
    }
  }

  // 尝试所有 root：update 优先命中已存在的路径；create 使用最高优先级根
  if (candidate.mode === "update") {
    for (const root of [...knowledgeRoots].reverse()) {
      const abs = resolve(root, candidate.target);
      if (!abs.startsWith(root)) continue;
      if (existsSync(abs) && statSync(abs).isFile()) {
        return { ok: true, absPath: abs, root, expectedKind };
      }
    }
    return { ok: false, error: `update 目标不存在于任何知识库根: ${candidate.target}` };
  }

  // create：使用最高优先级根（数组末尾）
  const root = knowledgeRoots[knowledgeRoots.length - 1]!;
  const abs = resolve(root, candidate.target);
  if (!abs.startsWith(root)) {
    return { ok: false, error: `target 越界知识库根: ${candidate.target}` };
  }
  if (existsSync(abs)) {
    return { ok: false, error: `create 目标已存在: ${candidate.target}` };
  }
  return { ok: true, absPath: abs, root, expectedKind };
}

/** 内部使用：把 target 拼到指定 root */
export function joinTarget(root: string, target: string): string {
  return join(root, target);
}
