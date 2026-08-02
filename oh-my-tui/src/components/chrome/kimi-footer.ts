/**
 * KimiFooterComponent — 单行状态栏（优化版）。
 *
 * 所有状态信息合并为一行，路径只显示当前文件夹名。
 * 格式: ✦ model  ·  folder  ·  branch  ·  ████░░░░ N% 消耗token/窗口  ·  tip
 * 扩展状态另起行显示。
 */

import type { ContextUsage, ReadonlyFooterDataProvider } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { getCapabilities, hyperlink, truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";
import chalk from "chalk";
import * as path from "node:path";
import * as os from "node:os";

import { currentTheme } from "../../theme/index.js";
import type { ModelInfoState, GitInfoState } from "../../events/dashboard-state.js";
import { emptyModelInfoState, emptyGitInfoState } from "../../events/dashboard-state.js";

// ── Helpers ────────────────────────────────────────────────────────────────

function formatTokens(tokens: number) {
  if (tokens < 1_000) return `${tokens}`;
  if (tokens < 1_000_000) return `${Math.round(tokens / 1_000)}k`;
  return `${(tokens / 1_000_000).toFixed(1)}m`;
}

// ── Rotating tips ──────────────────────────────────────────────────────────

const TIPS = [
  "Enter to submit · Alt+Enter for new line",
  "/ for slash commands · Tab for file completion",
  "↑↓ to navigate history",
  "Ctrl+C to cancel · Ctrl+Shift+H for shortcuts",
  "shift+tab to toggle Plan mode",
];

const TIP_INTERVAL_MS = 10_000;

/**
 * 本次会话固定一条提示。
 *
 * 早期版本按 Date.now() 轮换，但 footer 只在 requestRender 时重算，
 * 切换时机不可预测 —— 阅读时右下角文字会突然变化，是持续的注意力干扰。
 * 每次会话随机取一条，既保留发现性，又不在会话中途跳动。
 */
const SESSION_TIP = TIPS[Math.floor(Math.random() * TIPS.length)] ?? "";

function currentTip(): string {
  return SESSION_TIP;
}

// ── CWD formatting ─────────────────────────────────────────────────────────



/** 只返回当前文件夹名（basename） */
function shortenCwd(cwd: string): string {
  const home = os.homedir();
  if (home && cwd === home) return "~";
  return path.basename(cwd);
}

// ── Component ──────────────────────────────────────────────────────────────

export interface UsageStats {
  cost: number;
  inputTokens: number;
  outputTokens: number;
}

export class KimiFooterComponent implements Component {
  private tui: TUI;
  private footerData: ReadonlyFooterDataProvider;
  private modelInfo: ModelInfoState = emptyModelInfoState();
  private gitInfo: GitInfoState = emptyGitInfoState();
  private cwd = process.cwd();
  private unsubBranch: (() => void) | undefined;
  /** 从 session 获取实时上下文用量，优先级高于事件驱动的 modelInfo */
  private getContextUsage: (() => ContextUsage | undefined) | undefined;
  /** 从 session 获取实时费用/用量统计 */
  private getUsageStats: (() => UsageStats) | undefined;

  constructor(tui: TUI, _theme: unknown, footerData: ReadonlyFooterDataProvider) {
    this.tui = tui;
    this.footerData = footerData;
    this.unsubBranch = footerData.onBranchChange(() => tui.requestRender());
  }

  /** 设置从 session 获取上下文用量的回调 */
  setContextUsageProvider(provider: () => ContextUsage | undefined): void {
    this.getContextUsage = provider;
  }

  /** 设置从 session 获取费用/用量统计的回调 */
  setUsageStatsProvider(provider: () => UsageStats): void {
    this.getUsageStats = provider;
  }

  /** Update model info from event-driven data. */
  setModelInfo(info: ModelInfoState): void {
    this.modelInfo = info;
    this.tui.requestRender();
  }

  /** Update git info from event-driven data. */
  setGitInfo(info: GitInfoState): void {
    this.gitInfo = info;
    this.tui.requestRender();
  }

  setCwd(cwd: string): void {
    this.cwd = cwd;
    this.tui.requestRender();
  }

  dispose(): void {
    this.unsubBranch?.();
  }

  invalidate(): void {}

  /** 渲染紧凑的 10 格进度条：填充 ▰，空白 ▱。按阈值着色：> 50% 黄，> 80% 红。 */
  private renderProgressBar(percent: number, _fillChar: string, _emptyChar: string): string {
    const total = 10;
    const filled = Math.round((percent / 100) * total);
    const empty = total - filled;
    const barColor = percent > 80 ? "error" : percent > 50 ? "warning" : "textDim";
    return chalk.hex(currentTheme.palette[barColor])("▰".repeat(filled) + "▱".repeat(empty));
  }

  render(width: number): string[] {
    const colors = currentTheme.palette;
    const safeWidth = Math.max(1, width);

    // ── 单行状态栏 ──────────────────────────────────────────────────────
    // 格式: ✦ model  ·  folder  ·  branch  ·  ████░░░░ N%  ·  $cost  ·  tip
    const parts: { text: string; width: number }[] = [];

    // Brand badge
    const badge = chalk.hex(colors.primary)("✦ ");
    parts.push({ text: badge, width: visibleWidth(badge) });

    // Model — provider/model · thinking
    const modelLabel = this.modelInfo.provider
      ? `${this.modelInfo.provider}/${this.modelInfo.modelId} · ${this.modelInfo.thinking}`
      : this.modelInfo.modelId;
    if (modelLabel) {
      const styled = chalk.hex(colors.text)(modelLabel);
      parts.push({ text: styled, width: visibleWidth(styled) });
    }

    // 分隔符
    const sep = chalk.hex(colors.primary)("·");
    const sepWidth = visibleWidth(sep);

    // CWD — 只显示当前文件夹名
    const cwd = shortenCwd(this.cwd);
    if (cwd) {
      const styled = chalk.hex(colors.textDim)(cwd);
      parts.push({ text: ` ${sep} ${styled}`, width: 1 + sepWidth + 1 + visibleWidth(styled) });
    }

    // Git branch
    const branch = this.footerData.getGitBranch() ?? this.gitInfo.branch;
    if (branch) {
      let branchLabel = branch;
      if (this.gitInfo.pullRequest) {
        const prLabel = `PR #${this.gitInfo.pullRequest.number}`;
        const prUrl = getCapabilities().hyperlinks ? hyperlink(prLabel, this.gitInfo.pullRequest.url) : prLabel;
        branchLabel += ` ${prUrl}`;
      }
      const styled = chalk.hex(colors.textDim)(branchLabel);
      parts.push({ text: ` ${sep} ${styled}`, width: 1 + sepWidth + 1 + visibleWidth(styled) });
    }

    // Context usage — 进度条 + 百分比 + 消耗token/窗口
    const sessionCtx = this.getContextUsage?.();
    const ctxPercent = sessionCtx?.percent ?? this.modelInfo.contextPercent;
    const ctxWindow = sessionCtx?.contextWindow ?? this.modelInfo.contextWindow;
    const ctxTokens = sessionCtx?.tokens ?? this.modelInfo.contextTokens;
    const hasContextData = ctxPercent !== null && ctxWindow > 0;
    if (hasContextData) {
      const bar = this.renderProgressBar(ctxPercent!, "█", "░");
      const barStyled = bar;
      const pct = chalk.hex(colors.primary)(`${Math.round(ctxPercent!)}%`);
      const tokensStr = ctxTokens !== null && ctxTokens !== undefined
        ? chalk.hex(colors.primary)(formatTokens(ctxTokens))
        : "";
      const windowStr = chalk.hex(colors.primary)(formatTokens(ctxWindow!));
      const middle = tokensStr ? `${tokensStr}/` : "";
      const ctxStr = `${barStyled} ${pct} ${middle}${windowStr}`;
      parts.push({ text: ` ${sep} ${ctxStr}`, width: 1 + sepWidth + 1 + visibleWidth(ctxStr) });
    }

    // Cost
    // const cost = this.getUsageStats?.().cost ?? 0;
    // const costStr = chalk.hex(colors.textDim)(`$${cost.toFixed(2)}`);
    // parts.push({ text: ` ${sep} ${costStr}`, width: 1 + sepWidth + 1 + visibleWidth(costStr) });

    // 计算固定部分总宽度
    let fixedWidth = 0;
    for (const p of parts) {
      fixedWidth += p.width;
    }

    // Tip — 右对齐，剩余空间不够就省略
    const tip = currentTip();
    const tipStyled = chalk.hex(colors.textMuted)(tip);
    const tipWidth = visibleWidth(tipStyled);
    const remaining = safeWidth - fixedWidth - 2;

    let line: string;
    if (remaining >= tipWidth) {
      line = parts.map((p) => p.text).join("") + " ".repeat(remaining - tipWidth + 2) + tipStyled;
    } else {
      line = parts.map((p) => p.text).join("");
    }

    // ── Extension statuses ────────────────────────────────────────────────
    const statuses = this.footerData.getExtensionStatuses();
    const statusLines = Array.from(statuses.entries())
      .filter(([key]) => !key.startsWith("mcp") && !key.startsWith("pi-mcp"))
      .sort(([a], [b]) => a.localeCompare(b))
      .flatMap(([, text]) => text.split("\n"))
      .map((line) => truncateToWidth(line, safeWidth, chalk.hex(colors.textMuted)("…")));

    return [truncateToWidth(line, safeWidth, "…"), ...statusLines];
  }
}