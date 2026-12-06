import { describe, expect, it } from "vitest";

import { json, scripted } from "../test-helpers/client.ts";
import { BadRequestError } from "./errors.ts";
import { pollPages } from "./poll.ts";

const conn = {
  url: "https://relay.example",
  token: "hh_t",
  owner: "o",
  sleep: async (): Promise<void> => undefined,
};
const rejected = (): Response => json({ error: "invalid filters" } as never, 400);

describe("pollPages when the relay rejects the filters", () => {
  it("retries without them and stops sending them", async () => {
    const relay = scripted((url) => (url.searchParams.has("filters") ? rejected() : json({})));
    const pages = pollPages({
      ...conn,
      fetch: relay.fetch,
      after: "0",
      filters: [{ event: "push" }],
      on: ["ejection"],
    });
    await pages.next();
    await pages.next();
    expect(relay.calls.map((call) => call.url.searchParams.has("filters"))).toEqual([
      true,
      false,
      false,
    ]);
  });

  it("still throws a 400 that did not carry filters, or whose retry fails too", async () => {
    const plain = scripted(rejected);
    const noFilters = pollPages({ ...conn, fetch: plain.fetch, after: "0" });
    await expect(noFilters.next()).rejects.toBeInstanceOf(BadRequestError);
    const unsent = scripted(rejected);
    const tooMany = Array.from({ length: 51 }, () => ({ event: "push" }));
    const big = pollPages({ ...conn, fetch: unsent.fetch, after: "0", filters: tooMany });
    await expect(big.next()).rejects.toBeInstanceOf(BadRequestError);
    expect(unsent.calls).toHaveLength(1);
    const both = scripted(rejected);
    const retried = pollPages({
      ...conn,
      fetch: both.fetch,
      after: "0",
      filters: [{ event: "push" }],
    });
    await expect(retried.next()).rejects.toBeInstanceOf(BadRequestError);
    expect(both.calls).toHaveLength(2);
  });
});
