const COMMAND = /^\/[a-z0-9][a-z0-9_-]*$/;

/** First whitespace-delimited token of a comment body when it looks like a slash command. */
export function commandOf(body: string | null | undefined): string | null {
  const token = (body ?? "").trimStart().split(/\s/, 1)[0]!.toLowerCase();
  return COMMAND.test(token) ? token : null;
}
