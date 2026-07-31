# WSL 权限确认弹窗交互修复 Implementation Plan

> **For agentic workers:** Execute this plan inline with test-first changes; do not modify permission rules.

**Goal:** 修复 oh-my-permission 权限确认弹窗在 WSL/Windows Terminal 下的键盘导航、窄屏渲染和快捷键提示。

**Architecture:** 保留现有 `PermissionDialog` 自定义组件和权限决策接口，只增强其输入映射与渲染边界。输入层使用 pi-tui 的 `matchesKey`/`decodePrintableKey` 兼容传统终端与 Kitty 协议；渲染层通过 `truncateToWidth` 统一限制可见宽度。

**Tech Stack:** TypeScript、Node test runner、`@earendil-works/pi-tui`、pi-coding-agent `DynamicBorder`。

---

### Task 1: 建立弹窗回归测试

**Files:**
- Create: `oh-my-permission/src/permission-dialog.test.ts`

- [ ] 写测试覆盖 P1 的方向键、`j/k`、Tab/Shift+Tab、Home/End、循环导航和 Enter 结果。
- [ ] 写测试覆盖确认模式的左右键、Tab、`y/n`、Enter 和 Esc。
- [ ] 写测试覆盖 P4 的 Kitty printable 输入、Backspace、Delete、Enter 和 Esc。
- [ ] 写测试断言在 20/32 列窄宽度下所有渲染行的 `visibleWidth` 不超过传入宽度，并包含降级后的快捷键提示。
- [ ] 运行 `npm test -- --test-name-pattern='PermissionDialog'`，确认新增行为在修改实现前失败。

### Task 2: 修复输入处理

**Files:**
- Modify: `oh-my-permission/extensions/oh-my-permission/permission-dialog.ts`

- [ ] 引入 `decodePrintableKey`，抽取选择移动/循环和确认回调的最小辅助逻辑。
- [ ] P1 支持方向键、`j/k`、Tab/Shift+Tab、Home/End，并让上下/Tab循环。
- [ ] P2/P3 支持左右键、Tab/Shift+Tab、`y/n`；保留 Enter/Esc 语义。
- [ ] P4 支持 `decodePrintableKey`、Delete 与 Backspace，并按 grapheme 安全删除末尾字符。

### Task 3: 修复窄屏渲染与提示

**Files:**
- Modify: `oh-my-permission/extensions/oh-my-permission/permission-dialog.ts`

- [ ] 对命令、描述、警告、按钮/选项和帮助提示使用统一可见宽度限制。
- [ ] 保护分隔线、输入框和 padding 的宽度计算，避免负数和超宽输出。
- [ ] 将快捷键提示改为实际支持的按键，并在窄屏下截断而不是溢出。
- [ ] 保留现有风险等级、选项顺序、回调值和边框样式。

### Task 4: 验证

**Files:**
- No additional files.

- [ ] 运行 `npm test`。
- [ ] 运行 `npm run typecheck`。
- [ ] 检查 `git diff --stat` 与 `git diff`，确认没有修改 `src/rules.ts` 或权限等级配置。
