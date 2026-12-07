import { describe, expect, it } from "vitest";

import { openStream, startDaemon, until } from "../test-helpers/serve.ts";
import { ev, page } from "../test-helpers/watch.ts";
import { decodeCursor, encodeCursor } from "../watch/cursor.ts";

const many = Array.from({ length: 300 }, (_, n) => ev(`b${n}`, n + 2));
const gapOf = (stream: Awaited<ReturnType<typeof openStream>>) =>
  stream.messages().filter((item) => item.event === "gap");

describe("serve gap frames", () => {
  it("sends the buffer head from before the page, which a reconnect resumes from", async () => {
    const d = await startDaemon([page([ev("a", 1)], "s1"), page(many, "s2", true)]);
    await d.polled(1);
    const live = await openStream(`${d.url}/events`);
    await d.poll(2);
    await until(() => live.ids().length === 300, "the page's events");
    const [gap] = gapOf(live);
    const id = (JSON.parse(gap!.data) as { cursor: string }).cursor;
    // One delivery id (the head before the page), not the page's or the relay's history.
    expect(decodeCursor(id).seen).toEqual(["a"]);
    expect(id.length).toBeLessThan(200);
    // The gap frame comes before the events it does not cover.
    expect(live.items.findIndex((item) => item.type === "message" && item.event === "gap")).toBe(
      live.items.findIndex((item) => item.type === "message" && item.event === "envelope") - 1,
    );
    const again = await openStream(`${d.url}/events`, { headers: { "last-event-id": id } });
    await until(() => again.ids().length === 300, "the replay");
    expect(gapOf(again)).toEqual([]);
    d.h.abort();
    await d.done;
  });

  it("sends no id when the buffer is empty", async () => {
    const d = await startDaemon([page([], "s1", true)]);
    await d.polled(1);
    const stale = await openStream(`${d.url}/events?after=${encodeCursor({ sk: "x", seen: [] })}`);
    await until(() => gapOf(stale).length === 1, "a gap");
    expect(JSON.parse(gapOf(stale)[0]!.data)).toEqual({});
    d.h.abort();
    await d.done;
  });
});
