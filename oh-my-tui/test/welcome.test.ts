import { describe, expect, it, vi } from "vitest";

const { hex } = vi.hoisted(() => ({
  hex: (color: string) => (text: string) => `<${color}>${text}</${color}>`,
}));

vi.mock("chalk", () => ({
  default: {
    hex,
    bold: { hex },
  },
}));

import { WelcomeComponent } from "../src/components/chrome/welcome.js";

describe("WelcomeComponent", () => {
  it("使用浅灰色渲染欢迎页信息区", () => {
    const welcome = new WelcomeComponent({
      model: "gpt-5.6-terra",
      cwd: "/mnt/d/workspace/xsy-neo-ui-component",
      skills: ["anysearch", "caveman", "check", "design"],
      extensions: ["oh-my-hashline", "oh-my-lsp", "oh-my-paste", "oh-my-search"],
      contextFiles: [
        "~/.pi/agent/AGENTS.md",
        "/mnt/d/workspace/xsy-neo-ui-component/AGENTS.md",
        "/mnt/d/workspace/AGENTS.md",
        "/mnt/d/AGENTS.md",
      ],
    });

    const output = welcome.render(500).join("\n");

    expect(output).toContain("<#B0B0B0>Directory: </#B0B0B0><#B0B0B0>/mnt/d/workspace/xsy-neo-ui-component</#B0B0B0>");
    expect(output).toContain("<#B0B0B0>Model:     </#B0B0B0><#B0B0B0>gpt-5.6-terra</#B0B0B0>");
    expect(output).toContain("<#B0B0B0>Skills:</#B0B0B0>");
    expect(output).toContain("<#B0B0B0>  • anysearch</#B0B0B0>");
    expect(output).toContain("<#B0B0B0>  … and 1 more · /omt:welcome-expand 展开</#B0B0B0>");
    expect(output).toContain("<#B0B0B0>Extensions:</#B0B0B0>");
    expect(output).toContain("<#B0B0B0>Context:</#B0B0B0>");
    expect(output).toContain("<#4FA8FF>   ◕～◕､  </#4FA8FF>");
    expect(output).toContain("<#4FA8FF>Welcome to oh-my-tui!</#4FA8FF>");
  });
});
