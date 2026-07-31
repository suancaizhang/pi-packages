# oh-my-memory

Pi 本地记忆扩展：自动发现祖先目录 `knowledge/`，按项目/任务上下文增量注入到 LLM 上下文，通过命令由当前模型生成候选并经用户确认写回。

## 安装

在 Pi 全局设置 `~/.pi/agent/settings.json` 的 `packages` 中加入本地包路径：

```json
{
  "packages": [
    "/home/rkhd/pi/packages/oh-my-memory"
  ]
}
```

执行 `/reload` 或重启 Pi 生效。

## 命令

- `/memory:status` — 显示配置来源、生效配置、当前项目、发现的知识库根、诊断
- `/memory:reload` — 重建配置和索引
- `/memory:remember [说明]` — 由当前模型生成一个知识候选，diff 预览后写入
- `/memory:handoff [下次重点]` — 生成 handoff 交接文档

## 配置

优先级从低到高：内置默认 → `~/.pi/agent/oh-my-memory.json` → `<项目根>/.pi/oh-my-memory.json`（项目受信任时才加载）。

默认配置见 [`src/config.ts`](src/config.ts)。
