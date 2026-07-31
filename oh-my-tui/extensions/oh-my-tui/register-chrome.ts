/**
 * 注册 Footer + Header（欢迎页）
 */

import { homedir } from "node:os";
import { join } from "node:path";

import type { ExtensionAPI, Theme as PiTheme } from "@earendil-works/pi-coding-agent";
import { KimiFooterComponent } from "../../src/components/chrome/kimi-footer.js";
import { WelcomeComponent } from "../../src/components/chrome/welcome.js";
import type { WelcomeExpandOptions } from "../../src/components/dialogs/welcome-expand.js";
import { currentTheme, type ColorPalette } from "../../src/theme/index.js";
import {
  MODEL_INFO_CHANNEL,
  GIT_INFO_CHANNEL,
  REFRESH_CHANNEL,
  isModelInfoState,
  isGitInfoState,
  emptyModelInfoState,
  emptyGitInfoState,
  type ModelInfoState,
  type GitInfoState,
} from "../../src/events/dashboard-state.js";
import { findContextFiles, findGlobalExtensions, findSkills } from "./scan-environment.js";

/**
 * 将 pi 内建主题的 mdHeading 颜色设为 oh-my-tui 的 primary 色
 */
export function syncSectionHeaderColor(piTheme: PiTheme, palette: ColorPalette): void {
  const hex = palette.primary;
  const r = Number.parseInt(hex.slice(1, 3), 16);
  const g = Number.parseInt(hex.slice(3, 5), 16);
  const b = Number.parseInt(hex.slice(5, 7), 16);
  (piTheme as any).fgColors.set("mdHeading", `\x1b[38;2;${r};${g};${b}m`);
}

export interface ChromeState {
  footerRef: KimiFooterComponent | undefined;
  modelInfo: ModelInfoState;
  gitInfo: GitInfoState;
  lastWelcomeExpandOpts: WelcomeExpandOptions | undefined;
}

export function registerChrome(pi: ExtensionAPI): ChromeState {
  const state: ChromeState = {
    footerRef: undefined,
    modelInfo: emptyModelInfoState(),
    gitInfo: emptyGitInfoState(),
    lastWelcomeExpandOpts: undefined,
  };

  // 事件驱动数据流 — 自动订阅 model/git 信息
  const stopModelListener = pi.events.on(MODEL_INFO_CHANNEL, (value) => {
    if (!isModelInfoState(value)) return;
    state.modelInfo = value;
    state.footerRef?.setModelInfo(state.modelInfo);
  });

  const stopGitListener = pi.events.on(GIT_INFO_CHANNEL, (value) => {
    if (!isGitInfoState(value)) return;
    state.gitInfo = value;
    state.footerRef?.setGitInfo(state.gitInfo);
  });

  // 当 model-info / git-info 扩展发出 refresh 信号时，触发一次初始渲染
  pi.events.on(REFRESH_CHANNEL, () => {
    state.footerRef?.setModelInfo(state.modelInfo);
    state.footerRef?.setGitInfo(state.gitInfo);
  });

  // model 切换时更新
  pi.on("model_select" as any, async (event: any, _ctx) => {
    if (!state.footerRef) return;
    if (event.model?.id) {
      state.footerRef.setModelInfo({
        ...state.modelInfo,
        modelId: event.model.id,
        modelName: event.model.name ?? event.model.id,
      });
    }
  });

  pi.on("session_start", async (_event, ctx) => {
    if (ctx.mode !== "tui") return;

    // 同步章节标题颜色
    syncSectionHeaderColor(ctx.ui.theme, currentTheme.palette);

    ctx.ui.setFooter((tui, theme, footerData) => {
      state.footerRef = new KimiFooterComponent(tui, theme, footerData);
      state.footerRef.setContextUsageProvider(() => ctx.getContextUsage());
      state.footerRef.setUsageStatsProvider(() => {
        let totalCost = 0;
        for (const entry of ctx.sessionManager.getEntries()) {
          const usage = (entry as any).message?.usage;
          if (usage?.cost?.total) totalCost += usage.cost.total;
        }
        return { cost: totalCost, inputTokens: 0, outputTokens: 0 };
      });
      const model = ctx.model;
      if (model) state.footerRef.setModelInfo({
        ...state.modelInfo,
        modelId: model.id,
        modelName: model.name ?? model.id,
      });
      state.footerRef.setCwd(ctx.cwd);
      if (state.gitInfo.isRepository) {
        state.footerRef.setGitInfo(state.gitInfo);
      }
      return state.footerRef;
    });

    ctx.ui.setHeader((_tui, _theme) => {
      const model = ctx.model;
      const skillNames = findSkills();
      const extNames = findGlobalExtensions();
      const contextFiles = findContextFiles(ctx.cwd);

      // 缓存展开数据，供 /omt:welcome-expand 使用
      state.lastWelcomeExpandOpts = {
        skills: skillNames,
        extensions: extNames,
        contextFiles,
      };

      return new WelcomeComponent({
        model: model?.id ?? "",
        cwd: ctx.cwd,
        skills: skillNames,
        extensions: extNames,
        contextFiles,
      });
    });
  });

  // 清理
  pi.on("session_shutdown", () => {
    stopModelListener();
    stopGitListener();
    state.footerRef = undefined;
    state.lastWelcomeExpandOpts = undefined;
  });

  return state;
}
