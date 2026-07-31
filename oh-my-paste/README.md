# oh-my-paste

Pi 剪贴板图像粘贴扩展 —— 按快捷键把 Windows 截图**写入临时文件**并在编辑框插入路径占位符。模型通过 `read` 工具查看图像。

## 快捷键

| 平台 | 快捷键 |
|---|---|
| WSL2 / Linux / macOS | `Ctrl+V`、`Alt+V`、`Ctrl+Alt+V` |
| Windows Terminal | `Alt+V`、`Ctrl+Alt+V`（Windows Terminal 拦截 Ctrl+V，无法覆盖） |

## 前置配置

Pi 0.82+ 内建了 `app.clipboard.pasteImage`（默认绑 Ctrl+V）。要让本扩展的 Ctrl+V 生效，需要清空 pi 内建绑定：

```json
// ~/.pi/agent/keybindings.json
{
  "app.clipboard.pasteImage": []
}
```

如果不清空，扩展会退化为只用 `Alt+V` / `Ctrl+Alt+V`。

## 工作流程

1. Windows 里 `Win+Shift+S` 截图
2. 编辑框按 `Ctrl+V` → 出现 `[Image #1] ` 占位符，同时图像已写到 `/tmp/pi-omp-<ts>-<uuid>.png`
3. 输入描述：`分析这个界面 [Image #1] 里的按钮布局`
4. Enter → 提交时 `[Image #1]` 展开为 `the image at /tmp/pi-omp-...png`
5. 模型自动 `read` 该路径查看图像

## 为什么走临时文件而不是内嵌 ImageContent

早期版本尝试用 `pi.on("input", { action: "transform", images })` 直接把 base64 塞进 UserMessage 的 ImageContent，但**在 kiro-gateway + Claude Opus 组合下**，图像 payload 会在 provider 层被丢弃（模型收不到图）。

改走 pi 官方路径（写文件 + read 工具）解决了这个问题：
- 兼容所有 provider（图像通过标准 read 工具流转）
- 保留占位符 UX、多图管理、20MB 检查等原有优点
- Ctrl+V 与 pi 内建行为语义一致

## 边界

- 单张图 20MB 上限
- 临时文件写到 `os.tmpdir()`（Linux/WSL2 通常是 `/tmp/`）
- 支持 MIME：`image/png` `image/jpeg` `image/webp` `image/gif` `image/bmp`

## 临时文件生命周期

| 时机 | 动作 |
|---|---|
| `session_start` | 清理 `os.tmpdir()` 里 > 24h 的 `pi-omp-*` 旧文件（自愈崩溃残留） |
| `Ctrl+V` 触发 | 写入新文件到 `/tmp/pi-omp-<timestamp>-<uuid>.<ext>` |
| Enter 提交 | 文件保留 —— 模型后续可能会重新引用 |
| `session_shutdown` | 删除本 session 生成的所有临时文件 |

## 剪贴板通道

| 环境 | 通道 |
|---|---|
| WSL2 | 绝对路径 spawn `/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe` |
| Windows | `powershell.exe` |
| Linux Wayland | `wl-paste` |
| Linux X11 | `xclip` |
| Termux / 无图形会话 | 抛错 |

WSL2 里不需要装 wl-clipboard 或 xclip，直接跨界读 Windows 剪贴板即可。

## 安装

在 `~/.pi/agent/settings.json` 的 `packages` 数组里加：

```json
"/home/rkhd/pi/packages/oh-my-paste"
```

`/reload` 后生效。

## 开发

```bash
cd /home/rkhd/pi/packages/oh-my-paste
npm install
npx tsc --noEmit
```
