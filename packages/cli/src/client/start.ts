import { decodeCursor, forOwners, type Cursor, type Position } from "../watch/cursor.ts";
import { InvalidCursorError } from "./errors.ts";

/**
 * Where a poll starts: the `after` cursor, else `since`, else `now`. A relay cursor holds one
 * position per owner; a `serve` stream has a single position, so a multi-owner cursor cannot
 * resume it.
 */
export function startCursor(
  serve: boolean,
  owners: string[],
  after: string | undefined,
  since: Date | undefined,
  now: Date,
): Cursor {
  const fresh = (): Position => ({ sk: String((since ?? now).getTime()), seen: [] });
  const start: Cursor = after === undefined ? fresh() : decodeCursor(after);
  if (!serve) return forOwners(start, owners, fresh);
  if (start.owners) {
    throw new InvalidCursorError(
      `the cursor covers owners ${Object.keys(start.owners).join(", ")}, but a serve source ` +
        "has one position; resume it with a cursor from the same serve source",
    );
  }
  return start;
}
