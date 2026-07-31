/**
 * 词元标准化测试。
 */

import { test } from "node:test";
import { strict as assert } from "node:assert";
import { tokenize, uniqTokens, STOPWORDS } from "./tokenize.ts";

test("英文按空白与标点切分且转小写", () => {
  assert.deepEqual(tokenize("Hello, World!  Foo-Bar"), ["hello", "world", "foo", "bar"]);
});

test("camelCase 与 PascalCase 拆分为独立词", () => {
  assert.deepEqual(tokenize("camelCase PascalCase"), ["camel", "case", "pascal", "case"]);
});

test("连续大写与小写混合按 XMLHttp 风格拆分", () => {
  assert.deepEqual(tokenize("XMLHttpRequest"), ["xml", "http", "request"]);
});

test("数字保留", () => {
  assert.deepEqual(tokenize("SCRM-1234 v2 3"), ["scrm", "1234", "v2", "3"]);
});

test("路径符号和 Markdown 标记作为分隔", () => {
  assert.deepEqual(
    tokenize("src/utils/index.ts [link](url) `code`"),
    ["src", "utils", "index", "ts", "link", "url", "code"],
  );
});

test("长度 <=1 的英文 token 被过滤", () => {
  // "a" 被过滤；但数字 "3" 保留
  assert.deepEqual(tokenize("a b 3 xy"), ["3", "xy"]);
});

test("中文按 bigram 切分", () => {
  assert.deepEqual(tokenize("模块联邦"), ["模块", "块联", "联邦"]);
});

test("单个中文字符作为独立 token", () => {
  assert.deepEqual(tokenize("你 hello"), ["你", "hello"]);
});

test("中英文混合切分", () => {
  assert.deepEqual(
    tokenize("使用 React 构建 UI"),
    ["使用", "react", "构建", "ui"],
  );
});

test("空输入返回空数组", () => {
  assert.deepEqual(tokenize(""), []);
});

test("uniqTokens 去重保序", () => {
  assert.deepEqual(uniqTokens(["a", "b", "a", "c", "b"]), ["a", "b", "c"]);
});

test("STOPWORDS 包含常见英文停用词", () => {
  assert.ok(STOPWORDS.has("the"));
  assert.ok(STOPWORDS.has("and"));
  assert.ok(STOPWORDS.has("of"));
});
