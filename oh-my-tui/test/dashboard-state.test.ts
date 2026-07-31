/**
 * dashboard-state 类型守卫单测
 *
 * 覆盖：isModelInfoState、isGitInfoState
 */
import { describe, it, expect } from "vitest";
import {
  isModelInfoState,
  isGitInfoState,
  emptyModelInfoState,
  emptyGitInfoState,
} from "../src/events/dashboard-state.js";

describe("isModelInfoState", () => {
  it("合法的 ModelInfoState 返回 true", () => {
    expect(isModelInfoState(emptyModelInfoState())).toBe(true);
  });

  it("完整数据返回 true", () => {
    expect(
      isModelInfoState({
        provider: "anthropic",
        modelId: "claude-sonnet-4-20250514",
        modelName: "Claude Sonnet",
        thinking: "extended",
        contextTokens: 50000,
        contextWindow: 200000,
        contextPercent: 25,
        cost: 0.05,
        tokensPerSecond: 80,
        generating: true,
      }),
    ).toBe(true);
  });

  it("null contextTokens/contextPercent/tokensPerSecond 合法", () => {
    expect(
      isModelInfoState({
        ...emptyModelInfoState(),
        contextTokens: null,
        contextPercent: null,
        tokensPerSecond: null,
      }),
    ).toBe(true);
  });

  it("缺少字段返回 false", () => {
    expect(isModelInfoState({ provider: "x" })).toBe(false);
  });

  it("类型错误返回 false", () => {
    expect(isModelInfoState({ ...emptyModelInfoState(), provider: 123 })).toBe(false);
    expect(isModelInfoState({ ...emptyModelInfoState(), generating: "yes" })).toBe(false);
  });

  it("非对象返回 false", () => {
    expect(isModelInfoState(null)).toBe(false);
    expect(isModelInfoState(undefined)).toBe(false);
    expect(isModelInfoState("string")).toBe(false);
    expect(isModelInfoState(42)).toBe(false);
  });
});

describe("isGitInfoState", () => {
  it("合法的 GitInfoState 返回 true", () => {
    expect(isGitInfoState(emptyGitInfoState())).toBe(true);
  });

  it("完整数据返回 true", () => {
    expect(
      isGitInfoState({
        isRepository: true,
        branch: "feat/tui",
        changedFiles: 3,
        pullRequest: { number: 42, url: "https://github.com/pr/42", isDraft: false },
      }),
    ).toBe(true);
  });

  it("null branch 和 pullRequest 合法", () => {
    expect(
      isGitInfoState({
        isRepository: true,
        branch: null,
        changedFiles: 0,
        pullRequest: null,
      }),
    ).toBe(true);
  });

  it("pullRequest 格式错误返回 false", () => {
    expect(
      isGitInfoState({
        isRepository: true,
        branch: "main",
        changedFiles: 0,
        pullRequest: { number: "bad" },
      }),
    ).toBe(false);
  });

  it("缺少字段返回 false", () => {
    expect(isGitInfoState({ isRepository: true })).toBe(false);
  });

  it("非对象返回 false", () => {
    expect(isGitInfoState(null)).toBe(false);
    expect(isGitInfoState([])).toBe(false);
  });
});
