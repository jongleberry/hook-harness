import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { wait } from "../commands/wait.ts";
import { ev, lastLine, ownersHarness, page, watchHarness } from "../test-helpers/watch.ts";
import { advance, combine, decodeCursor, encodeCursor, type Cursor } from "./cursor.ts";
import { writeCursor } from "./store.ts";

describe("relay occurrences", () => {
  it("expires individual occurrences even under uninterrupted traffic", () => {
    let cursor: Cursor = { sk: "0", seen: [] };
    for (const t of [0, 30, 60, 90, 120]) {
      const event = ev(String(t), t);
      const next = advance(
        cursor,
        page([event], String(Date.parse(event.receivedAt)) + "#" + event.id),
      ).next;
      cursor = decodeCursor(encodeCursor(next));
    }
    expect(cursor.seen).toEqual(["30", "60", "90", "120"]);
    const again = ev("0", 121);
    const next = advance(cursor, page([ev("120", 120), again]));
    expect(next.fresh).toEqual([again]);
  });

  it("carries legacy ids across strict pages until replay or expiry", () => {
    const original = ev("a", 1);
    const saved = { sk: Date.parse(original.receivedAt) + "#a!", seen: ["a"] };
    const b = ev("b", 2);
    const strict = advance(saved, page([b]));
    const resumed = decodeCursor(encodeCursor(strict.next));
    const again = ev("a", 4);
    expect(advance(resumed, page([original, b, again])).fresh).toEqual([again]);
    expect(advance(saved, page([again])).fresh).toEqual([again]);
    expect(advance(resumed, page([again])).fresh).toEqual([again]);
  });

  it("deduplicates a legacy serve receipt newer than the quiet owner's sort key", () => {
    const saved = { sk: Date.parse(ev("quiet", 0).receivedAt) + "#quiet", seen: ["busy"] };
    const busy = ev("busy", 180);
    const again = ev("busy", 181);
    expect(advance(saved, page([busy, again])).fresh).toEqual([again]);
    const strict = advance(saved, page([ev("other", 179)])).next;
    expect(advance(decodeCursor(encodeCursor(strict)), page([busy, again])).fresh).toEqual([again]);
  });

  it("distinguishes two deliveries with the same id inside the overlap", () => {
    const events = [ev("d", 1), ev("d", 4)];
    const first = advance({ sk: "0", seen: [] }, page(events));
    expect(first.fresh).toEqual(events);
    const resumed = decodeCursor(encodeCursor(first.next));
    expect(resumed.times).toEqual(events.map((event) => Date.parse(event.receivedAt)));
    expect(advance(resumed, page(events)).fresh).toEqual([]);
  });

  it("resumes a large multi-owner state file statelessly", async () => {
    const h = await ownersHarness({ a: [page([])], b: [page([])], c: [page([])] });
    const owners = Object.fromEntries(
      ["a", "b", "c"].map((owner) => [
        owner,
        { sk: owner, seen: Array.from({ length: 1000 }, () => randomUUID()) },
      ]),
    );
    const encoded = encodeCursor(combine(owners));
    expect(encoded.length).toBeGreaterThan(131072);
    await writeCursor(h.ctx.env, "big", encoded);
    const path = join(h.dir, "state", "cursors", "big.json");
    await wait(["--owner", "a,b,c", "--after", "@" + path, "--timeout", "1s"], h.ctx);
    expect(
      h.calls.urls
        .slice(0, 3)
        .map((url) => url.searchParams.get("after"))
        .sort(),
    ).toEqual(["a", "b", "c"]);
  });

  it("rejects files without a cursor string", async () => {
    const h = await watchHarness([]);
    await expect(wait(["--owner", "a", "--after", "@package.json"], h.ctx)).rejects.toThrow(
      "cursor string",
    );
  });

  it("starts a follow-up with room for the response before the hard deadline", async () => {
    const h = await watchHarness([page([ev("first", 1)]), page([ev("second", 2)])]);
    const original = h.ctx.fetch;
    const end = h.clock.ms + 10_000;
    h.ctx.fetch = async (input, init) => {
      if (h.calls.urls.length > 0) h.clock.ms += 100;
      return original(input, init);
    };
    await wait(["--owner", "o"], h.ctx);
    expect(h.calls.times[1]).toBeLessThan(end);
    expect(lastLine(h).events).toHaveLength(2);
  });
});
