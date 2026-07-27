/**
 * oh-my-permission — policy.yaml 加载器
 *
 * 从 workspace 目录加载 .pi/policy.yaml 并转换为 PolicyConfig
 * 实现 ADR-0013 策略三层结构
 */

import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import type { PolicyConfig, PolicyRule, RuleCondition, PolicyAction } from "./types.ts";
import { DEFAULT_RULES } from "./rules.ts";

/** policy.yaml 原始结构 */
interface RawPolicy {
  deny?: RawRule[];
  workspace?: RawRule[];
}

interface RawRule {
  description?: string;
  condition: {
    command?: string;
    commandPrefix?: string;
    argsContain?: string;
    pathPattern?: string;
    readonly?: boolean;
    sudo?: boolean;
    network?: boolean;
  };
  action:
    | { type: "deny"; reason?: string }
    | { type: "allow"; level: string };
}

/** 解析单条规则 */
function parseRule(raw: RawRule): PolicyRule | undefined {
  const condition: RuleCondition = {
    command: raw.condition.command,
    commandPrefix: raw.condition.commandPrefix,
    argsContain: raw.condition.argsContain,
    pathPattern: raw.condition.pathPattern,
    readonly: raw.condition.readonly,
    sudo: raw.condition.sudo,
    network: raw.condition.network,
  };

  let action: PolicyAction;
  if (raw.action.type === "deny") {
    action = { type: "deny", reason: raw.action.reason ?? "policy deny" };
  } else if (raw.action.type === "allow") {
    const level = raw.action.level;
    if (!["P0", "P1", "P2", "P3", "P4"].includes(level)) {
      console.warn(`[oh-my-permission] 无效风险档位: ${level}，跳过该规则`);
      return undefined;
    }
    action = { type: "allow", level: level as import("./types.ts").RiskLevel };
  } else {
    return undefined;
  }

  return { condition, action, description: raw.description };
}

/** 解析规则列表 */
function parseRules(raws: RawRule[] | undefined): PolicyRule[] {
  if (!raws) return [];
  return raws.flatMap(r => {
    const rule = parseRule(r);
    return rule ? [rule] : [];
  });
}

/**
 * 加载 policy 配置
 * 查找顺序：<cwd>/.pi/policy.yaml → ~/.pi/policy.yaml → 内建默认
 */
export function loadPolicyConfig(cwd: string): PolicyConfig {
  const candidates = [
    join(cwd, ".pi", "policy.yaml"),
    join(homedir(), ".pi", "policy.yaml"),
  ];

  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      // 使用简单的 YAML 解析（只支持基础结构，避免外部依赖）
      const raw = parseSimpleYaml(readFileSync(candidate, "utf-8")) as RawPolicy;
      const denyRules = parseRules(raw.deny);
      const workspaceRules = parseRules(raw.workspace);

      // 同一层内重复命中检测（ADR-0013：同层 specificity 相同时加载失败）
      validateNoDuplicates(denyRules, "deny");
      validateNoDuplicates(workspaceRules, "workspace");

      return { denyRules, workspaceRules, defaultRules: DEFAULT_RULES };
    } catch (e) {
      console.error(`[oh-my-permission] 加载 policy 失败: ${candidate}`, e);
    }
  }

  // 无配置文件，使用内建默认
  return { denyRules: [], workspaceRules: [], defaultRules: DEFAULT_RULES };
}

/**
 * 同层重复检测（ADR-0013：同 specificity 规则冲突时报错）
 * 简化实现：检测完全相同条件的规则
 */
function validateNoDuplicates(rules: PolicyRule[], layer: string): void {
  const seen = new Set<string>();
  for (const rule of rules) {
    const key = JSON.stringify(rule.condition);
    if (seen.has(key)) {
      throw new Error(
        `[oh-my-permission] ${layer} 层存在重复条件的规则（ADR-0013），请修复 policy.yaml:\n${key}`,
      );
    }
    seen.add(key);
  }
}

/**
 * 极简 YAML 解析器（仅支持本项目所需的 policy.yaml 结构）
 * 避免引入外部 yaml 依赖
 *
 * 支持：
 *   - 顶层 key: 列表（deny:, workspace:）
 *   - 列表项（- key: value）
 *   - 嵌套对象（condition:, action:）
 *   - 字符串、布尔、空值
 */
function parseSimpleYaml(text: string): Record<string, unknown> {
  // 降级到 JSON 支持（如果文件以 { 开头）
  const trimmed = text.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    return JSON.parse(trimmed);
  }

  const lines = text.split("\n");
  const root: Record<string, unknown> = {};
  let currentTopKey: string | null = null;
  let currentList: Record<string, unknown>[] | null = null;
  let currentItem: Record<string, unknown> | null = null;
  let currentSubKey: string | null = null;
  let currentSub: Record<string, unknown> | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line.trim() || line.trim().startsWith("#")) continue;

    const indent = line.length - line.trimStart().length;

    // 顶层 key（indent=0）
    if (indent === 0) {
      const m = line.match(/^(\w+)\s*:/);
      if (m && m[1]) {
        currentTopKey = m[1];
        currentList = [];
        root[currentTopKey] = currentList;
        currentItem = null;
        currentSub = null;
        currentSubKey = null;
      }
      continue;
    }

    // 列表项（indent=2, 以 "- " 开头）
    if (indent === 2 && line.trimStart().startsWith("- ")) {
      const rest = line.trimStart().slice(2);
      currentItem = {};
      currentList?.push(currentItem);
      currentSub = null;
      currentSubKey = null;
      const kv = rest.match(/^(\w+)\s*:\s*(.*)$/);
      if (kv && currentItem && kv[1] && kv[2] !== undefined) {
        currentItem[kv[1]] = parseYamlValue(kv[2]);
      }
      continue;
    }

    // indent=2：列表项顶层 key
    if (indent === 2 && currentItem !== null) {
      const m = line.trimStart().match(/^(\w+)\s*:\s*(.*)$/);
      if (m && m[1]) {
        if (m[2] && m[2].trim()) {
          currentItem[m[1]] = parseYamlValue(m[2].trim());
        } else {
          // 子对象
          currentSubKey = m[1];
          currentSub = {};
          currentItem[currentSubKey] = currentSub;
        }
      }
      continue;
    }

    // indent=4：子对象 key
    if (indent === 4 && currentSub !== null) {
      const m = line.trimStart().match(/^(\w+)\s*:\s*(.*)$/);
      if (m && m[1] && m[2] !== undefined) {
        currentSub[m[1]] = parseYamlValue(m[2].trim());
      }
      continue;
    }
  }

  return root;
}

function parseYamlValue(v: string): unknown {
  if (v === "true") return true;
  if (v === "false") return false;
  if (v === "null" || v === "~" || v === "") return undefined;
  if (/^-?\d+$/.test(v)) return parseInt(v, 10);
  // 去掉引号
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return v.slice(1, -1);
  }
  return v;
}
