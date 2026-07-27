/**
 * oh-my-resilient — 通用 API 调用弹性机制
 *
 * 提供与具体 API 提供商解耦的重试、指数退避、降级引擎。
 * 新增 API 提供商只需实现 ProviderAdapter 接口即可复用全套逻辑。
 */

// ── 错误分类 ───────────────────────────────────────────────────────────────

/** 引擎层面的三种错误类别 */
export type ErrorCategory = "capacity" | "transient" | "fatal";

/** 错误分类结果，附带可选元数据 */
export interface ClassifiedError {
  readonly category: ErrorCategory;
  /** 服务端建议的重试等待秒数（来自 Retry-After header） */
  readonly retryAfterMs?: number;
  /** 原始错误详情，供日志使用 */
  readonly metadata?: Record<string, unknown>;
}

// ── 适配器接口 ─────────────────────────────────────────────────────────────

/** 流式 chunk 包装，Adapter 标记哪些是内容事件 */
export interface StreamChunk<T = unknown> {
  readonly data: T;
  /** 为 true 时表示这是内容事件（非元数据/协议帧） */
  readonly isContent: boolean;
}

/**
 * 提供商适配器接口。
 * 泛型 TParams = 业务层请求参数，TResponse = 响应类型，TChunk = 流式 chunk 类型。
 */
export interface ProviderAdapter<TParams = unknown, TResponse = unknown, TChunk = unknown> {
  /** 适配器名称，用于日志和事件上报 */
  readonly name: string;

  /** 发起非流式请求 */
  call(params: TParams, signal?: AbortSignal): Promise<TResponse>;

  /** 发起流式请求，返回 AsyncIterable 的 StreamChunk */
  callStream?(params: TParams, signal?: AbortSignal): AsyncIterable<StreamChunk<TChunk>>;

  /**
   * 将提供商特有的错误映射为统一分类。
   * 不实现则使用默认的通用分类器。
   */
  classifyError?(error: unknown): ClassifiedError;
}

// ── 事件系统（可观测性） ───────────────────────────────────────────────────

export type ResilientEvent =
  | {
      readonly type: "retry";
      readonly attempt: number;
      readonly delayMs: number;
      readonly category: ErrorCategory;
      readonly adapterName: string;
      readonly error: unknown;
    }
  | {
      readonly type: "fallback";
      readonly fromAdapter: string;
      readonly toAdapter: string;
      readonly reason: string;
    }
  | {
      readonly type: "timeout";
      readonly elapsedMs: number;
      readonly phase: "retry" | "watchdog" | "total";
    }
  | {
      readonly type: "exhausted";
      readonly totalAttempts: number;
      readonly nodesAttempted: string[];
      readonly elapsedMs: number;
    }
  | {
      readonly type: "stream-interrupted";
      readonly hasContent: boolean;
      readonly adapterName: string;
    };

// ── 配置 ───────────────────────────────────────────────────────────────────

export interface ResilientClientConfig {
  /** 每个降级节点的最大重试次数，默认 8 */
  readonly maxRetries?: number;
  /** 全局端到端超时（ms），超过后无论在哪个节点都直接失败 */
  readonly totalTimeout?: number;
  /** 是否启用 watchdog 模式（仅对 capacity 错误生效） */
  readonly watchdog?: boolean;
  /** watchdog 超时（ms），超过后放弃当前节点进入降级 */
  readonly watchdogTimeout?: number;
  /** 可观测性回调，fire-and-forget */
  readonly onEvent?: (event: ResilientEvent) => void;
}

// ── 降级链节点 ─────────────────────────────────────────────────────────────

export interface FallbackNode<TParams = unknown, TResponse = unknown, TChunk = unknown> {
  readonly adapter: ProviderAdapter<TParams, TResponse, TChunk>;
  readonly params: TParams;
}

// ── 流式返回类型 ───────────────────────────────────────────────────────────

export interface StreamMeta {
  /** 流是否完整结束（false 表示断线中断） */
  readonly complete: boolean;
  /** 实际使用的适配器名称 */
  readonly usedAdapter: string;
}

export interface StreamResponse<TChunk = unknown> {
  readonly stream: AsyncIterable<TChunk>;
  readonly meta: Promise<StreamMeta>;
}

// ── 最终错误 ───────────────────────────────────────────────────────────────

export class ResilientError extends Error {
  readonly cause: unknown;
  readonly attempts: number;
  readonly nodesAttempted: string[];
  readonly elapsedMs: number;

  constructor(opts: {
    message: string;
    cause: unknown;
    attempts: number;
    nodesAttempted: string[];
    elapsedMs: number;
  }) {
    super(opts.message);
    this.name = "ResilientError";
    this.cause = opts.cause;
    this.attempts = opts.attempts;
    this.nodesAttempted = opts.nodesAttempted;
    this.elapsedMs = opts.elapsedMs;
  }
}

// ── 默认错误分类器 ─────────────────────────────────────────────────────────

const TRANSIENT_NETWORK_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EPIPE",
  "UND_ERR_SOCKET",
]);

export function defaultClassifyError(error: unknown): ClassifiedError {
  // HTTP 状态码判断
  const status = extractStatus(error);
  if (status !== undefined) {
    if (status === 401 || status === 403) {
      return { category: "fatal", metadata: { reason: "auth", status } };
    }
    if (status === 400) {
      return { category: "fatal", metadata: { reason: "bad_request", status } };
    }
    if (status === 429 || status === 529) {
      const retryAfterMs = extractRetryAfter(error);
      return { category: "capacity", retryAfterMs, metadata: { status } };
    }
    if (status >= 500) {
      return { category: "transient", metadata: { status } };
    }
  }

  // Node.js 网络错误
  const code = (error as { code?: string })?.code;
  if (code && TRANSIENT_NETWORK_CODES.has(code)) {
    return { category: "transient", metadata: { code } };
  }

  // TLS/证书错误
  if (code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE" || code === "CERT_HAS_EXPIRED" || code === "ERR_TLS_CERT_ALTNAME_INVALID") {
    return { category: "fatal", metadata: { reason: "certificate", code } };
  }

  // 未知错误默认为 transient（保守策略：允许重试）
  return { category: "transient", metadata: { reason: "unknown" } };
}

function extractStatus(error: unknown): number | undefined {
  if (error && typeof error === "object") {
    const e = error as Record<string, unknown>;
    if (typeof e.status === "number") return e.status;
    if (typeof e.statusCode === "number") return e.statusCode;
    if (e.response && typeof e.response === "object") {
      const resp = e.response as Record<string, unknown>;
      if (typeof resp.status === "number") return resp.status;
    }
  }
  return undefined;
}

function extractRetryAfter(error: unknown): number | undefined {
  if (error && typeof error === "object") {
    const e = error as Record<string, unknown>;
    // 直接在错误对象上
    if (typeof e.retryAfter === "number") return e.retryAfter * 1000;
    // headers 中
    const headers = (e.headers ?? (e.response as Record<string, unknown>)?.headers) as Record<string, string> | undefined;
    if (headers) {
      const val = headers["retry-after"] ?? headers["Retry-After"];
      if (val) {
        const seconds = Number(val);
        if (!Number.isNaN(seconds)) return seconds * 1000;
        // 尝试解析为日期
        const date = Date.parse(val);
        if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
      }
    }
  }
  return undefined;
}

// ── 退避计算 ───────────────────────────────────────────────────────────────

/**
 * 指数退避 + ±20% 抖动。
 * attempt 从 0 开始，公式：min(60s, 1s * 2^attempt) * (1 ± 0.2 * random)
 */
export function backoffDelayMs(attempt: number): number {
  const base = Math.min(60_000, 1_000 * Math.pow(2, attempt));
  const jitter = 1 + (Math.random() * 0.4 - 0.2); // 0.8 ~ 1.2
  return Math.round(base * jitter);
}

// ── 工具函数 ───────────────────────────────────────────────────────────────

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    }, { once: true });
  });
}

// ── ResilientClient ────────────────────────────────────────────────────────

export class ResilientClient {
  private readonly maxRetries: number;
  private readonly totalTimeout: number | undefined;
  private readonly watchdog: boolean;
  private readonly watchdogTimeout: number | undefined;
  private readonly onEvent: ((event: ResilientEvent) => void) | undefined;

  constructor(config: ResilientClientConfig = {}) {
    this.maxRetries = config.maxRetries ?? 8;
    this.totalTimeout = config.totalTimeout;
    this.watchdog = config.watchdog ?? false;
    this.watchdogTimeout = config.watchdogTimeout;
    this.onEvent = config.onEvent;
  }

  private emit(event: ResilientEvent): void {
    try { this.onEvent?.(event); } catch { /* fire-and-forget */ }
  }

  private classifyError<P, R, C>(adapter: ProviderAdapter<P, R, C>, error: unknown): ClassifiedError {
    return adapter.classifyError?.(error) ?? defaultClassifyError(error);
  }

  // ── call 重载 ──────────────────────────────────────────────────────────

  /** 单节点调用（无降级链） */
  call<P, R>(adapter: ProviderAdapter<P, R, unknown>, params: P, signal?: AbortSignal): Promise<R>;
  /** 多节点调用（带降级链） */
  call<R>(nodes: FallbackNode<unknown, R, unknown>[], signal?: AbortSignal): Promise<R>;
  async call(...args: unknown[]): Promise<unknown> {
    let nodes: FallbackNode<unknown, unknown, unknown>[];
    let signal: AbortSignal | undefined;

    if (Array.isArray(args[0])) {
      nodes = args[0] as FallbackNode<unknown, unknown, unknown>[];
      signal = args[1] as AbortSignal | undefined;
    } else {
      const adapter = args[0] as ProviderAdapter<unknown, unknown, unknown>;
      const params = args[1] as unknown;
      signal = args[2] as AbortSignal | undefined;
      nodes = [{ adapter, params }];
    }

    const startTime = Date.now();
    let totalAttempts = 0;
    const nodesAttempted: string[] = [];
    let lastError: unknown;

    for (const node of nodes) {
      nodesAttempted.push(node.adapter.name);
      const result = await this.retryLoop(node.adapter, node.params, signal, startTime);
      totalAttempts += result.attempts;

      if (result.success) {
        return result.value;
      }

      lastError = result.lastError;
      const classified = this.classifyError(node.adapter, lastError);

      // fatal 错误不触发降级
      if (classified.category === "fatal") break;

      // 上报降级事件（如果还有下一个节点）
      const nextNode = nodes[nodes.indexOf(node) + 1];
      if (nextNode) {
        this.emit({
          type: "fallback",
          fromAdapter: node.adapter.name,
          toAdapter: nextNode.adapter.name,
          reason: `Retries exhausted (${result.attempts} attempts)`,
        });
      }
    }

    const elapsedMs = Date.now() - startTime;
    this.emit({ type: "exhausted", totalAttempts, nodesAttempted, elapsedMs });

    throw new ResilientError({
      message: `All ${nodesAttempted.length} node(s) failed after ${totalAttempts} total attempts (${elapsedMs}ms)`,
      cause: lastError,
      attempts: totalAttempts,
      nodesAttempted,
      elapsedMs,
    });
  }

  // ── callStream 重载 ────────────────────────────────────────────────────

  /** 单节点流式调用 */
  callStream<P, C>(adapter: ProviderAdapter<P, unknown, C>, params: P, signal?: AbortSignal): Promise<StreamResponse<C>>;
  /** 多节点流式调用 */
  callStream<C>(nodes: FallbackNode<unknown, unknown, C>[], signal?: AbortSignal): Promise<StreamResponse<C>>;
  async callStream(...args: unknown[]): Promise<StreamResponse<unknown>> {
    let nodes: FallbackNode<unknown, unknown, unknown>[];
    let signal: AbortSignal | undefined;

    if (Array.isArray(args[0])) {
      nodes = args[0] as FallbackNode<unknown, unknown, unknown>[];
      signal = args[1] as AbortSignal | undefined;
    } else {
      const adapter = args[0] as ProviderAdapter<unknown, unknown, unknown>;
      const params = args[1] as unknown;
      signal = args[2] as AbortSignal | undefined;
      nodes = [{ adapter, params }];
    }

    const startTime = Date.now();
    let totalAttempts = 0;
    const nodesAttempted: string[] = [];
    let lastError: unknown;

    for (const node of nodes) {
      nodesAttempted.push(node.adapter.name);

      if (!node.adapter.callStream) {
        // 适配器不支持流式，跳过
        continue;
      }

      const result = await this.streamRetryLoop(node.adapter, node.params, signal, startTime);
      totalAttempts += result.attempts;

      if (result.success) {
        return result.value as StreamResponse<unknown>;
      }

      lastError = result.lastError;
      const classified = this.classifyError(node.adapter, lastError);
      if (classified.category === "fatal") break;

      const nextNode = nodes[nodes.indexOf(node) + 1];
      if (nextNode) {
        this.emit({
          type: "fallback",
          fromAdapter: node.adapter.name,
          toAdapter: nextNode.adapter.name,
          reason: `Stream retries exhausted (${result.attempts} attempts)`,
        });
      }
    }

    const elapsedMs = Date.now() - startTime;
    this.emit({ type: "exhausted", totalAttempts, nodesAttempted, elapsedMs });

    throw new ResilientError({
      message: `All ${nodesAttempted.length} node(s) failed for stream after ${totalAttempts} total attempts (${elapsedMs}ms)`,
      cause: lastError,
      attempts: totalAttempts,
      nodesAttempted,
      elapsedMs,
    });
  }

  // ── 内部：非流式重试循环 ───────────────────────────────────────────────

  private async retryLoop<P, R, C>(
    adapter: ProviderAdapter<P, R, C>,
    params: P,
    signal: AbortSignal | undefined,
    globalStartTime: number,
  ): Promise<{ success: true; value: R; attempts: number } | { success: false; lastError: unknown; attempts: number }> {
    let attempt = 0;
    const watchdogStart = Date.now();

    while (true) {
      // 检查全局超时
      if (this.totalTimeout && (Date.now() - globalStartTime) >= this.totalTimeout) {
        this.emit({ type: "timeout", elapsedMs: Date.now() - globalStartTime, phase: "total" });
        return { success: false, lastError: new Error("Total timeout exceeded"), attempts: attempt };
      }

      try {
        const result = await adapter.call(params, signal);
        return { success: true, value: result, attempts: attempt + 1 };
      } catch (error: unknown) {
        // AbortError 直接抛出，不重试不降级
        if (isAbortError(error)) throw error;

        const classified = this.classifyError(adapter, error);

        // fatal 错误立即返回
        if (classified.category === "fatal") {
          return { success: false, lastError: error, attempts: attempt + 1 };
        }

        attempt++;

        // 判断是否应该继续重试
        const shouldContinue = this.shouldRetry(classified.category, attempt, watchdogStart);
        if (!shouldContinue) {
          return { success: false, lastError: error, attempts: attempt };
        }

        // 计算退避时间
        const formulaDelay = backoffDelayMs(attempt - 1);
        const delayMs = classified.retryAfterMs
          ? Math.max(classified.retryAfterMs, formulaDelay)
          : formulaDelay;

        // 检查退避后是否会超过 totalTimeout
        if (this.totalTimeout) {
          const remaining = this.totalTimeout - (Date.now() - globalStartTime);
          if (delayMs >= remaining) {
            this.emit({ type: "timeout", elapsedMs: Date.now() - globalStartTime, phase: "total" });
            return { success: false, lastError: error, attempts: attempt };
          }
        }

        this.emit({
          type: "retry",
          attempt,
          delayMs,
          category: classified.category,
          adapterName: adapter.name,
          error,
        });

        await sleep(delayMs, signal);
      }
    }
  }

  // ── 内部：流式重试循环 ─────────────────────────────────────────────────

  private async streamRetryLoop<P, R, C>(
    adapter: ProviderAdapter<P, R, C>,
    params: P,
    signal: AbortSignal | undefined,
    globalStartTime: number,
  ): Promise<{ success: true; value: StreamResponse<C>; attempts: number } | { success: false; lastError: unknown; attempts: number }> {
    let attempt = 0;
    const watchdogStart = Date.now();

    while (true) {
      if (this.totalTimeout && (Date.now() - globalStartTime) >= this.totalTimeout) {
        this.emit({ type: "timeout", elapsedMs: Date.now() - globalStartTime, phase: "total" });
        return { success: false, lastError: new Error("Total timeout exceeded"), attempts: attempt };
      }

      try {
        const sourceStream = adapter.callStream!(params, signal);
        // 尝试获取第一个 chunk 来判断连接是否成功
        const iterator = sourceStream[Symbol.asyncIterator]();
        const first = await iterator.next();

        if (first.done) {
          // 空流，视为成功
          const emptyStream = emptyAsyncIterable<C>();
          const meta = Promise.resolve({ complete: true, usedAdapter: adapter.name });
          return { success: true, value: { stream: emptyStream, meta }, attempts: attempt + 1 };
        }

        // 连接成功，包装剩余流并追踪断线
        const response = this.wrapStream(adapter, iterator, first.value, signal);
        return { success: true, value: response, attempts: attempt + 1 };
      } catch (error: unknown) {
        if (isAbortError(error)) throw error;

        const classified = this.classifyError(adapter, error);
        if (classified.category === "fatal") {
          return { success: false, lastError: error, attempts: attempt + 1 };
        }

        attempt++;

        const shouldContinue = this.shouldRetry(classified.category, attempt, watchdogStart);
        if (!shouldContinue) {
          return { success: false, lastError: error, attempts: attempt };
        }

        const formulaDelay = backoffDelayMs(attempt - 1);
        const delayMs = classified.retryAfterMs
          ? Math.max(classified.retryAfterMs, formulaDelay)
          : formulaDelay;

        if (this.totalTimeout) {
          const remaining = this.totalTimeout - (Date.now() - globalStartTime);
          if (delayMs >= remaining) {
            this.emit({ type: "timeout", elapsedMs: Date.now() - globalStartTime, phase: "total" });
            return { success: false, lastError: error, attempts: attempt };
          }
        }

        this.emit({
          type: "retry",
          attempt,
          delayMs,
          category: classified.category,
          adapterName: adapter.name,
          error,
        });

        await sleep(delayMs, signal);
      }
    }
  }

  // ── 内部：包装流并处理中途断线 ─────────────────────────────────────────

  private wrapStream<P, R, C>(
    adapter: ProviderAdapter<P, R, C>,
    iterator: AsyncIterator<StreamChunk<C>>,
    firstChunk: StreamChunk<C>,
    _signal?: AbortSignal,
  ): StreamResponse<C> {
    let hasEmittedContent = firstChunk.isContent;
    let complete = false;
    let resolveMetaFn: (meta: StreamMeta) => void;
    const metaPromise = new Promise<StreamMeta>((resolve) => { resolveMetaFn = resolve; });

    const self = this;

    async function* generateChunks(): AsyncGenerator<C> {
      // yield 第一个 chunk 的数据
      yield firstChunk.data;

      try {
        while (true) {
          const next = await iterator.next();
          if (next.done) {
            complete = true;
            break;
          }
          if (next.value.isContent) {
            hasEmittedContent = true;
          }
          yield next.value.data;
        }
      } catch (error: unknown) {
        // 流中途断线
        self.emit({
          type: "stream-interrupted",
          hasContent: hasEmittedContent,
          adapterName: adapter.name,
        });

        if (!hasEmittedContent) {
          // 未输出内容前断线，向上抛错（调用方可决定重试）
          throw error;
        }
        // 已输出内容后断线，静默结束，标记 incomplete
      } finally {
        resolveMetaFn!({ complete, usedAdapter: adapter.name });
      }
    }

    return { stream: generateChunks(), meta: metaPromise };
  }

  // ── 内部：判断是否应该继续重试 ─────────────────────────────────────────

  private shouldRetry(category: ErrorCategory, attempt: number, watchdogStart: number): boolean {
    if (category === "capacity" && this.watchdog) {
      // watchdog 模式：capacity 错误不设重试上限，但受 watchdogTimeout 限制
      if (this.watchdogTimeout) {
        const elapsed = Date.now() - watchdogStart;
        if (elapsed >= this.watchdogTimeout) {
          this.emit({ type: "timeout", elapsedMs: elapsed, phase: "watchdog" });
          return false;
        }
      }
      return true;
    }
    // 非 watchdog：受 maxRetries 限制
    return attempt < this.maxRetries;
  }
}

// ── 工具函数 ───────────────────────────────────────────────────────────────

function isAbortError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === "AbortError") return true;
  if (error && typeof error === "object" && (error as { name?: string }).name === "AbortError") return true;
  return false;
}

async function* emptyAsyncIterable<T>(): AsyncGenerator<T> {
  // 空的异步迭代器
}
