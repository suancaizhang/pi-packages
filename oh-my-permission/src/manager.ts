/**
 * oh-my-permission — 权限管理器核心
 *
 * 实现 ADR-0013 策略三层优先级
 * 实现 ADR-0014 Always Allow 进程级缓存
 * 实现 ADR-0017 完整决策优先级链
 *
 * 优先级（高→低）：deny → workspace → always-allow → default
 */

import type {
  PolicyConfig,
  PolicyRule,
  PermissionDecision,
  AlwaysAllowEntry,
  AuditEntry,
  RiskLevel,
} from "./types.ts";
export type { RiskLevel } from "./types.ts";
import { DEFAULT_RULES, findFirstMatch } from "./rules.ts";

/** P0/P1 才能进 Always Allow（ADR-0014 硬约束） */
const ALWAYS_ALLOW_ELIGIBLE: RiskLevel[] = ["P0", "P1"];

/** 每次询问时用户的选择 */
export type UserChoice = "allow-once" | "always-allow" | "deny";

/** 询问回调：由 UI 层实现，返回用户选择 */
export type AskCallback = (
  command: string,
  args: string,
  level: RiskLevel,
  description?: string,
) => Promise<UserChoice>;

export class PermissionManager {
  /** 策略配置（workspace 层 + deny 层从外部加载） */
  private config: PolicyConfig;

  /** Always Allow 进程级缓存（ADR-0014） */
  private alwaysAllowCache = new Map<string, AlwaysAllowEntry>();

  /** 审计日志（内存，按需导出） */
  private auditLog: AuditEntry[] = [];

  constructor(config?: Partial<PolicyConfig>) {
    this.config = {
      denyRules: config?.denyRules ?? [],
      workspaceRules: config?.workspaceRules ?? [],
      defaultRules: config?.defaultRules ?? DEFAULT_RULES,
    };
  }

  /** 更新 workspace 规则（热重载） */
  updateWorkspaceRules(rules: PolicyRule[]): void {
    this.config.workspaceRules = rules;
  }

  /** 更新 deny 规则 */
  updateDenyRules(rules: PolicyRule[]): void {
    this.config.denyRules = rules;
  }

  /**
   * 核心决策方法（ADR-0017）
   * 优先级：deny → workspace → always-allow → default
   */
  decide(command: string, args: string, filePath?: string): PermissionDecision {
    // 1. deny 层（最高优先级，不可穿透）
    const denyMatch = findFirstMatch(this.config.denyRules, command, args, filePath);
    if (denyMatch) {
      const entry = this.audit(command, args, {
        action: "deny",
        source: "deny",
        matchedRule: denyMatch.description,
        reason:
          denyMatch.action.type === "deny"
            ? denyMatch.action.reason
            : "deny 规则命中",
      });
      return entry.decision;
    }

    // 2. workspace 层
    const wsMatch = findFirstMatch(this.config.workspaceRules, command, args, filePath);
    if (wsMatch) {
      if (wsMatch.action.type === "deny") {
        return this.audit(command, args, {
          action: "deny",
          source: "workspace",
          matchedRule: wsMatch.description,
          reason: wsMatch.action.reason,
        }).decision;
      }
      // workspace allow：检查 always-allow 是否可以压过（不能，workspace > always-allow）
      const level = wsMatch.action.level;
      const askNeeded = this.needsAsk(level);
      return this.audit(command, args, {
        action: askNeeded ? "ask" : "allow",
        level,
        source: "workspace",
        matchedRule: wsMatch.description,
      }).decision;
    }

    // 3. Always Allow 缓存（只对 P0/P1 生效，ADR-0014）
    const cacheKey = this.cacheKey(command, args);
    if (this.alwaysAllowCache.has(cacheKey)) {
      // 先用 default 规则确认档位
      const defaultMatch = findFirstMatch(this.config.defaultRules, command, args, filePath);
      const level: RiskLevel =
        defaultMatch?.action.type === "allow" ? defaultMatch.action.level : "P2";
      if (ALWAYS_ALLOW_ELIGIBLE.includes(level)) {
        return this.audit(command, args, {
          action: "allow",
          level,
          source: "always-allow",
          matchedRule: "Always Allow 缓存命中",
        }).decision;
      }
      // 档位不符合 P0/P1，清除失效缓存
      this.alwaysAllowCache.delete(cacheKey);
    }

    // 4. default 规则树（兜底）
    const defaultMatch = findFirstMatch(this.config.defaultRules, command, args, filePath);
    if (defaultMatch) {
      if (defaultMatch.action.type === "deny") {
        return this.audit(command, args, {
          action: "deny",
          source: "default",
          matchedRule: defaultMatch.description,
          reason: defaultMatch.action.reason,
        }).decision;
      }
      const level = defaultMatch.action.level;
      return this.audit(command, args, {
        action: this.needsAsk(level) ? "ask" : "allow",
        level,
        source: "default",
        matchedRule: defaultMatch.description,
      }).decision;
    }

    // 未命中任何规则（理论上不应发生，有兜底规则），回退 P2
    return this.audit(command, args, {
      action: "ask",
      level: "P2",
      source: "default",
      matchedRule: "无规则命中，回退 P2",
    }).decision;
  }

  /**
   * 询问用户并处理选择
   * P0 自动放行，P1 可选 always-allow，P2+ 每次询问
   */
  async check(
    command: string,
    args: string,
    ask: AskCallback,
    filePath?: string,
  ): Promise<"allow" | "deny"> {
    const decision = this.decide(command, args, filePath);

    if (decision.action === "deny") return "deny";
    if (decision.action === "allow") return "allow";

    // action === "ask"
    const level = decision.level ?? "P2";

    // P0 自动放行（不询问）
    if (level === "P0") return "allow";

    // P1 询问（可以选 always-allow）
    const choice = await ask(command, args, level, decision.matchedRule);

    if (choice === "deny") return "deny";

    if (choice === "always-allow" && ALWAYS_ALLOW_ELIGIBLE.includes(level)) {
      // 写入 Always Allow 缓存（ADR-0014：进程级）
      this.alwaysAllowCache.set(this.cacheKey(command, args), {
        command,
        argsPattern: this.argsPattern(args),
        cachedAt: Date.now(),
      });
    }

    return "allow";
  }

  /** 清空 Always Allow 缓存（进程退出时调用） */
  clearAlwaysAllow(): void {
    this.alwaysAllowCache.clear();
  }

  /** 获取审计日志 */
  getAuditLog(): readonly AuditEntry[] {
    return this.auditLog;
  }

  /** 清空审计日志 */
  clearAuditLog(): void {
    this.auditLog = [];
  }

  // ── 私有工具方法 ────────────────────────────────────────────────────────

  /** P2+ 需要询问 */
  private needsAsk(level: RiskLevel): boolean {
    return level !== "P0";
  }

  /** Always Allow 缓存 key：命令名 + 参数模式 */
  private cacheKey(command: string, args: string): string {
    return `${command}::${this.argsPattern(args)}`;
  }

  /**
   * 参数模式化：将具体路径等替换为通配符
   * 简化实现：保留第一个 token（子命令），其余视为通配
   */
  private argsPattern(args: string): string {
    const tokens = args.trim().split(/\s+/);
    // 如果第一个 token 是 flag 或子命令，保留
    if (tokens[0] && (tokens[0].startsWith("-") || /^[a-z]/.test(tokens[0]))) {
      return tokens[0];
    }
    return "*";
  }

  /** 写入审计日志并返回条目 */
  private audit(
    command: string,
    args: string,
    decision: PermissionDecision,
  ): AuditEntry {
    const entry: AuditEntry = {
      ts: Date.now(),
      command,
      args,
      decision,
    };
    this.auditLog.push(entry);
    return entry;
  }
}
