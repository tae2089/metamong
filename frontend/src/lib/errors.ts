import { msg, str } from "@lit/localize";

type Cause = Record<string, unknown>;

function causeOf(err: unknown): Cause | undefined {
  if (!(err instanceof Error)) return undefined;
  const cause: unknown = err.cause;
  return typeof cause === "object" && cause !== null ? (cause as Cause) : undefined;
}

/**
 * Reports whether a rejected binding call failed because the app is closing.
 * Go marks that error with the cause {"code": "closed"} (spec §4.7,
 * docs/errors.md §3); the app closes soon, so callers show no dialog.
 */
export function isAppClosing(err: unknown): boolean {
  return causeOf(err)?.code === "closed";
}

/**
 * Reports whether a rejected binding call failed because Claude Code has no
 * login (spec §4.2.1). Callers show the login card instead of a dialog.
 */
export function isLoginRequired(err: unknown): boolean {
  return causeOf(err)?.code === "login_required";
}

/**
 * Reports whether a rejected binding call failed because a .mcp.json server
 * has no decision yet (spec §4.2.2). Callers show the MCP approval card.
 */
export function isMCPApprovalRequired(err: unknown): boolean {
  return causeOf(err)?.code === "mcp_approval_required";
}

/**
 * Reports whether a rejected binding call failed because Claude Code does not
 * trust the work folder yet (spec §4.2.3). Callers show the folder trust card.
 */
export function isFolderTrustRequired(err: unknown): boolean {
  return causeOf(err)?.code === "folder_trust_required";
}

/** True when the app cannot show desktop notifications (spec §4.7). */
export function isNotificationsUnavailable(err: unknown): boolean {
  return causeOf(err)?.code === "notifications_unavailable";
}

/** The text for a failure the UI cannot explain better. */
export function genericErrorText(): string {
  return msg("Could not complete the action.");
}

// Each function returns the text for one binding error code (spec §4.14).
// Keep the codes in step with the Go side (docs/errors.md §3).
const codeTexts: Record<string, (cause: Cause) => string> = {
  unknown_session: () => msg("The session no longer exists."),
  not_running: () => msg("The session is not running."),
  not_exited: () => msg("The session has not ended yet."),
  too_many_sessions: () => msg("Too many sessions are running. Close one and try again."),
  invalid_size: () => msg("The terminal size is not valid."),
  invalid_text: () => msg("The input text is not valid."),
  invalid_surface: () => msg("The canvas card data is not valid."),
  notifications_unavailable: () => msg("Desktop notifications are off for this app."),
  restore_failed: () => msg("Could not restore the session."),
  agent_not_found: () => msg("Could not find Claude Code. Check that claude is installed."),
  login_required: () => msg("Log in to Claude first."),
  login_not_running: () => msg("The login is not running. Start it again."),
  invalid_login_code: () => msg("The login code is not valid."),
  mcp_approval_required: () => msg("Decide on the work folder's new MCP servers first."),
  unknown_mcp_server: () => msg("The work folder's .mcp.json has no such MCP server."),
  mcp_config_invalid: () => msg("The work folder's .mcp.json is not valid."),
  mcp_approvals_invalid: () => msg("The saved MCP server decisions cannot be read."),
  folder_trust_required: () => msg("Trust the work folder first."),
  folder_trust_unavailable: () => msg("This run does not record folder trust."),
  claude_config_invalid: () => msg("Claude's config file cannot be read."),
  mcp_name_taken: () =>
    msg("Claude already has an MCP server named metamong. Rename or remove it."),
  unsafe_workdir: () => msg("The work folder is not safe to give to the agent."),
  history_unavailable: () => msg("Could not find the session's conversation record."),
  subagents_unavailable: () => msg("Could not read the subagent records."),
  invalid_request: () => msg("The request is not valid."),
  subagent_not_found: () => msg("There is no subagent record."),
  subagent_unavailable: () => msg("Could not read the subagent record."),
  prompt_pending: () => msg("Still checking whether Claude received the previous message."),
  session_files_unavailable: () => msg("Could not read the session's files."),
  commands_unavailable: () => msg("Could not read the command list."),
  attachments_unavailable: () => msg("This run cannot attach files."),
  attachment_too_large: () => msg("Files over 20 MiB cannot be attached."),
  attachment_limit: () =>
    msg(
      "A session keeps at most 100 attached files and 100 MiB. Start a new session to attach more.",
    ),
  rewind_busy: () => msg("Conversation points open after the response ends."),
  fork_unavailable: () =>
    msg("There is no conversation record to fork. Try again after the response ends."),
  unsupported_model: () => msg("This Claude model is not supported."),
  fast_mode_needs_opus: () => msg("Fast mode is available only with Opus."),
  unsupported_effort: () => msg("This Claude effort level is not supported."),
  unsupported_permission_mode: () => msg("This permission mode is not supported."),
  settings_busy: () =>
    msg(
      "Session settings can change after the conversation is recorded and Claude finishes responding.",
    ),
  permission_pending: () => msg("Answer the open permission request first."),
  mcp_list_unavailable: () => msg("Could not list MCP servers in this Claude environment."),
  paste_interrupted: () =>
    msg(
      "A permission request opened during the paste, so sending stopped. Check the terminal input.",
    ),
  terminal_view_required: () => msg("Switch to the terminal view to type."),
  form_waiting: () => msg("Submit or cancel the waiting form first."),
  canvas_changed: () => msg("The canvas changed. Check it again."),
  api_config_save_failed: () => msg("Could not save the API settings."),
  api_schema_invalid: () => msg("The response JSON Schema is not valid."),
  api_name_taken: () => msg("An API operation with this name is already registered."),
  api_name_invalid: () =>
    msg("The API operation name must be 1 to 80 letters, digits, dots, or underscores."),
  api_endpoint_invalid: () =>
    msg(
      "The API address must be https, or http on this computer, without a user name or fragment.",
    ),
  api_query_invalid: () => msg("The query parameter names are not valid or repeat."),
  api_config_invalid: () => msg("The API settings are over the 1 MiB limit or not valid."),
  api_unknown_operation: () => msg("This API operation is not registered."),
  api_not_allowed: () => msg("This card does not allow the API operation."),
  api_busy: () => msg("An API request for this card is already running."),
  api_args_mismatch: () => msg("The API request arguments do not match the operation."),
  api_arg_too_long: (cause) => {
    const field = String(cause.field ?? "");
    const limit = String(cause.limit ?? "");
    return msg(str`API argument ${field} must be a string of at most ${limit} bytes.`);
  },
  card_changed: () => msg("The card or session changed."),
  api_request_failed: () => msg("Could not build the API request."),
  api_unreachable: () => msg("Could not reach the API, or it timed out."),
  api_http_status: (cause) => {
    const status = String(cause.status ?? "");
    return msg(str`The API request failed (HTTP ${status}).`);
  },
  api_response_invalid: () => msg("Could not read the API response, or it is over the size limit."),
  api_response_mismatch: () => msg("The API response does not match the operation's result shape."),
  invalid_permission_mode: () => msg("Permission mode must be auto, manual, or plan."),
  unknown_permission: () => msg("This permission request is no longer pending."),
  mod_invalid_id: () => msg("Mod ID must be 1–64 lowercase letters, digits, '-' or '_'."),
  mod_invalid_kind: () => msg("Mod kind must be a2ui, vega-lite, or custom-mod."),
  mod_invalid_code: () => msg("Custom mod code must be between 1 byte and 256 KiB."),
  mod_invalid_template: () => msg("Mod template is required."),
  mod_invalid_operation: () => msg("Choose a registered Canvas API operation."),
  mod_invalid_interval: () => msg("Refresh interval must be between 1 and 3600 seconds."),
  mod_unavailable: () => msg("Canvas store is unavailable."),
  mod_source_missing: () => msg("The source card is no longer on the canvas."),
  mod_exists: () => msg("A mod with that ID already exists."),
  mod_no_session: () => msg("Open a session before enabling a mod."),
  mod_not_found: () => msg("That mod was not found."),
  mod_not_approved: () => msg("Approve the mod before enabling or refreshing it."),
};

/**
 * Returns the text to show for a failed call. A binding error is shown by the
 * code in its cause; an unknown code or a binding error without a code shows
 * fallback (spec §4.14). An Error the frontend made itself keeps its message,
 * which is already in the UI language.
 */
export function errorText(err: unknown, fallback = genericErrorText()): string {
  if (!(err instanceof Error)) return fallback;
  const cause = causeOf(err);
  const code = cause?.code;
  if (typeof code === "string") {
    const text = Object.hasOwn(codeTexts, code) ? codeTexts[code] : undefined;
    return text && cause ? text(cause) : fallback;
  }
  if (err.name === "RuntimeError") return fallback;
  return err.message || fallback;
}
