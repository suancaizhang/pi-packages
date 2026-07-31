/**
 * 配置加载与合并。
 *
 * 三层来源：内置默认 → 全局 → 项目（受信任才加载）。
 * 使用 typeof + 范围检查逐字段验证，非法值忽略并记录诊断，不引入 schema 库。
 */

import { readFileSync } from "node:fs";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, isAbsolute } from "node:path";
import type {
  ConfigSource,
  Diagnostic,
  DirectoryMap,
  LoadedConfig,
  Limits,
  MemoryConfig,
} from "./types.ts";

/** 内置默认配置 */
const DEFAULT_CONFIG: MemoryConfig = Object.freeze({
  enabled: true,
  knowledgeRoots: [] as string[],
  directories: Object.freeze({
    projects: "projects",
    tasks: "tasks",
    patterns: "patterns",
    decisions: "decisions",
    domain: "domain",
    sessions: "sessions",
  }) as unknown as DirectoryMap,
  taskIdPatterns: ["[A-Z][A-Z0-9]+-\\d+"],
  limits: Object.freeze({
    maxInjectedChars: 24000,
    maxFileChars: 12000,
    maxRelatedFiles: 4,
  }) as unknown as Limits,
}) as unknown as MemoryConfig;

/** 返回默认配置的深拷贝，调用方修改不会影响内部常量 */
export function getDefaultConfig(): MemoryConfig {
  return {
    enabled: DEFAULT_CONFIG.enabled,
    knowledgeRoots: [...DEFAULT_CONFIG.knowledgeRoots],
    directories: { ...DEFAULT_CONFIG.directories },
    taskIdPatterns: [...DEFAULT_CONFIG.taskIdPatterns],
    limits: { ...DEFAULT_CONFIG.limits },
  };
}

/** 全局配置文件路径 */
export function globalConfigPath(): string {
  return join(homedir(), ".pi", "agent", "oh-my-memory.json");
}

/** 项目配置文件路径 */
export function projectConfigPath(projectRoot: string): string {
  return join(projectRoot, ".pi", "oh-my-memory.json");
}

/** 加载配置的调用参数 */
export interface LoadConfigOptions {
  /** 项目根目录 */
  projectRoot: string;
  /** 项目是否受信任（决定是否加载项目级配置） */
  isProjectTrusted: boolean;
  /** 测试用：覆盖全局配置路径 */
  globalConfigOverride?: string;
  /** 测试用：完全禁用全局配置 */
  disableGlobal?: boolean;
}

/**
 * 加载并合并配置。
 *
 * 优先级：默认 < 全局 < 项目（受信任）。
 * 无效文件不阻塞主流程，记录诊断后跳过。
 */
export function loadConfig(opts: LoadConfigOptions): LoadedConfig {
  const sources: ConfigSource[] = [
    { kind: "default", loaded: true },
  ];
  const diagnostics: Diagnostic[] = [];
  const config = getDefaultConfig();

  // 全局配置
  const globalPath = opts.disableGlobal
    ? undefined
    : opts.globalConfigOverride ?? globalConfigPath();
  if (globalPath) {
    const source: ConfigSource = { kind: "global", path: globalPath, loaded: false };
    if (existsSync(globalPath)) {
      const loaded = tryLoadJson(globalPath, diagnostics);
      if (loaded) {
        mergePartial(config, loaded, diagnostics, `global(${globalPath})`);
        source.loaded = true;
      } else {
        source.reason = "JSON 无效或不可读";
      }
    } else {
      source.reason = "文件不存在";
    }
    sources.push(source);
  }

  // 项目配置
  const projPath = projectConfigPath(opts.projectRoot);
  const projSource: ConfigSource = { kind: "project", path: projPath, loaded: false };
  if (!opts.isProjectTrusted) {
    projSource.reason = "项目未受信";
    if (existsSync(projPath)) {
      diagnostics.push({
        level: "info",
        message: "项目配置存在但项目未受信任，已忽略",
        location: projPath,
      });
    }
  } else if (existsSync(projPath)) {
    const loaded = tryLoadJson(projPath, diagnostics);
    if (loaded) {
      mergePartial(config, loaded, diagnostics, `project(${projPath})`);
      projSource.loaded = true;
    } else {
      projSource.reason = "JSON 无效或不可读";
    }
  } else {
    projSource.reason = "文件不存在";
  }
  sources.push(projSource);

  return { config, sources, diagnostics };
}

/** 读取并解析 JSON，失败时返回 undefined 并记录诊断 */
function tryLoadJson(path: string, diagnostics: Diagnostic[]): unknown {
  try {
    const raw = readFileSync(path, "utf-8");
    return JSON.parse(raw);
  } catch (err) {
    diagnostics.push({
      level: "warn",
      message: `读取配置失败: ${(err as Error).message}`,
      location: path,
    });
    return undefined;
  }
}

/**
 * 把 partial 配置合并到 target。
 * 每个字段独立校验，非法字段丢弃并记录诊断。
 */
function mergePartial(
  target: MemoryConfig,
  partial: unknown,
  diagnostics: Diagnostic[],
  where: string,
): void {
  if (!isObject(partial)) {
    diagnostics.push({
      level: "warn",
      message: "配置文件根节点必须是对象",
      location: where,
    });
    return;
  }

  if ("enabled" in partial) {
    if (typeof partial.enabled === "boolean") {
      target.enabled = partial.enabled;
    } else {
      diagnostics.push({
        level: "warn",
        message: "enabled 必须是布尔值",
        location: where,
      });
    }
  }

  if ("knowledgeRoots" in partial) {
    const kr = partial.knowledgeRoots;
    if (Array.isArray(kr)) {
      const valid: string[] = [];
      for (const item of kr) {
        if (typeof item !== "string") {
          diagnostics.push({
            level: "warn",
            message: "knowledgeRoots 项必须是字符串",
            location: where,
          });
          continue;
        }
        if (!isAbsolute(item)) {
          diagnostics.push({
            level: "warn",
            message: `knowledgeRoots 项必须是绝对路径: ${item}`,
            location: where,
          });
          continue;
        }
        valid.push(item);
      }
      target.knowledgeRoots = valid;
    } else {
      diagnostics.push({
        level: "warn",
        message: "knowledgeRoots 必须是字符串数组",
        location: where,
      });
    }
  }

  if ("directories" in partial) {
    if (isObject(partial.directories)) {
      for (const key of Object.keys(target.directories) as Array<keyof DirectoryMap>) {
        const val = (partial.directories as Record<string, unknown>)[key];
        if (val === undefined) continue;
        if (typeof val !== "string") {
          diagnostics.push({
            level: "warn",
            message: `directories.${key} 必须是字符串`,
            location: where,
          });
          continue;
        }
        if (isAbsolute(val) || val.includes("..")) {
          diagnostics.push({
            level: "warn",
            message: `directories.${key} 必须是相对路径且不能包含 ..（值: ${val}）`,
            location: where,
          });
          continue;
        }
        target.directories[key] = val;
      }
    } else {
      diagnostics.push({
        level: "warn",
        message: "directories 必须是对象",
        location: where,
      });
    }
  }

  if ("taskIdPatterns" in partial) {
    const tp = partial.taskIdPatterns;
    if (Array.isArray(tp)) {
      const valid: string[] = [];
      for (const item of tp) {
        if (typeof item !== "string") {
          diagnostics.push({
            level: "warn",
            message: "taskIdPatterns 项必须是字符串",
            location: where,
          });
          continue;
        }
        try {
          // 验证是合法正则
          new RegExp(item);
          valid.push(item);
        } catch {
          diagnostics.push({
            level: "warn",
            message: `taskIdPatterns 无效正则: ${item}`,
            location: where,
          });
        }
      }
      target.taskIdPatterns = valid;
    } else {
      diagnostics.push({
        level: "warn",
        message: "taskIdPatterns 必须是字符串数组",
        location: where,
      });
    }
  }

  if ("limits" in partial) {
    if (isObject(partial.limits)) {
      const raw = partial.limits as Record<string, unknown>;
      for (const key of ["maxInjectedChars", "maxFileChars", "maxRelatedFiles"] as const) {
        const val = raw[key];
        if (val === undefined) continue;
        if (typeof val !== "number" || !Number.isFinite(val) || val <= 0 || !Number.isInteger(val)) {
          diagnostics.push({
            level: "warn",
            message: `limits.${key} 必须是正整数`,
            location: where,
          });
          continue;
        }
        target.limits[key] = val;
      }
    } else {
      diagnostics.push({
        level: "warn",
        message: "limits 必须是对象",
        location: where,
      });
    }
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
