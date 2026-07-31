/**
 * injector 测试：项目背景注入、版本感知、compaction 后重注。
 */

import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCatalog } from "./catalog.ts";
import { getDefaultConfig } from "./config.ts";
import { InjectionState } from "./injection-state.ts";
import { commitInjection, formatMemoryMessage, selectContext } from "./injector.ts";
import type { DiscoveryResult } from "./types.ts";

function makeTmp(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "omm-inj-"));
  return {
    dir,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function setupKnowledge(root: string, projectName: string): void {
  mkdirSync(join(root, "projects"), { recursive: true });
  mkdirSync(join(root, "tasks"), { recursive: true });
  mkdirSync(join(root, "patterns"), { recursive: true });
  mkdirSync(join(root, "decisions"), { recursive: true });
  mkdirSync(join(root, "domain"), { recursive: true });
  mkdirSync(join(root, "sessions", projectName), { recursive: true });
}

function makeDiscovery(projectRoot: string, projectName: string, root: string): DiscoveryResult {
  return {
    projectRoot,
    projectName,
    inGitRepo: false,
    knowledgeRoots: [root],
    diagnostics: [],
  };
}

test("首次调用注入项目背景", () => {
  const t = makeTmp();
  try {
    setupKnowledge(t.dir, "alpha");
    writeFileSync(join(t.dir, "projects", "alpha.md"), "# Alpha\n\n项目说明\n");

    const config = getDefaultConfig();
    const catalog = buildCatalog({ knowledgeRoots: [t.dir], config });
    const discovery = makeDiscovery("/proj/alpha", "alpha", t.dir);
    const state = new InjectionState();

    const candidates = selectContext({ config, discovery, catalog, state, prompt: "" });
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0]?.reason, "project");
    assert.equal(candidates[0]?.isUpdate, false);

    const msg = commitInjection(candidates, state);
    assert.ok(msg?.includes("<oh-my-memory>"));
    assert.ok(msg?.includes("项目说明"));
    assert.equal(state.hasProjectInjected(), true);
  } finally {
    t.cleanup();
  }
});

test("同版本不重复注入", () => {
  const t = makeTmp();
  try {
    setupKnowledge(t.dir, "alpha");
    writeFileSync(join(t.dir, "projects", "alpha.md"), "# Alpha\n");

    const config = getDefaultConfig();
    const catalog = buildCatalog({ knowledgeRoots: [t.dir], config });
    const discovery = makeDiscovery("/proj/alpha", "alpha", t.dir);
    const state = new InjectionState();

    const first = selectContext({ config, discovery, catalog, state, prompt: "" });
    commitInjection(first, state);

    const second = selectContext({ config, discovery, catalog, state, prompt: "" });
    assert.equal(second.length, 0);
    assert.equal(formatMemoryMessage(second), undefined);
  } finally {
    t.cleanup();
  }
});

test("文件变化后以更新版本再次注入", () => {
  const t = makeTmp();
  try {
    setupKnowledge(t.dir, "alpha");
    const p = join(t.dir, "projects", "alpha.md");
    writeFileSync(p, "# Alpha old\n");

    const config = getDefaultConfig();
    const catalog1 = buildCatalog({ knowledgeRoots: [t.dir], config });
    const discovery = makeDiscovery("/proj/alpha", "alpha", t.dir);
    const state = new InjectionState();

    commitInjection(selectContext({ config, discovery, catalog: catalog1, state, prompt: "" }), state);

    // 修改
    writeFileSync(p, "# Alpha new\n");
    const future = new Date(Date.now() + 5_000);
    utimesSync(p, future, future);

    const catalog2 = buildCatalog({ knowledgeRoots: [t.dir], config, previous: catalog1 });
    const c2 = selectContext({ config, discovery, catalog: catalog2, state, prompt: "" });
    assert.equal(c2.length, 1);
    assert.equal(c2[0]?.isUpdate, true);
    const msg = commitInjection(c2, state);
    assert.ok(msg?.includes("更新版本"));
  } finally {
    t.cleanup();
  }
});

test("compaction 后重新注入项目背景", () => {
  const t = makeTmp();
  try {
    setupKnowledge(t.dir, "alpha");
    writeFileSync(join(t.dir, "projects", "alpha.md"), "# Alpha\n");

    const config = getDefaultConfig();
    const catalog = buildCatalog({ knowledgeRoots: [t.dir], config });
    const discovery = makeDiscovery("/proj/alpha", "alpha", t.dir);
    const state = new InjectionState();

    commitInjection(selectContext({ config, discovery, catalog, state, prompt: "" }), state);
    assert.equal(state.hasProjectInjected(), true);

    // compaction
    state.resetForCompact();
    assert.equal(state.hasProjectInjected(), false);

    // 项目背景应视为半新会话重新注入（同版本仍然算已注入过？
    // 规格说 compaction 后等同于半新会话，下一轮 before_agent_start 自然重新注入必选上下文）
    const again = selectContext({ config, discovery, catalog, state, prompt: "" });
    // 因为文件版本已经在 injected map 里 → isFresh 返回 true → 不重复
    // 这个测试通过 resetForCompact 也清空 injected map 来重新注入
    // 但规格描述是"重置'项目背景已注入'标记"…存在张力。
    //
    // 决策：resetForCompact 保留 injected map（避免同一文件在 compact 前后翻倍占位），
    // 通过让 injector 特殊对待"必选类型"实现"半新会话"语义。
    //
    // 这里期望：如果 project 尚未 markProjectInjected，即使 map 中已存在也重新注入。
    assert.equal(again.length, 1);
    assert.equal(again[0]?.reason, "project");
  } finally {
    t.cleanup();
  }
});

test("enabled=false 时不注入", () => {
  const t = makeTmp();
  try {
    setupKnowledge(t.dir, "alpha");
    writeFileSync(join(t.dir, "projects", "alpha.md"), "# Alpha\n");
    const config = { ...getDefaultConfig(), enabled: false };
    const catalog = buildCatalog({ knowledgeRoots: [t.dir], config });
    const discovery = makeDiscovery("/proj/alpha", "alpha", t.dir);
    const state = new InjectionState();
    const c = selectContext({ config, discovery, catalog, state, prompt: "" });
    assert.equal(c.length, 0);
  } finally {
    t.cleanup();
  }
});

test("无候选时消息为 undefined", () => {
  assert.equal(formatMemoryMessage([]), undefined);
});

test("超过 maxFileChars 时截断并标记", () => {
  const t = makeTmp();
  try {
    setupKnowledge(t.dir, "alpha");
    const long = "# Alpha\n\n" + "line line line line line line\n".repeat(500);
    writeFileSync(join(t.dir, "projects", "alpha.md"), long);
    const config = { ...getDefaultConfig(), limits: { maxInjectedChars: 100000, maxFileChars: 300, maxRelatedFiles: 4 } };
    const catalog = buildCatalog({ knowledgeRoots: [t.dir], config });
    const discovery = makeDiscovery("/proj/alpha", "alpha", t.dir);
    const state = new InjectionState();
    const c = selectContext({ config, discovery, catalog, state, prompt: "" });
    assert.equal(c[0]?.truncated, true);
    assert.ok(c[0]!.body.length <= 300);
    const msg = commitInjection(c, state);
    assert.ok(msg?.includes("已截断"));
  } finally {
    t.cleanup();
  }
});
