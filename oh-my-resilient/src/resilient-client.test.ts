import { describe, it, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  ResilientClient,
  ResilientError,
  backoffDelayMs,
  defaultClassifyError,
  type ClassifiedError,
  type ProviderAdapter,
  type ResilientEvent,
  type StreamChunk,
} from "./resilient-client.ts";

// ── 辅助工具 ───────────────────────────────────────────────────────────────

/** 创建一个模拟适配器 */
function makeAdapter<T = string>(
  name: string,
  callFn: (params: unknown, signal?: AbortSignal) => Promise<T>,
  opts?: { classifyError?: (err: unknown) => ClassifiedError },
): ProviderAdapter<unknown, T, unknown> {
  return {
    name,
    call: callFn,
    classifyError: opts?.classifyError,
  };
}

/** 创建一个会按序列返回结果/抛错的适配器 */
function makeSequenceAdapter<T>(name: string, sequence: Array<{ result?: T; error?: unknown }>): ProviderAdapter<unknown, T, unknown> {
  let index = 0;
  return {
    name,
    async call() {
      const item = sequence[index++];
      if (!item) throw new Error("Sequence exhausted");
      if (item.error !== undefined) throw item.error;
      return item.result as T;
    },
  };
}

/** 创建 HTTP 风格的错误 */
function httpError(status: number, extra?: Record<string, unknown>) {
  return { status, message: `HTTP ${status}`, ...extra };
}

function networkError(code: string) {
  const err = new Error(`Network error: ${code}`);
  (err as unknown as Record<string, string>).code = code;
  return err;
}

// ── 默认错误分类器测试 ─────────────────────────────────────────────────────

describe("defaultClassifyError", () => {
  it("应将 401 分类为 fatal", () => {
    const result = defaultClassifyError(httpError(401));
    assert.equal(result.category, "fatal");
  });

  it("应将 403 分类为 fatal", () => {
    const result = defaultClassifyError(httpError(403));
    assert.equal(result.category, "fatal");
  });

  it("应将 400 分类为 fatal", () => {
    const result = defaultClassifyError(httpError(400));
    assert.equal(result.category, "fatal");
  });

  it("应将 429 分类为 capacity", () => {
    const result = defaultClassifyError(httpError(429));
    assert.equal(result.category, "capacity");
  });

  it("应将 529 分类为 capacity", () => {
    const result = defaultClassifyError(httpError(529));
    assert.equal(result.category, "capacity");
  });

  it("应将 500 分类为 transient", () => {
    const result = defaultClassifyError(httpError(500));
    assert.equal(result.category, "transient");
  });

  it("应将 502 分类为 transient", () => {
    const result = defaultClassifyError(httpError(502));
    assert.equal(result.category, "transient");
  });

  it("应将 ECONNRESET 分类为 transient", () => {
    const result = defaultClassifyError(networkError("ECONNRESET"));
    assert.equal(result.category, "transient");
  });

  it("应将 ETIMEDOUT 分类为 transient", () => {
    const result = defaultClassifyError(networkError("ETIMEDOUT"));
    assert.equal(result.category, "transient");
  });

  it("应将证书错误分类为 fatal", () => {
    const result = defaultClassifyError(networkError("CERT_HAS_EXPIRED"));
    assert.equal(result.category, "fatal");
  });

  it("应提取 Retry-After header（秒数）", () => {
    const err = { status: 429, headers: { "retry-after": "30" } };
    const result = defaultClassifyError(err);
    assert.equal(result.category, "capacity");
    assert.equal(result.retryAfterMs, 30_000);
  });

  it("应将 retryAfter 属性转换为毫秒", () => {
    const err = { status: 429, retryAfter: 5 };
    const result = defaultClassifyError(err);
    assert.equal(result.retryAfterMs, 5_000);
  });
});

// ── 退避计算测试 ───────────────────────────────────────────────────────────

describe("backoffDelayMs", () => {
  it("attempt=0 时基础值应约为 1000ms", () => {
    // 跑 100 次取范围验证抖动
    const values = Array.from({ length: 100 }, () => backoffDelayMs(0));
    for (const v of values) {
      assert.ok(v >= 800, `${v} should be >= 800`);
      assert.ok(v <= 1200, `${v} should be <= 1200`);
    }
  });

  it("attempt=1 时基础值应约为 2000ms", () => {
    const values = Array.from({ length: 100 }, () => backoffDelayMs(1));
    for (const v of values) {
      assert.ok(v >= 1600, `${v} should be >= 1600`);
      assert.ok(v <= 2400, `${v} should be <= 2400`);
    }
  });

  it("应在 60s 处封顶", () => {
    const values = Array.from({ length: 100 }, () => backoffDelayMs(10));
    for (const v of values) {
      assert.ok(v <= 72_000, `${v} should be <= 72000`); // 60000 * 1.2
      assert.ok(v >= 48_000, `${v} should be >= 48000`); // 60000 * 0.8
    }
  });
});

// ── ResilientClient.call 测试 ─────────────────────────────────────────────

describe("ResilientClient.call", () => {
  it("成功请求应直接返回，无额外延迟", async () => {
    const client = new ResilientClient();
    const adapter = makeAdapter("test", async () => "ok");
    const result = await client.call(adapter, {});
    assert.equal(result, "ok");
  });

  it("fatal 错误应立即失败，不重试", async () => {
    const events: ResilientEvent[] = [];
    const client = new ResilientClient({ onEvent: (e) => events.push(e) });
    const adapter = makeAdapter("test", async () => { throw httpError(401); });

    await assert.rejects(
      () => client.call(adapter, {}),
      (err: unknown) => {
        assert.ok(err instanceof ResilientError);
        assert.equal(err.attempts, 1);
        return true;
      },
    );

    // 不应有 retry 事件
    assert.equal(events.filter((e) => e.type === "retry").length, 0);
  });

  it("transient 错误应重试直到成功", async () => {
    const events: ResilientEvent[] = [];
    const client = new ResilientClient({ maxRetries: 8, onEvent: (e) => events.push(e) });
    const adapter = makeSequenceAdapter<string>("test", [
      { error: httpError(500) },
      { error: httpError(502) },
      { result: "recovered" },
    ]);

    const result = await client.call(adapter, {});
    assert.equal(result, "recovered");
    assert.equal(events.filter((e) => e.type === "retry").length, 2);
  });

  it("重试耗尽后应抛出 ResilientError", async () => {
    const client = new ResilientClient({ maxRetries: 3 });
    const adapter = makeAdapter("test", async () => { throw httpError(500); });

    await assert.rejects(
      () => client.call(adapter, {}),
      (err: unknown) => {
        assert.ok(err instanceof ResilientError);
        assert.equal(err.attempts, 3);
        assert.deepEqual(err.nodesAttempted, ["test"]);
        return true;
      },
    );
  });

  it("降级链应在主节点耗尽后切到备用节点", async () => {
    const events: ResilientEvent[] = [];
    const client = new ResilientClient({ maxRetries: 2, onEvent: (e) => events.push(e) });

    const primary = makeAdapter("primary", async () => { throw httpError(500); });
    const fallback = makeAdapter("fallback", async () => "from-fallback");

    const result = await client.call(
      [{ adapter: primary, params: {} }, { adapter: fallback, params: {} }],
    );
    assert.equal(result, "from-fallback");

    const fallbackEvents = events.filter((e) => e.type === "fallback");
    assert.equal(fallbackEvents.length, 1);
    if (fallbackEvents[0]!.type === "fallback") {
      assert.equal(fallbackEvents[0]!.fromAdapter, "primary");
      assert.equal(fallbackEvents[0]!.toAdapter, "fallback");
    }
  });

  it("fatal 错误不应触发降级", async () => {
    const client = new ResilientClient({ maxRetries: 3 });
    const primary = makeAdapter("primary", async () => { throw httpError(401); });
    const fallback = makeAdapter("fallback", async () => "nope");

    await assert.rejects(
      () => client.call([{ adapter: primary, params: {} }, { adapter: fallback, params: {} }]),
      (err: unknown) => {
        assert.ok(err instanceof ResilientError);
        assert.deepEqual(err.nodesAttempted, ["primary"]);
        return true;
      },
    );
  });

  it("totalTimeout 应中断重试", async () => {
    const events: ResilientEvent[] = [];
    const client = new ResilientClient({ maxRetries: 100, totalTimeout: 50, onEvent: (e) => events.push(e) });
    const adapter = makeAdapter("slow", async () => {
      await new Promise((r) => setTimeout(r, 30));
      throw httpError(500);
    });

    await assert.rejects(
      () => client.call(adapter, {}),
      (err: unknown) => err instanceof ResilientError,
    );

    assert.ok(events.some((e) => e.type === "timeout"));
  });

  it("AbortSignal 应立即中断", async () => {
    const controller = new AbortController();
    const client = new ResilientClient({ maxRetries: 100 });
    const adapter = makeAdapter("abortable", async (_params, signal) => {
      await new Promise((_, reject) => {
        signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      });
      return "never";
    });

    // 10ms 后取消
    setTimeout(() => controller.abort(), 10);

    await assert.rejects(
      () => client.call(adapter, {}, controller.signal),
      (err: unknown) => {
        assert.ok(err instanceof DOMException);
        assert.equal(err.name, "AbortError");
        return true;
      },
    );
  });
});

// ── Watchdog 模式测试 ──────────────────────────────────────────────────────

describe("Watchdog 模式", () => {
  it("capacity 错误应在 watchdog 模式下超过 maxRetries 继续重试", async () => {
    let callCount = 0;
    const client = new ResilientClient({ maxRetries: 2, watchdog: true, watchdogTimeout: 30_000 });
    const adapter = makeAdapter("watchdog-test", async () => {
      callCount++;
      if (callCount < 4) throw httpError(529);
      return "recovered";
    });

    const result = await client.call(adapter, {});
    assert.equal(result, "recovered");
    // callCount=4 意味着重试了 3 次，超过了 maxRetries=2 的限制
    assert.ok(callCount > 2 + 1, `callCount ${callCount} should exceed maxRetries+1`);
  });

  it("transient 错误不应受 watchdog 影响，仍受 maxRetries 限制", async () => {
    const client = new ResilientClient({ maxRetries: 2, watchdog: true });
    const adapter = makeAdapter("watchdog-transient", async () => { throw httpError(500); });

    await assert.rejects(
      () => client.call(adapter, {}),
      (err: unknown) => {
        assert.ok(err instanceof ResilientError);
        assert.equal((err as ResilientError).attempts, 2);
        return true;
      },
    );
  });

  it("watchdogTimeout 应限制 watchdog 持续时间", async () => {
    const events: ResilientEvent[] = [];
    const client = new ResilientClient({
      maxRetries: 2,
      watchdog: true,
      watchdogTimeout: 50,
      onEvent: (e) => events.push(e),
    });
    const adapter = makeAdapter("watchdog-timeout", async () => {
      await new Promise((r) => setTimeout(r, 20));
      throw httpError(429);
    });

    await assert.rejects(
      () => client.call(adapter, {}),
      (err: unknown) => {
        assert.ok(err instanceof ResilientError);
        return true;
      },
    );

    assert.ok(events.some((e) => e.type === "timeout" && e.phase === "watchdog"));
  });
});

// ── Retry-After 处理测试 ──────────────────────────────────────────────────

describe("Retry-After 处理", () => {
  it("应尊重 Retry-After 值（取 max）", async () => {
    const events: ResilientEvent[] = [];
    const client = new ResilientClient({ maxRetries: 3, onEvent: (e) => events.push(e) });
    let callCount = 0;
    const adapter = makeAdapter("retry-after", async () => {
      callCount++;
      if (callCount === 1) throw { status: 429, retryAfter: 10 }; // 10 秒
      return "ok";
    });

    const result = await client.call(adapter, {});
    assert.equal(result, "ok");

    // 第一次重试的 delay 应该 >= 10000（Retry-After）
    const retryEvent = events.find((e) => e.type === "retry");
    assert.ok(retryEvent);
    if (retryEvent!.type === "retry") {
      assert.ok(retryEvent!.delayMs >= 10_000, `delay ${retryEvent!.delayMs} should be >= 10000`);
    }
  });
});

// ── callStream 测试 ────────────────────────────────────────────────────────

describe("ResilientClient.callStream", () => {
  /** 创建支持流式的适配器 */
  function makeStreamAdapter(
    name: string,
    chunks: Array<StreamChunk<string>>,
    opts?: { failAfter?: number; connectError?: unknown },
  ): ProviderAdapter<unknown, unknown, string> {
    return {
      name,
      async call() { throw new Error("Not implemented"); },
      async *callStream(_params, _signal) {
        if (opts?.connectError) throw opts.connectError;
        let emitted = 0;
        for (const chunk of chunks) {
          if (opts?.failAfter !== undefined && emitted >= opts.failAfter) {
            throw httpError(500);
          }
          yield chunk;
          emitted++;
        }
      },
    };
  }

  it("成功流式应返回所有 chunk 并标记 complete", async () => {
    const client = new ResilientClient();
    const adapter = makeStreamAdapter("stream-ok", [
      { data: "hello ", isContent: true },
      { data: "world", isContent: true },
    ]);

    const { stream, meta } = await client.callStream(adapter, {});
    const chunks: string[] = [];
    for await (const chunk of stream) chunks.push(chunk);

    assert.deepEqual(chunks, ["hello ", "world"]);
    const m = await meta;
    assert.equal(m.complete, true);
    assert.equal(m.usedAdapter, "stream-ok");
  });

  it("已输出内容后断线应保留内容并标记 incomplete", async () => {
    const events: ResilientEvent[] = [];
    const client = new ResilientClient({ onEvent: (e) => events.push(e) });
    const adapter = makeStreamAdapter("stream-break", [
      { data: "partial", isContent: true },
      { data: " content", isContent: true },
      { data: " more", isContent: true },
    ], { failAfter: 2 });

    const { stream, meta } = await client.callStream(adapter, {});
    const chunks: string[] = [];
    for await (const chunk of stream) chunks.push(chunk);

    assert.deepEqual(chunks, ["partial", " content"]);
    const m = await meta;
    assert.equal(m.complete, false);
    assert.ok(events.some((e) => e.type === "stream-interrupted" && e.hasContent === true));
  });

  it("连接失败应走重试逻辑", async () => {
    const events: ResilientEvent[] = [];
    const client = new ResilientClient({ maxRetries: 3, onEvent: (e) => events.push(e) });
    let callCount = 0;

    const adapter: ProviderAdapter<unknown, unknown, string> = {
      name: "stream-retry",
      async call() { throw new Error("Not implemented"); },
      async *callStream() {
        callCount++;
        if (callCount < 3) throw httpError(502);
        yield { data: "success", isContent: true };
      },
    };

    const { stream, meta } = await client.callStream(adapter, {});
    const chunks: string[] = [];
    for await (const chunk of stream) chunks.push(chunk);

    assert.deepEqual(chunks, ["success"]);
    assert.equal((await meta).complete, true);
    assert.equal(events.filter((e) => e.type === "retry").length, 2);
  });
});

// ── 自定义 classifyError 测试 ──────────────────────────────────────────────

describe("自定义 classifyError", () => {
  it("Adapter 可覆盖默认分类逻辑", async () => {
    const client = new ResilientClient({ maxRetries: 3 });
    // 自定义分类器把所有错误都归为 fatal
    const adapter = makeAdapter("custom-classify", async () => { throw httpError(500); }, {
      classifyError: () => ({ category: "fatal" }),
    });

    await assert.rejects(
      () => client.call(adapter, {}),
      (err: unknown) => {
        assert.ok(err instanceof ResilientError);
        assert.equal((err as ResilientError).attempts, 1); // 不重试
        return true;
      },
    );
  });
});
