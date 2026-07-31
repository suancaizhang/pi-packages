/**
 * 相关知识注入测试（ticket 04）。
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
  const dir = mkdtempSync(join(tmpdir(), "omm-inj-rel-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function setupDirs(root: string): void {
  for (const k of ["projects", "tasks", "patterns", "decisions", "domain", "sessions"]) {
    mkdirSync(join(root, k), { recursive: true });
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

function optsFrom(root: string, prompt: string, state: InjectionState, cfg?: MemoryConfig) {
  const c = cfg ?? getDefaultConfig();
  return {
    config: c,
    discovery: makeDiscovery(root),
    catalog: buildCatalog({ knowledgeRoots: [root], config: c }),
    state,
    prompt,
  };
}

test("相关模式与决策按检索评分注入", () => {
  const t = makeTmp();
  try {
    setupDirs(t.dir);
    writeFileSync(join(t.dir, "projects", "alpha.md"), "# Alpha\n");
    writeFileSync(join(t.dir, "patterns", "react-runtime.md"),
      "# React Runtime\n\nreact runtime\n");
    writeFileSync(join(t.dir, "decisions", "adopt-react.md"),
      "# Adopt React\n\nreact 决策\n");
    writeFileSync(join(t.dir, "domain", "wechat.md"), "# WeChat\n\n无关\n");
    const state = new InjectionState();
    const c = selectContext(optsFrom(t.dir, "react runtime 相关", state));
    const reasons = c.map(x => x.reason);
    assert.ok(reasons.includes("project"));
    // decision 类先于 pattern
    const decIdx = reasons.indexOf("decision");
    const patIdx = reasons.indexOf("pattern");
    assert.ok(decIdx > -1);
    assert.ok(patIdx > -1);
    assert.ok(decIdx < patIdx);
    // domain 完全无关：不应出现
    assert.ok(!reasons.includes("domain"));
  } finally {
    t.cleanup();
  }
});

test("maxRelatedFiles 生效", () => {
  const t = makeTmp();
  try {
    setupDirs(t.dir);
    writeFileSync(join(t.dir, "projects", "alpha.md"), "# Alpha\n");
    for (let i = 0; i < 6; i++) {
      writeFileSync(join(t.dir, "patterns", `p-${i}.md`),
        `# React ${i}\n\nreact react react\n`);
    }
    const state = new InjectionState();
    const cfg: MemoryConfig = {
      ...getDefaultConfig(),
      limits: { maxInjectedChars: 100000, maxFileChars: 10000, maxRelatedFiles: 2 },
    };
    const c = selectContext(optsFrom(t.dir, "react", state, cfg));
    const patterns = c.filter(x => x.reason === "pattern");
    assert.equal(patterns.length, 2);
  } finally {
    t.cleanup();
  }
});

test("预算不足时按优先级丢弃相关知识但保留必选", () => {
  const t = makeTmp();
  try {
    setupDirs(t.dir);
    writeFileSync(join(t.dir, "projects", "alpha.md"), "# Alpha\n" + "x".repeat(200));
    mkdirSync(join(t.dir, "tasks", "SCRM-1"), { recursive: true });
    writeFileSync(join(t.dir, "tasks", "SCRM-1", "context.md"),
      "# Task\n" + "y".repeat(200));
    writeFileSync(join(t.dir, "patterns", "react.md"),
      "# React\n\n" + "r".repeat(500));
    const state = new InjectionState();
    // 预算小：只够 context.md + project；相关模式应被丢弃
    const cfg: MemoryConfig = {
      ...getDefaultConfig(),
      limits: { maxInjectedChars: 900, maxFileChars: 10000, maxRelatedFiles: 4 },
    };
    const c = selectContext(optsFrom(t.dir, "SCRM-1 react", state, cfg));
    const reasons = c.map(x => x.reason);
    assert.ok(reasons.includes("task-context"));
    assert.ok(reasons.includes("project"));
    // pattern 应被丢弃
    assert.ok(!reasons.includes("pattern"));
  } finally {
    t.cleanup();
  }
});

test("已注入且未变化的相关知识不重复", () => {
  const t = makeTmp();
  try {
    setupDirs(t.dir);
    writeFileSync(join(t.dir, "projects", "alpha.md"), "# Alpha\n");
    writeFileSync(join(t.dir, "patterns", "r.md"), "# React\n\nreact runtime\n");
    const state = new InjectionState();
    const c1 = selectContext(optsFrom(t.dir, "react runtime", state));
    commitInjection(c1, state);
    const c2 = selectContext(optsFrom(t.dir, "react runtime 再说说", state));
    // project 已注入、pattern 已注入 → 无候选
    assert.deepEqual(c2.map(x => x.reason), []);
  } finally {
    t.cleanup();
  }
});

test("相关知识文件变化后以更新版本再次注入", () => {
  const t = makeTmp();
  try {
    setupDirs(t.dir);
    writeFileSync(join(t.dir, "projects", "alpha.md"), "# Alpha\n");
    const p = join(t.dir, "patterns", "r.md");
    writeFileSync(p, "# React\n\nreact\n");
    const state = new InjectionState();
    commitInjection(selectContext(optsFrom(t.dir, "react", state)), state);
    // 修改
    writeFileSync(p, "# React V2\n\nreact updated\n");
    const future = new Date(Date.now() + 5_000);
    utimesSync(p, future, future);
    const c2 = selectContext(optsFrom(t.dir, "react", state));
    const pat = c2.find(x => x.reason === "pattern");
    assert.ok(pat);
    assert.equal(pat!.isUpdate, true);
  } finally {
    t.cleanup();
  }
});
