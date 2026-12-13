import { describe, expect, it } from "vitest";
import { main } from "../main.ts";
import { page, watchHarness } from "../test-helpers/watch.ts";

const args = ["queue", "--owner", "o", "--json"];

describe("queue refresh", () => {
  it("drains strict pages after a scan cap and restores overlap on the next refresh", async () => {
    const h = await watchHarness([
      { ...page([], "1794182400001#a!"), more: true },
      { ...page([], "1794182400002#b"), more: true },
      page([], "1794182400002#b!"),
      page([], "1794182400003#c"),
    ]);
    expect(await main(args, h.ctx)).toBe(0);
    expect(await main(args, h.ctx)).toBe(0);
    expect(h.calls.urls.slice(1).map((url) => url.searchParams.get("after"))).toEqual([
      "1794182400001#a!",
      "1794182400002#b!",
      "1794182400002#b",
    ]);
  });

  it("checkpoints an idle owner at the start of the successful read", async () => {
    const h = await watchHarness([page([], "1794182390000#x")]);
    const before = h.clock.ms;
    const fetch = h.ctx.fetch;
    h.ctx.fetch = async (input, init) => {
      h.clock.ms += 90000;
      return fetch(input, init);
    };
    expect(await main(args, h.ctx)).toBe(0);
    expect(await main(args, h.ctx)).toBe(0);
    expect(h.calls.urls[1]!.searchParams.get("after")).toBe(String(before));
  });

  it("rejects a competing writer during a refresh and releases the lock afterwards", async () => {
    const h = await watchHarness([page([], "first")]);
    const fetch = h.ctx.fetch;
    let code;
    h.ctx.fetch = async (input, init) => {
      h.ctx.fetch = fetch;
      code = await main([...args, "--since", "1h"], h.ctx);
      return fetch(input, init);
    };
    expect(await main(args, h.ctx)).toBe(0);
    expect(code).toBe(1);
    expect(h.err[0]).toContain("lock");
    expect(await main([...args, "--since", "1h"], h.ctx)).toBe(0);
  });
});
