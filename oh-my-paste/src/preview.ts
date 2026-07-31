/**
 * 图像预览：把提交的图片以自定义消息的形式插入聊天流。
 *
 * 由于走 pi 官方路径（写文件 + read 工具），模型自己会 read 那个路径。
 * 预览只是给用户一个「我发了什么图、写到哪」的可见反馈。
 *
 * customType = "omp:image-preview"
 * display=true, triggerTurn=false —— 只显示，不触发新一轮 LLM 调用。
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Container, Spacer, Text } from "@earendil-works/pi-tui";

import type { PendingImage } from "./types.ts";

const CUSTOM_TYPE = "omp:image-preview";

interface PreviewDetails {
  /** 展示用文本 */
  label: string;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

/** 注册预览渲染器（session 内注册一次即可） */
export function registerImagePreview(pi: ExtensionAPI): void {
  pi.registerMessageRenderer<PreviewDetails>(CUSTOM_TYPE, (message, _options, theme) => {
    try {
      // theme 上的 fg 方法在运行时可用但未在类型上导出；用 call 保留 this 绑定
      const themeAny = theme as unknown as {
        fg?: (color: string, text: string) => string;
      };
      const label = (message.details as PreviewDetails | undefined)?.label ?? "Image attached";

      const container = new Container();
      const styled =
        typeof themeAny.fg === "function"
          ? themeAny.fg.call(theme, "toolOutput", `📎 ${label}`)
          : `📎 ${label}`;

      container.addChild(new Spacer(0));
      container.addChild(new Text(styled));
      return container;
    } catch {
      return undefined;
    }
  });
}

/**
 * 为一组已通过 marker 展开的图像发送预览消息。
 *
 * label 展示：`已附加 1 张图 (2.4MB, image/png) → /tmp/pi-omp-xxx.png`
 * 让用户能一眼看到文件写在哪，便于手动检查或后续手动引用。
 */
export function sendPreviewMessage(pi: ExtensionAPI, images: PendingImage[]): void {
  if (images.length === 0) return;

  const first = images[0]!;
  const totalBytes = images.reduce((sum, img) => sum + img.byteLength, 0);
  const count = images.length;

  const label =
    count === 1
      ? `已附加 1 张图 (${formatSize(totalBytes)}, ${first.mimeType}) → ${first.filePath}`
      : `已附加 ${count} 张图 (${formatSize(totalBytes)} 合计)`;

  pi.sendMessage(
    {
      customType: CUSTOM_TYPE,
      content: [{ type: "text" as const, text: label }],
      details: { label } satisfies PreviewDetails,
      display: true,
    },
    { triggerTurn: false },
  );
}
