/**
 * Public API — re-export everything needed by extension consumers.
 */

// Theme
export {
  Theme,
  currentTheme,
  darkPalette,
  lightPalette,
  createMarkdownTheme,
  createEditorTheme,
  type ColorPalette,
  type ColorToken,
} from "./theme/index.js";

// Utils
export {
  USER_MESSAGE_BULLET,
  STATUS_BULLET,
  SYSTEM_MESSAGE_BULLET,
  ERROR_MESSAGE_BULLET,
  MESSAGE_INDENT,
  CHROME_GUTTER,
} from "./utils/constants.js";

// Message components
export { UserMessageComponent } from "./components/messages/user-message.js";
export { AssistantMessageComponent } from "./components/messages/assistant-message.js";
export { SystemMessageComponent } from "./components/messages/system-message.js";
export { ErrorMessageComponent } from "./components/messages/error-message.js";
export {
  ToolCallComponent,
  type ToolCallStatus,
  type ToolCallOptions,
} from "./components/messages/tool-call.js";

// Chrome components
export { WorkingIndicatorComponent } from "./components/chrome/working-indicator.js";
export { FooterComponent, type FooterSegment } from "./components/chrome/footer.js";
export { KimiFooterComponent } from "./components/chrome/kimi-footer.js";

// Dialog components
export { HelpPanelComponent, type HelpEntry } from "./components/dialogs/help-panel.js";

// Pane components
export { ActivityPaneComponent, type ActivityMode } from "./components/panes/activity-pane.js";

// Summary — model (pure logic)
export {
  summarizeArgs,
  extractDiffStat,
  extractFilePath,
  groupRecords,
  type ToolCallRecord,
  type DiffStat,
  type SummaryPanelState,
  type AgentPhase,
  type GroupedLine,
} from "./components/panes/summary-model.js";

// Summary — components
export { SummaryPanelComponent } from "./components/panes/summary-panel.js";
export { SummaryOverlayComponent } from "./components/panes/summary-overlay.js";

// Controllers
export {
  TranscriptController,
  type AssistantMessageHandle,
  type ToolCallHandle,
  type BeginToolCallOptions,
} from "./controllers/transcript-controller.js";

// Event types (dashboard integration)
export {
  MODEL_INFO_CHANNEL,
  GIT_INFO_CHANNEL,
  REFRESH_CHANNEL,
  emptyModelInfoState,
  emptyGitInfoState,
  isModelInfoState,
  isGitInfoState,
  type ModelInfoState,
  type GitInfoState,
  type PullRequestInfo,
} from "./events/dashboard-state.js";

// Tool rendering
export {
  registerToolRendering,
  registerThinkingLabeling,
  parseDiff,
  computeInlineDiffSpans,
  renderUnifiedDiff,
  DEFAULT_TOOL_RENDER_CONFIG,
  type ToolRenderConfig,
} from "./tool-rendering/index.js";

// Custom tool output truncation helper (V3 · ADR-0022)
export {
  truncateToolOutput,
  type TruncateToolOutputOptions,
  type TruncateToolOutputResult,
} from "./tool-rendering/truncate-helper.js";
