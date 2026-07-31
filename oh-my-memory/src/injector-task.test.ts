/**
 * 任务上下文注入测试（ticket 03）。
 */

import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCatalog } from "./catalog.ts";
import { getDefaultConfig } from "./config.ts";
import { InjectionState } from "./injection-state.ts";
import { commitInjection, selectContext } from "./injector.ts";
import type { DiscoveryResult, MemoryConfig } from "./types.ts";

function makeTmp(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "omm-inj-task-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function setupTaskFixture(root: string, taskId: string, extras: {
  prd?: { name: string; body: string };
  prdFrontmatter?: { name: string; body: string };
} = {}): void {
  mkdirSync(join(root, "projects"), { recursive: true });
  mkdirSync(join(root, "tasks", taskId), { recursive: true });
  mkdirSync(join(root, "patterns"), { recursive: true });
  mkdirSync(join(root, "decisions"), { recursive: true });
  mkdirSync(join(root, "domain"), { recursive: true });
  mkdirSync(join(root, "sessions"), { recursive: true });
  writeFileSync(join(root, "projects", "alpha.md"), "# Alpha\n");
  writeFileSync(join(root, "tasks", taskId, "context.md"), `# ${taskId} 背景\n\n目标是...\n`);
  if (extras.prd) {
    writeFileSync(join(root, "tasks", taskId, extras.prd.name), extras.prd.body);
  }
  if (extras.prdFrontmatter) {
    writeFileSync(join(root, "tasks", taskId, extras.prdFrontmatter.name), extras.prdFrontmatter.body);
  }
}

function makeDiscovery(root: string, projectName = "alpha"): DiscoveryResult {
  return {
    projectRoot: `/proj/${projectName}`,
    projectName,
    inGitRepo: false,
    knowledgeRoots: [root],
    diagnostics: [],
  };
}

function baseOpts(root: string, prompt: string, state: InjectionState, config?: MemoryConfig) {
  const cfg = config ?? getDefaultConfig();
  return {
    config: cfg,
    discovery: makeDiscovery(root),
    catalog: buildCatalog({ knowledgeRoots: [root], config: cfg }),
    state,
    prompt,
  };
}

test("首次识别到任务编号时注入 context.md", () => {
  const t = makeTmp();
  try {
    setupTaskFixture(t.dir, "SCRM-1234");
    const state = new InjectionState();
    const c = selectContext(baseOpts(t.dir, "看看 SCRM-1234 的问题", state));
    // 期待：task-context + project
    const kinds = c.map(x => x.reason);
    assert.ok(kinds.includes("task-context"));
    assert.ok(kinds.includes("project"));
    // task-context 排在最前（最高优先级）
    assert.equal(c[0]?.reason, "task-context");
  } finally {
    t.cleanup();
  }
});

test("同一任务在后续提示中不重复注入", () => {
  const t = makeTmp();
  try {
    setupTaskFixture(t.dir, "SCRM-1");
    const state = new InjectionState();

    const c1 = selectContext(baseOpts(t.dir, "SCRM-1 说了什么", state));
    commitInjection(c1, state);

    const c2 = selectContext(baseOpts(t.dir, "还是 SCRM-1", state));
    // 项目背景已注入、任务已处理 → 无候选
    assert.deepEqual(c2.map(x => x.reason), []);
  } finally {
    t.cleanup();
  }
});

test("有 PRD 时同时注入 context 与 PRD", () => {
  const t = makeTmp();
  try {
    setupTaskFixture(t.dir, "SCRM-1", {
      prd: { name: "prd.md", body: "# PRD\n\n需求...\n" },
    });
    const state = new InjectionState();
    const c = selectContext(baseOpts(t.dir, "看下 SCRM-1", state));
    const reasons = c.map(x => x.reason);
    assert.ok(reasons.includes("task-context"));
    assert.ok(reasons.includes("task-prd"));
    // 顺序：task-context > project > task-prd
    assert.equal(reasons[0], "task-context");
    assert.equal(reasons[reasons.length - 1], "task-prd");
  } finally {
    t.cleanup();
  }
});

test("frontmatter kind: prd 也算 PRD", () => {
  const t = makeTmp();
  try {
    setupTaskFixture(t.dir, "SCRM-2", {
      prdFrontmatter: {
        name: "spec.md",
        body: "---\nkind: prd\n---\n# Spec\n",
      },
    });
    const state = new InjectionState();
    const c = selectContext(baseOpts(t.dir, "SCRM-2", state));
    assert.ok(c.some(x => x.reason === "task-prd"));
  } finally {
    t.cleanup();
  }
});

test("无 PRD 时静默跳过", () => {
  const t = makeTmp();
  try {
    setupTaskFixture(t.dir, "SCRM-3");
    const state = new InjectionState();
    const c = selectContext(baseOpts(t.dir, "SCRM-3", state));
    assert.ok(!c.some(x => x.reason === "task-prd"));
  } finally {
    t.cleanup();
  }
});

test("多任务按出现顺序依次注入 context", () => {
  const t = makeTmp();
  try {
    setupTaskFixture(t.dir, "SCRM-100");
    // 补第二个任务
    mkdirSync(join(t.dir, "tasks", "SCRM-200"), { recursive: true });
    writeFileSync(join(t.dir, "tasks", "SCRM-200", "context.md"), "# 200\n");
    const state = new InjectionState();
    const c = selectContext(baseOpts(t.dir, "SCRM-100 和 SCRM-200 都要看", state));
    const contexts = c.filter(x => x.reason === "task-context");
    assert.equal(contexts.length, 2);
    assert.ok(contexts[0]?.hint?.includes("SCRM-100"));
    assert.ok(contexts[1]?.hint?.includes("SCRM-200"));
  } finally {
    t.cleanup();
  }
});

test("多个 PRD 候选按文件名字典序取第一个", () => {
  const t = makeTmp();
  try {
    setupTaskFixture(t.dir, "SCRM-4", {
      prd: { name: "prd-a.md", body: "# A\n" },
      prdFrontmatter: { name: "prd-b.md", body: "# B\n" },
    });
    const state = new InjectionState();
    const c = selectContext(baseOpts(t.dir, "SCRM-4", state));
    const prd = c.find(x => x.reason === "task-prd");
    assert.ok(prd?.entry.fileName === "prd-a.md");
  } finally {
    t.cleanup();
  }
});

test("context.md 文件变化后再次注入（更新版本）", () => {
  const t = makeTmp();
  try {
    setupTaskFixture(t.dir, "SCRM-5");
    const state = new InjectionState();

    const c1 = selectContext(baseOpts(t.dir, "SCRM-5", state));
    commitInjection(c1, state);

    // 修改文件
    const p = join(t.dir, "tasks", "SCRM-5", "context.md");
    writeFileSync(p, "# New\n\n改动内容\n");
    const future = new Date(Date.now() + 5_000);
    utimesSync(p, future, future);

    // 任务已 handled，本身不会再触发；但如果 compaction 后清空，会重新识别
    state.resetForCompact();
    const c2 = selectContext(baseOpts(t.dir, "SCRM-5", state));
    const taskCtx = c2.find(x => x.reason === "task-context");
    assert.ok(taskCtx);
    assert.equal(taskCtx!.isUpdate, true);
  } finally {
    t.cleanup();
  }
});

test("context.md 拥有最高优先级，预算不足也保留", () => {
  const t = makeTmp();
  try {
    setupTaskFixture(t.dir, "SCRM-6", {
      prd: { name: "prd.md", body: "# PRD\n" + "x".repeat(5000) },
    });
    const state = new InjectionState();
    // 极小预算：project + PRD 装不下
    const cfg: MemoryConfig = {
      ...getDefaultConfig(),
      limits: { maxInjectedChars: 500, maxFileChars: 10000, maxRelatedFiles: 4 },
    };
    const c = selectContext(baseOpts(t.dir, "SCRM-6", state, cfg));
    const reasons = c.map(x => x.reason);
    // context.md 必须保留
    assert.ok(reasons.includes("task-context"));
  } finally {
    t.cleanup();
  }
});

test("compaction 后任务编号可以再次视为首次识别", () => {
  const t = makeTmp();
  try {
    setupTaskFixture(t.dir, "SCRM-7");
    const state = new InjectionState();
    commitInjection(selectContext(baseOpts(t.dir, "SCRM-7", state)), state);
    // compaction
    state.resetForCompact();
    const c2 = selectContext(baseOpts(t.dir, "SCRM-7 继续", state));
    assert.ok(c2.some(x => x.reason === "task-context"));
  } finally {
    t.cleanup();
  }
});
