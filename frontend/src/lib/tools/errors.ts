/**
 * Errors a tool can raise. `publicMessage` is safe to show the user: it never contains
 * file contents, file names, URLs or credentials. `code` is safe to log.
 */
export class ToolError extends Error {
  constructor(
    public readonly code: string,
    public readonly publicMessage: string,
    public readonly httpStatus: number,
  ) {
    super(publicMessage);
    this.name = "ToolError";
  }
}

/** The tool can't run at all right now (missing provider, disabled). Raised before charging. */
export class ToolUnavailableError extends ToolError {
  constructor(publicMessage: string) {
    super("tool_unavailable", publicMessage, 503);
    this.name = "ToolUnavailableError";
  }
}
