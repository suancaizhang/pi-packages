/**
 * 思考标签模块
 *
 * 在流式和最终消息中标记 thinking 块，并在下一轮 prompt 前清理展示标签。
 * 借鉴 pi-tool-display 的 thinking-label.ts 核心逻辑。
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { currentTheme } from "../theme/index.js";

// ── 类型 ───────────────────────────────────────────────────────────────────

interface AssistantMessageLike {
  role?: unknown;
  api?: unknown;
  content?: unknown;
}

// ── 常量 ───────────────────────────────────────────────────────────────────

const THINKING_PREFIX = "Thinking: ";
const THINKING_LABEL_PATTERN = /^(?:thinking:\s*)+/i;
const MAX_DEPTH = 16;

/** 需要标记 thinking 的 API */
const THINKING_APIS = new Set([
  "anthropic-messages",
  "anthropic-responses",
  "anthropic-completions",
  "openai-completions",
  "openai-responses",
  "openai-codex-responses",
]);

// ── 核心逻辑 ───────────────────────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function shouldPrefixThinking(api: unknown): boolean {
  if (typeof api !== "string") return true;
  const normalized = api.trim().toLowerCase();
  if (!normalized) return true;
  if (THINKING_APIS.has(normalized)) return true;
  if (normalized.startsWith("anthropic-")) return true;
  // OpenAI 系列仅对已知 API 启用
  if (normalized.startsWith("openai-")) return false;
  return true;
}

function isThinkingBlock(value: unknown): value is { type: "thinking"; thinking: string } {
  return isRecord(value) && value.type === "thinking" && typeof value.thinking === "string";
}

/**
 * 清除展示标签（ANSI 转义 + "Thinking: " 前缀）
 */
function stripPresentationArtifacts(text: string): string {
  // 移除 ANSI
  let current = text.replace(/\x1b\[[0-9;]*m/g, "");
  // 移除重复的 "Thinking: " 前缀
  while (true) {
    const next = current.replace(THINKING_LABEL_PATTERN, "").trimStart();
    if (next === current) return current;
    current = next;
  }
}

/**
 * 为 thinking 文本添加展示标签
 */
function formatThinkingLabel(thinkingText: string): string {
  const normalized = stripPresentationArtifacts(thinkingText).trim();
  if (!normalized) return thinkingText;

  const label = currentTheme.fg("primary", THINKING_PREFIX.trimEnd());
  const body = currentTheme.fg("textDim", normalized);
  return `${label} ${body}`;
}

/**
 * 遍历 content 数组，对 thinking block 应用变换函数
 */
function mapThinkingContent(
  content: unknown[],
  mapFn: (text: string) => string,
  depth = 0,
  seen: WeakSet<object> = new WeakSet(),
): { content: unknown[]; changed: boolean } {
  if (depth > MAX_DEPTH || seen.has(content)) return { content, changed: false };
  seen.add(content);

  let changed = false;
  const next = content.map((block) => {
    if (Array.isArray(block)) {
      const nested = mapThinkingContent(block, mapFn, depth + 1, seen);
      if (nested.changed) { changed = true; return nested.content; }
      return block;
    }
    if (!isThinkingBlock(block)) return block;

    const nextThinking = mapFn(block.thinking);
    if (nextThinking === block.thinking) return block;
    changed = true;
    return { ...block, thinking: nextThinking };
  });

  return { content: changed ? next : content, changed };
}

/**
 * 为 assistant 消息中的 thinking block 添加展示标签
 */
function prefixThinkingBlocks(message: AssistantMessageLike): void {
  if (!shouldPrefixThinking(message.api)) return;
  if (!Array.isArray(message.content)) return;

  const mapped = mapThinkingContent(message.content, formatThinkingLabel);
  if (mapped.changed) {
    message.content = mapped.content;
  }
}

/**
 * 清洗 assistant 消息中的展示标签（发送给 LLM 前）
 */
function sanitizeThinkingBlocks(message: AssistantMessageLike): AssistantMessageLike {
  if (!Array.isArray(message.content)) return message;

  const mapped = mapThinkingContent(message.content, stripPresentationArtifacts);
  return mapped.changed ? { ...message, content: mapped.content } : message;
}

/**
 * 清洗 context 中所有 assistant 消息的 thinking 展示标签
 */
function sanitizeContextMessages(messages: unknown[]): void {
  let changed = false;
  const next = messages.map((msg) => {
    if (!isRecord(msg) || msg.role !== "assistant") return msg;
    const sanitized = sanitizeThinkingBlocks(msg as AssistantMessageLike);
    if (sanitized !== msg) { changed = true; return sanitized; }
    return msg;
  });
  if (changed) {
    messages.splice(0, messages.length, ...next);
  }
}

// ── 提取 assistant message ─────────────────────────────────────────────────

function extractAssistantMessage(event: unknown): AssistantMessageLike | undefined {
  if (!isRecord(event)) return undefined;
  const msg = event.message;
  if (!isRecord(msg) || msg.role !== "assistant") return undefined;
  return msg as AssistantMessageLike;
}

// ── 注册 ───────────────────────────────────────────────────────────────────

/**
 * 注册思考标签事件处理
 *
 * - message_update: 流式过程中为 thinking block 添加标签
 * - message_end: 最终消息持久化标签
 * - context: 发送给 LLM 前清洗标签
 */
export function registerThinkingLabeling(pi: ExtensionAPI): void {
  pi.on("message_update", async (event) => {
    const message = extractAssistantMessage(event);
    if (message) prefixThinkingBlocks(message);
  });

  pi.on("message_end", async (event) => {
    const message = extractAssistantMessage(event);
    if (message) prefixThinkingBlocks(message);
  });

  pi.on("context", async (event) => {
    if (isRecord(event) && Array.isArray(event.messages)) {
      sanitizeContextMessages(event.messages as unknown[]);
    }
  });
}
