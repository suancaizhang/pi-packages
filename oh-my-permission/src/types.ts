/**
 * oh-my-permission — 类型定义
 *
 * 风险分档 P0-P4，策略三层，Always Allow 进程级缓存
 */

/** 风险等级：P0 安全 / P1 低 / P2 中 / P3 高 / P4 极高 */
export type RiskLevel = "P0" | "P1" | "P2" | "P3" | "P4";

/** 策略动作 */
export type PolicyAction =
  | { type: "allow"; level: RiskLevel }   // 放行，归档为指定风险档
  | { type: "deny"; reason: string };      // 强制拒绝，不可穿透

/** 单条规则条件 */
export interface RuleCondition {
  /** 命令名精确匹配（如 "rm"） */
  command?: string;
  /** 命令名前缀匹配（如 "git "） */
  commandPrefix?: string;
  /** 参数包含匹配（如 "-rf"） */
  argsContain?: string;
  /** 路径匹配（glob 风格，如 "~/.ssh/**"） */
  pathPattern?: string;
  /** 是否只读（通过白名单判断） */
  readonly?: boolean;
  /** 是否包含 sudo */
  sudo?: boolean;
  /** 是否访问网络（命令名白名单） */
  network?: boolean;
}

/** 单条规则 */
export interface PolicyRule {
  condition: RuleCondition;
  action: PolicyAction;
  /** 规则描述，用于审计日志 */
  description?: string;
}

/** 策略三层结构 */
export interface PolicyConfig {
  /** 第一层：强制拒绝（最高优先级，不可穿透） */
  denyRules: PolicyRule[];
  /** 第二层：workspace 级 override（路径/命令调整） */
  workspaceRules: PolicyRule[];
  /** 第三层：内建默认规则树（兜底） */
  defaultRules: PolicyRule[];
}

/** 权限决策结果 */
export interface PermissionDecision {
  /** 最终动作 */
  action: "allow" | "deny" | "ask";
  /** 风险档位（deny 时为 undefined） */
  level?: RiskLevel;
  /** 决策来源层 */
  source: "deny" | "workspace" | "always-allow" | "default";
  /** 命中的规则描述 */
  matchedRule?: string;
  /** 拒绝原因（action=deny 时） */
  reason?: string;
}

/** Always Allow 缓存条目 */
export interface AlwaysAllowEntry {
  /** 命令名 */
  command: string;
  /** 参数模式（空串 = 任意参数） */
  argsPattern: string;
  /** 缓存时间 */
  cachedAt: number;
}

/** 审计日志条目 */
export interface AuditEntry {
  ts: number;
  command: string;
  args: string;
  decision: PermissionDecision;
  /** 是否被 Always Allow 压过 workspace override */
  alwaysAllowSuppressed?: boolean;
}
