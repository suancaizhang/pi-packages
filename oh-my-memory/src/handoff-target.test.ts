/**
 * handoff 目标路径构造测试。
 */

import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildHandoffPath, formatTimestamp, slugify } from "./handoff-target.ts";

function makeTmp() {
  const dir = mkdtempSync(join(tmpdir(), "omm-ht-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("formatTimestamp 返回 YYYYMMDD_HHmm", () => {
  const d = new Date(2025, 0, 2, 9, 5);
  assert.equal(formatTimestamp(d), "20250102_0905");
});

test("slugify 处理 ASCII 与空格", () => {
  assert.equal(slugify("Fix Login Bug"), "fix-login-bug");
  assert.equal(slugify(""), "session");
  assert.equal(slugify("   "), "session");
  assert.equal(slugify("!!! @@@"), "session");
});

test("slugify 保留中文并折叠连字符", () => {
  assert.equal(slugify("修复 登录 - 问题"), "修复-登录-问题");
});

test("slugify 长度限制", () => {
  const long = "a".repeat(100);
  assert.ok(slugify(long).length <= 40);
});

test("buildHandoffPath 首选路径", () => {
  const t = makeTmp();
  try {
    mkdirSync(join(t.dir, "sessions", "alpha"), { recursive: true });
    const { relPath, absPath } = buildHandoffPath({
      sessionsDir: "sessions",
      projectName: "alpha",
      slug: "fix-login",
      now: new Date(2025, 0, 2, 9, 5),
      root: t.dir,
    });
    assert.equal(relPath, "sessions/alpha/handoff_20250102_0905_fix-login.md");
    assert.ok(absPath.endsWith("sessions/alpha/handoff_20250102_0905_fix-login.md"));
  } finally {
    t.cleanup();
  }
});

test("buildHandoffPath 重名时追加序号", () => {
  const t = makeTmp();
  try {
    mkdirSync(join(t.dir, "sessions", "alpha"), { recursive: true });
    // 首选已存在
    writeFileSync(join(t.dir, "sessions/alpha/handoff_20250102_0905_x.md"), "");
    const { relPath } = buildHandoffPath({
      sessionsDir: "sessions",
      projectName: "alpha",
      slug: "x",
      now: new Date(2025, 0, 2, 9, 5),
      root: t.dir,
    });
    assert.equal(relPath, "sessions/alpha/handoff_20250102_0905_x-2.md");
  } finally {
    t.cleanup();
  }
});

test("buildHandoffPath 越界保护", () => {
  assert.throws(() => buildHandoffPath({
    sessionsDir: "sessions/../../../etc",
    projectName: "alpha",
    slug: "x",
    root: "/tmp/kb",
  }));
});
