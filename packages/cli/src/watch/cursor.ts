import type { Envelope, EventsPage } from "@hook-harness/protocol";

import { InvalidCursorError } from "../client/errors.ts";
import type { GapInfo } from "./types.ts";

/** One relay stream's resume point: sort key plus delivery IDs inside the relay's overlap. */
export interface Position {
  sk: string;
  seen: string[];
  /** Receipt epoch ms. Negative values date the migration of legacy IDs with unknown receipt times. */
  times?: number[];
}

/**
 * Self-contained resume point. With several owners, `owners` holds one position per lowercased
 * owner, and `sk`/`seen` summarize them (earliest sort key, every seen ID).
 */
export interface Cursor extends Position {
  owners?: Record<string, Position>;
}

// Covers a page of replayed overlap plus a full page (relay MAX_LIMIT is 500).
const MAX_SEEN = 1000;
/** The relay re-returns 60s before `after`; keep a margin. */
const WINDOW_MS = 90_000;

const INVALID = "invalid cursor: pass the `cursor` value printed by a previous wait/tail";

/** Sort keys are epoch ms, optionally zero-padded and followed by `#<id>`. */
const skMs = (sk: string): number => Number.parseInt(sk, 10);

/** A cursor over several owners; its summary `sk` is the earliest owner's. */
export function combine(owners: Record<string, Position>): Cursor {
  const positions = Object.values(owners);
  const earliest = positions.reduce((a, b) => (skMs(b.sk) < skMs(a.sk) ? b : a));
  return { sk: earliest.sk, seen: positions.flatMap((p) => p.seen), owners };
}

/**
 * The cursor for exactly these owners. A single-owner cursor applies to every owner; an owner a
 * multi-owner cursor lacks starts at `fallback()`; owners not asked for are dropped.
 */
export function forOwners(cursor: Cursor, owners: string[], fallback: () => Position): Cursor {
  const pick = (owner: string): Position => {
    if (!cursor.owners) return cursor;
    return Object.hasOwn(cursor.owners, owner) ? cursor.owners[owner]! : fallback();
  };
  if (owners.length === 1) return pick(owners[0]!);
  return combine(Object.fromEntries(owners.map((owner) => [owner, pick(owner)])));
}

export function encodeCursor(cursor: Cursor): string {
  const data = cursor.owners
    ? { v: 2, owners: cursor.owners }
    : { v: 1, sk: cursor.sk, seen: cursor.seen, times: cursor.times };
  return Buffer.from(JSON.stringify(data)).toString("base64url");
}

function isPosition(value: unknown): value is Position {
  const p = value as Partial<Position> | null;
  return (
    typeof p === "object" &&
    p !== null &&
    typeof p.sk === "string" &&
    Array.isArray(p.seen) &&
    p.seen.every((id) => typeof id === "string") &&
    (p.times === undefined ||
      (Array.isArray(p.times) &&
        p.times.length === p.seen.length &&
        p.times.every(Number.isFinite)))
  );
}

export function decodeCursor(text: string): Cursor {
  let data: { v?: unknown; sk?: unknown; seen?: unknown; owners?: unknown } | null | undefined;
  try {
    data = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
  } catch {
    data = undefined;
  }
  if (data?.v === 1 && isPosition(data))
    return { sk: data.sk, seen: data.seen, ...(data.times ? { times: data.times } : {}) };
  const owners = data?.v === 2 ? data.owners : undefined;
  if (
    typeof owners === "object" &&
    owners !== null &&
    Object.keys(owners).length > 1 &&
    Object.values(owners).every(isPosition)
  ) {
    return combine(owners as Record<string, Position>);
  }
  throw new InvalidCursorError(INVALID);
}

/**
 * The position a `serve` gap frame's id names. Only the bounded form `serve` sends counts: one
 * position with at most one delivery id. A multi-owner relay cursor or an unreadable id is
 * refused, so it can never grow the cursor a client resumes from.
 */
export function gapPosition(id: string): Position | undefined {
  try {
    const position = decodeCursor(id);
    return position.owners || position.seen.length > 1 ? undefined : position;
  } catch {
    return undefined;
  }
}

/**
 * The cursor a `serve` gap's `checkpoint` names, or `cursor` when there is none or it is not
 * the bounded form. Apply it before `advance` so events after the gap still move it on.
 */
export function resume(cursor: Cursor, checkpoint?: string): Cursor {
  return (checkpoint && gapPosition(checkpoint)) || cursor;
}

function step(position: Position, page: EventsPage): { fresh: Envelope[]; next: Position } {
  if (!page.events.length) return { fresh: [], next: { ...position, sk: page.cursor } };
  // A legacy serve key may be from a quieter owner. Only a key naming this
  // delivery supplies its receipt time. Age unmatched IDs from migration.
  const newest = Math.max(...page.events.map((event) => Date.parse(event.receivedAt)));
  const legacy = new Map<string, number>();
  const prior = new Map<string, { id: string; time: number }>();
  position.seen.forEach((id, index) => {
    const named =
      Number.isFinite(skMs(position.sk)) &&
      (position.sk.endsWith("#" + id) || position.sk.endsWith("#" + id + "!"));
    const time = position.times?.[index] ?? (named ? skMs(position.sk) : undefined);
    if (time === undefined || time < 0) {
      legacy.set(id, time === undefined ? newest : -time);
      return;
    }
    prior.set(time + "#" + id, { id, time });
  });
  const history = new Map(page.gap ? [] : prior);
  const fresh: Envelope[] = [];

  for (const event of page.events) {
    const time = Date.parse(event.receivedAt);

    const id = event.id;
    const key = time + "#" + id;
    if (!legacy.delete(id) && !prior.has(key) && !history.has(key)) fresh.push(event);
    // Keep the latest replay last for SSE resumption.
    history.delete(key);
    history.set(key, { id, time });
  }
  const pending = page.gap ? [] : [...legacy].map(([id, bound]) => ({ id, time: -bound }));
  const kept = [...pending, ...history.values()]
    .filter((item) => Math.abs(item.time) >= newest - WINDOW_MS)
    .slice(-MAX_SEEN);
  return {
    fresh,
    next: {
      sk: page.cursor,
      seen: kept.map((item) => item.id),
      times: kept.map((item) => item.time),
    },
  };
}

/**
 * Drops already-delivered events and computes the cursor to resume from. `owner` names the
 * owner whose stream the page came from when the cursor covers several.
 */
export function advance(
  cursor: Cursor,
  page: EventsPage,
  owner?: string,
): { fresh: Envelope[]; next: Cursor } {
  const position =
    owner && cursor.owners && Object.hasOwn(cursor.owners, owner)
      ? cursor.owners[owner]
      : undefined;
  if (!position) return step(cursor.owners ? { sk: cursor.sk, seen: [] } : cursor, page);
  const { fresh, next } = step(position, page);
  return { fresh, next: combine({ ...cursor.owners, [owner!]: next }) };
}

/**
 * `advance` for a poll result: applies a `serve` gap's checkpoint first, so the cursor a caller
 * saves or returns never re-reports the gap. Every caller that advances on a source's result
 * that can come from a `serve` uses this.
 */
export function follow(
  cursor: Cursor,
  result: { page: EventsPage; owner?: string } & GapInfo,
): { fresh: Envelope[]; next: Cursor } {
  const { before, checkpoint, page, owner } = result;
  // Events that came before the gap frame are advanced against the cursor as it was.
  const early = before
    ? advance(cursor, { events: before.events, cursor: before.cursor, gap: false }, owner)
    : undefined;
  const step = advance(resume(early?.next ?? cursor, checkpoint), page, owner);
  return { fresh: [...(early?.fresh ?? []), ...step.fresh], next: step.next };
}
