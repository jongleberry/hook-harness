import { describe, expect, it } from "vitest";

import { wait } from "../commands/wait.ts";
import { waitForEvents } from "../client/wait.ts";
import { frame, scripted, sse } from "../test-helpers/client.ts";
import { ev, lastLine, page, watchHarness } from "../test-helpers/watch.ts";
import { decodeCursor, encodeCursor } from "./cursor.ts";

describe("overlap replay", () => {
  it("keeps deliveries across a strict page and a restart, even within a single batch", async () => {
    const a = ev("a", 1);
    const b = ev("b", 2);
    const c = ev("c", 3);
    const h = await watchHarness([
      { ...page([a], `${Date.parse(a.receivedAt)}#a!`), more: true },
      { ...page([b], `${Date.parse(b.receivedAt)}#b`), more: true },
      page([a, b, c, c], `${Date.parse(c.receivedAt)}#c`),
      page([a, b, c], "4"),
    ]);
    const args = ["--owner", "o"];
    await wait(args, h.ctx);
    expect(lastLine(h).events).toEqual([a, b, c]);
    await wait([...args, "--timeout", "1s"], h.ctx);
    expect(lastLine(h)).toMatchObject({ events: [], timedOut: true });
  });

  it("stops a CLI wait at its deadline and cancels the stalled request", async () => {
    const h = await watchHarness([]);
    let signal: AbortSignal | null | undefined;
    h.ctx.fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        signal = init?.signal;
        signal?.addEventListener("abort", () => reject(new Error("cancelled")));
      });
    const waiting = wait(["--owner", "o", "--timeout", "30ms"], h.ctx);
    expect(await waiting).toBe(0);
    expect(lastLine(h).timedOut).toBe(true);
    expect(signal?.aborted).toBe(true);
  });
});

const source = { kind: "serve" as const, url: "http://localhost:7391", token: "" };
describe("large serve subscriptions", () => {
  it("bounds the wire request and still enforces every filter locally", async () => {
    const ids = Array.from({ length: 600 }, (_, i) => String(i).padStart(36, "0"));
    const after = encodeCursor({ sk: "1", seen: ids, times: ids.map((_, i) => i) });
    const repos = Array.from({ length: 20 }, (_, i) => "o/" + "x".repeat(70) + i);
    const filters = Array.from({ length: 25 }, (_, i) => ({ pr: i + 1 }));
    const relay = scripted(() =>
      sse(
        frame("wrong-repo", "2", { prs: [1] }) +
          frame("wrong-pr", "3", { repo: repos[0]!, prs: [26] }) +
          frame("wanted", "4", { repo: repos[0]!, prs: [25] }),
      ),
    );
    const result = await waitForEvents({
      source,
      after,
      repos,
      filters,
      fetch: relay.fetch,
      settleMs: 0,
    });
    const { url, headers } = relay.calls[0]!;
    expect(url.href.length + headers["last-event-id"]!.length).toBeLessThan(15000);
    expect(decodeCursor(headers["last-event-id"]!)).toEqual({
      sk: "1",
      seen: ids.slice(-1),
      times: [599],
    });
    expect(result.events.map((e) => e.id)).toEqual(["wanted"]);
  });

  it("does not retry an HTTP 431 indefinitely", async () => {
    const relay = scripted(() => new Response("", { status: 431 }));
    await expect(
      waitForEvents({ source, fetch: relay.fetch, timeoutMs: 50 }),
    ).rejects.toMatchObject({ status: 431 });
    expect(relay.calls).toHaveLength(1);
  });
});
