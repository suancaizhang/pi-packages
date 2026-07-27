/**
 * End-to-end smoke tests: manager behavior through a real ManagedRuntime,
 * exactly as the tool handlers drive it. The registry is test-only: scripted
 * stub sessions registered under the kiro/claude names (the production
 * backends launch real processes and have their own live test files).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { Effect, Layer, ManagedRuntime } from "effect";
import { BackendRegistry, type SubagentBackend } from "./backend.ts";
import { makeStubBackend } from "./backends/stub.ts";
import type { BackendName, ParentContext, SpawnTask } from "./domain.ts";
import {
  SubagentManager,
  SubagentManagerLive,
  type SubagentManagerShape,
} from "./manager.ts";
import { runTool } from "./runtime.ts";

const TestRegistryLive = Layer.sync(BackendRegistry, () => {
  const backends: SubagentBackend[] = [
    makeStubBackend({
      backend: "pi",
      defaultModelLabel: "pi/sonnet-4",
      contextWindow: 200_000,
      toolName: "Read",
      cadenceMs: 30,
    }),
    makeStubBackend({
      backend: "kiro",
      defaultModelLabel: "kiro/sonnet-4",
      contextWindow: 200_000,
      toolName: "read_file",
      cadenceMs: 30,
    }),
    makeStubBackend({
      backend: "claude",
      defaultModelLabel: "claude/sonnet",
      contextWindow: 200_000,
      toolName: "Bash",
      cadenceMs: 40,
    }),
  ];
  return new Map<BackendName, SubagentBackend>(
    backends.map((backend) => [backend.name, backend]),
  );
});

const createTestRuntime = () =>
  ManagedRuntime.make(SubagentManagerLive.pipe(Layer.provide(TestRegistryLive)));

const parent: ParentContext = { parentCwd: process.cwd(), projectTrusted: false };

function task(prompt: string): SpawnTask {
  return { prompt, title: "test", cwd: process.cwd(), parent };
}

async function withManager(run: (manager: SubagentManagerShape, runtime: ReturnType<typeof createTestRuntime>) => Promise<void>) {
  const runtime = createTestRuntime();
  try {
    const manager = await runtime.runPromise(SubagentManager);
    await run(manager, runtime);
  } finally {
    await runtime.dispose();
  }
}

test("stub subagent completes and delivers a final result", async () => {
  await withManager(async (manager, runtime) => {
    const settled: Array<{ id: string; consumed: boolean }> = [];
    manager.view.setOnSettled((snap, consumed) => settled.push({ id: snap.id, consumed }));

    const snap = await runTool(runtime, manager.spawn("kiro", task("Say hello to the tests")));
    assert.equal(snap.status, "running");
    assert.equal(snap.backend, "kiro");
    assert.ok(snap.meta.sessionFilePath);

    await runTool(runtime, manager.waitFor([snap.id]));
    const done = manager.view.get(snap.id);
    assert.ok(done);
    assert.equal(done.status, "done");
    assert.match(done.finalText, /\[stub:kiro\] completed: Say hello to the tests/);
    assert.ok(done.turns >= 2);
    assert.ok(done.transcript.some((item) => item.kind === "toolResult"));
    assert.deepEqual(settled, [{ id: snap.id, consumed: true }]);
  });
});

test("FAIL: prompts settle as errors; unconsumed settles are delivered", async () => {
  await withManager(async (manager, runtime) => {
    const settled: Array<{ id: string; consumed: boolean }> = [];
    manager.view.setOnSettled((snap, consumed) => settled.push({ id: snap.id, consumed }));

    const snap = await runTool(runtime, manager.spawn("claude", task("FAIL: blow up please")));
    while (manager.view.get(snap.id)?.status === "running") {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const failed = manager.view.get(snap.id);
    assert.equal(failed?.status, "error");
    assert.match(failed?.errorText ?? "", /task failed/);
    assert.deepEqual(settled, [{ id: snap.id, consumed: false }]);
  });
});

test("cancel interrupts a running stub subagent", async () => {
  await withManager(async (manager, runtime) => {
    const snap = await runTool(runtime, manager.spawn("kiro", task("Long running task")));
    const report = await runTool(runtime, manager.cancel([snap.id]));
    assert.deepEqual(report, [{ id: snap.id, title: "test", status: "error", cancelled: true }]);
    assert.equal(manager.view.get(snap.id)?.errorText, "Run was aborted");
  });
});

test("spawn origin propagates to ids, snapshots, and settlement", async () => {
  await withManager(async (manager, runtime) => {
    const settled: Array<{ id: string; origin: string }> = [];
    manager.view.setOnSettled((snap) => settled.push({ id: snap.id, origin: snap.origin }));

    const model = await runTool(runtime, manager.spawn("kiro", task("model task")));
    const btw = await runTool(runtime, manager.spawn("claude", { ...task("side question"), origin: "btw" }));

    assert.match(model.id, /^sa-/);
    assert.equal(model.origin, "model");
    assert.match(btw.id, /^btw-/);
    assert.equal(btw.origin, "btw");

    await runTool(runtime, manager.cancel([model.id, btw.id]));
    assert.deepEqual(
      settled.sort((a, b) => a.id.localeCompare(b.id)),
      [{ id: btw.id, origin: "btw" }, { id: model.id, origin: "model" }].sort((a, b) => a.id.localeCompare(b.id)),
    );
  });
});

test("the global concurrency cap includes by-the-way sessions", async () => {
  await withManager(async (manager, runtime) => {
    const tasks: SpawnTask[] = [
      { ...task("side question"), origin: "btw" },
      task("Task 2"),
      task("Task 3"),
      task("Task 4"),
    ];
    const spawns = await runTool(runtime, Effect.forEach(tasks, (spawnTask) => manager.spawn("kiro", spawnTask), { concurrency: "unbounded" }));
    assert.equal(spawns.length, 4);
    await assert.rejects(
      runTool(runtime, manager.spawn("kiro", { ...task("another side question"), origin: "btw" })),
      /Max 4 subagents/,
    );
  });
});

test("the concurrency cap rejects a fifth running subagent", async () => {
  await withManager(async (manager, runtime) => {
    const spawns = await runTool(runtime, Effect.forEach([1, 2, 3, 4], (n) => manager.spawn("kiro", task(`Task ${n}`)), { concurrency: "unbounded" }));
    assert.equal(spawns.length, 4);
    await assert.rejects(runTool(runtime, manager.spawn("kiro", task("Task 5"))), /Max 4 subagents/);
  });
});

test("send steers an idle subagent into another turn", async () => {
  await withManager(async (manager, runtime) => {
    const snap = await runTool(runtime, manager.spawn("claude", task("First turn")));
    await runTool(runtime, manager.waitFor([snap.id]));
    const afterFirst = manager.view.get(snap.id);
    assert.equal(afterFirst?.status, "done");

    await runTool(runtime, manager.send(snap.id, "Second turn"));
    while (manager.view.get(snap.id)?.status !== "running") {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await runTool(runtime, manager.waitFor([snap.id]));
    const afterSecond = manager.view.get(snap.id);
    assert.equal(afterSecond?.status, "done");
    assert.match(afterSecond?.finalText ?? "", /Second turn/);
  });
});

test("idle restarts respect the concurrency cap", async () => {
  await withManager(async (manager, runtime) => {
    const settled = await runTool(runtime, manager.spawn("claude", task("early finisher")));
    await runTool(runtime, manager.waitFor([settled.id]));
    await runTool(runtime, Effect.forEach([1, 2, 3, 4], (n) => manager.spawn("kiro", task(`Task ${n}`)), { concurrency: "unbounded" }));
    await assert.rejects(runTool(runtime, manager.send(settled.id, "go again")), /Max 4 subagents/);
    assert.equal(manager.view.get(settled.id)?.status, "done");
  });
});
