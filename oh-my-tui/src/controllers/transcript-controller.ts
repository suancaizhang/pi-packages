/**
 * TranscriptController — manages the ordered list of transcript entries
 * and maps them to Component instances.
 *
 * Pattern from Kimi Code:
 *   - kimi-tui.ts: appendTranscriptEntry / transcriptEntries
 *   - controllers/streaming-ui.ts: streaming state + updateContent
 *
 * Usage:
 *   const tc = new TranscriptController();
 *   const container = tc.container; // add to TUI
 *
 *   tc.addUserMessage("Hello");
 *   const handle = tc.beginAssistantMessage();
 *   handle.append("Hello ");
 *   handle.append("world!");
 *   handle.finish();
 */

import { Container } from "@earendil-works/pi-tui";
import { UserMessageComponent } from "../components/messages/user-message.js";
import { AssistantMessageComponent } from "../components/messages/assistant-message.js";
import {
  ToolCallComponent,
  type ToolCallStatus,
} from "../components/messages/tool-call.js";

export interface ToolCallHandle {
  update(opts: { summary?: string; output?: string; status?: ToolCallStatus }): void;
}

export interface AssistantMessageHandle {
  /** Append a chunk of streaming text */
  append(chunk: string): void;
  /** Mark the message as complete */
  finish(): void;
}

export class TranscriptController {
  readonly container: Container = new Container();
  private onRender: () => void;

  constructor(onRender: () => void) {
    this.onRender = onRender;
  }

  addUserMessage(text: string): void {
    const component = new UserMessageComponent(text);
    this.container.addChild(component);
    this.onRender();
  }

  beginAssistantMessage(): AssistantMessageHandle {
    const component = new AssistantMessageComponent(true);
    this.container.addChild(component);
    let accumulated = "";

    return {
      append: (chunk: string) => {
        accumulated += chunk;
        component.updateContent(accumulated);
        this.onRender();
      },
      finish: () => {
        component.updateContent(accumulated);
        this.onRender();
      },
    };
  }

  addAssistantMessage(text: string): void {
    const handle = this.beginAssistantMessage();
    handle.append(text);
    handle.finish();
  }

  beginToolCall(toolName: string, summary = ""): ToolCallHandle {
    const component = new ToolCallComponent({ toolName, summary, status: "running" });
    this.container.addChild(component);
    this.onRender();

    return {
      update: (opts) => {
        component.update(opts);
        this.onRender();
      },
    };
  }

  clear(): void {
    this.container.clear();
    this.onRender();
  }

  invalidateAll(): void {
    this.container.invalidate();
    this.onRender();
  }
}
