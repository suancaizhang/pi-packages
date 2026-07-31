/**
 * 配置加载与合并测试。
 */

import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getDefaultConfig, loadConfig } from "./config.ts";

/** 创建临时目录并返回清理函数 */
function makeTmp(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "omm-cfg-"));
  return {
    dir,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test("默认配置字段完整", () => {
  const cfg = getDefaultConfig();
  assert.equal(cfg.enabled, true);
  assert.deepEqual(cfg.knowledgeRoots, []);
  assert.equal(cfg.directories.projects, "projects");
  assert.equal(cfg.directories.sessions, "sessions");
  assert.ok(cfg.taskIdPatterns.length > 0);
  assert.equal(cfg.limits.maxInjectedChars, 24000);
});

test("默认配置深拷贝，外部修改不影响后续调用", () => {
  const a = getDefaultConfig();
  a.enabled = false;
  a.knowledgeRoots.push("/tmp/x");
  a.directories.projects = "hacked";
  a.taskIdPatterns.push("XX");
  a.limits.maxInjectedChars = 1;

  const b = getDefaultConfig();
  assert.equal(b.enabled, true);
  assert.deepEqual(b.knowledgeRoots, []);
  assert.equal(b.directories.projects, "projects");
  assert.equal(b.taskIdPatterns.length, 1);
  assert.equal(b.limits.maxInjectedChars, 24000);
});

test("无配置文件时回退默认", () => {
  const t = makeTmp();
  try {
    const result = loadConfig({
      projectRoot: t.dir,
      isProjectTrusted: true,
      disableGlobal: true,
    });
    assert.equal(result.config.enabled, true);
    assert.equal(result.sources[0]?.kind, "default");
  } finally {
    t.cleanup();
  }
});

test("全局配置覆盖默认", () => {
  const t = makeTmp();
  try {
    const globalPath = join(t.dir, "global.json");
    writeFileSync(globalPath, JSON.stringify({
      limits: { maxRelatedFiles: 7 },
      taskIdPatterns: ["FOO-\\d+"],
    }));
    const result = loadConfig({
      projectRoot: t.dir,
      isProjectTrusted: true,
      globalConfigOverride: globalPath,
    });
    assert.equal(result.config.limits.maxRelatedFiles, 7);
    assert.deepEqual(result.config.taskIdPatterns, ["FOO-\\d+"]);
    // 未覆盖的字段保持默认
    assert.equal(result.config.limits.maxInjectedChars, 24000);
    const gs = result.sources.find(s => s.kind === "global");
    assert.equal(gs?.loaded, true);
  } finally {
    t.cleanup();
  }
});

test("受信任项目配置覆盖全局", () => {
  const t = makeTmp();
  try {
    // 全局
    const globalPath = join(t.dir, "global.json");
    writeFileSync(globalPath, JSON.stringify({
      limits: { maxRelatedFiles: 7 },
    }));
    // 项目
    mkdirSync(join(t.dir, ".pi"), { recursive: true });
    writeFileSync(join(t.dir, ".pi", "oh-my-memory.json"), JSON.stringify({
      limits: { maxRelatedFiles: 2, maxFileChars: 500 },
    }));

    const result = loadConfig({
      projectRoot: t.dir,
      isProjectTrusted: true,
      globalConfigOverride: globalPath,
    });
    assert.equal(result.config.limits.maxRelatedFiles, 2);
    assert.equal(result.config.limits.maxFileChars, 500);
  } finally {
    t.cleanup();
  }
});

test("未受信任项目配置被忽略", () => {
  const t = makeTmp();
  try {
    mkdirSync(join(t.dir, ".pi"), { recursive: true });
    writeFileSync(join(t.dir, ".pi", "oh-my-memory.json"), JSON.stringify({
      enabled: false,
    }));
    const result = loadConfig({
      projectRoot: t.dir,
      isProjectTrusted: false,
      disableGlobal: true,
    });
    assert.equal(result.config.enabled, true);
    const ps = result.sources.find(s => s.kind === "project");
    assert.equal(ps?.loaded, false);
    assert.match(ps?.reason ?? "", /未受信/);
  } finally {
    t.cleanup();
  }
});

test("无效 JSON 回退且记录诊断", () => {
  const t = makeTmp();
  try {
    const globalPath = join(t.dir, "global.json");
    writeFileSync(globalPath, "{not json");
    const result = loadConfig({
      projectRoot: t.dir,
      isProjectTrusted: true,
      globalConfigOverride: globalPath,
    });
    assert.equal(result.config.enabled, true);
    assert.ok(result.diagnostics.some(d => /读取配置失败/.test(d.message)));
  } finally {
    t.cleanup();
  }
});

test("directories 中绝对路径被拒绝", () => {
  const t = makeTmp();
  try {
    const globalPath = join(t.dir, "global.json");
    writeFileSync(globalPath, JSON.stringify({
      directories: { projects: "/etc/projects" },
    }));
    const result = loadConfig({
      projectRoot: t.dir,
      isProjectTrusted: true,
      globalConfigOverride: globalPath,
    });
    assert.equal(result.config.directories.projects, "projects");
    assert.ok(result.diagnostics.some(d => /绝对路径/.test(d.message) || /必须是相对路径/.test(d.message)));
  } finally {
    t.cleanup();
  }
});

test("directories 中 .. 路径被拒绝", () => {
  const t = makeTmp();
  try {
    const globalPath = join(t.dir, "global.json");
    writeFileSync(globalPath, JSON.stringify({
      directories: { patterns: "../evil" },
    }));
    const result = loadConfig({
      projectRoot: t.dir,
      isProjectTrusted: true,
      globalConfigOverride: globalPath,
    });
    assert.equal(result.config.directories.patterns, "patterns");
    assert.ok(result.diagnostics.some(d => /相对路径/.test(d.message)));
  } finally {
    t.cleanup();
  }
});

test("knowledgeRoots 非绝对路径被拒绝", () => {
  const t = makeTmp();
  try {
    const globalPath = join(t.dir, "global.json");
    writeFileSync(globalPath, JSON.stringify({
      knowledgeRoots: ["./relative", "/abs/ok"],
    }));
    const result = loadConfig({
      projectRoot: t.dir,
      isProjectTrusted: true,
      globalConfigOverride: globalPath,
    });
    assert.deepEqual(result.config.knowledgeRoots, ["/abs/ok"]);
    assert.ok(result.diagnostics.some(d => /绝对路径/.test(d.message)));
  } finally {
    t.cleanup();
  }
});

test("非法字段类型被忽略并记录诊断", () => {
  const t = makeTmp();
  try {
    const globalPath = join(t.dir, "global.json");
    writeFileSync(globalPath, JSON.stringify({
      enabled: "yes",
      limits: { maxRelatedFiles: -1, maxFileChars: 0 },
      taskIdPatterns: [123, "["],
    }));
    const result = loadConfig({
      projectRoot: t.dir,
      isProjectTrusted: true,
      globalConfigOverride: globalPath,
    });
    assert.equal(result.config.enabled, true);
    assert.equal(result.config.limits.maxRelatedFiles, 4);
    assert.equal(result.config.limits.maxFileChars, 12000);
    // 一个非字符串，一个非法正则
    assert.ok(result.diagnostics.length >= 3);
    assert.deepEqual(result.config.taskIdPatterns, []);
  } finally {
    t.cleanup();
  }
});
