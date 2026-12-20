import { describe, expect, it } from "vitest";

import { RelayUnreachableError } from "./errors.ts";
import { fetchEventsPage } from "./events.ts";

const conn = { url: "https://relay.example/", token: "hh_t", owner: "o" };

describe("fetchEventsPage network failures", () => {
  const failing = (error: unknown) =>
    (async () => {
      throw error;
    }) as unknown as typeof globalThis.fetch;

  it("names the host and the reason, and suggests a sandbox or proxy", async () => {
    const refused = new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } });
    const error = await fetchEventsPage({ ...conn, fetch: failing(refused) }).catch((e) => e);
    expect(error).toBeInstanceOf(RelayUnreachableError);
    expect(error).toBeInstanceOf(TypeError);
    expect(error).toMatchObject({
      host: "relay.example",
      cause: refused,
      message:
        "cannot reach the relay at relay.example (ENOTFOUND); if this runs in a sandbox or " +
        "behind a proxy, check that it allows relay.example",
    });
  });

  it("falls back to the cause's message, then the error's own", async () => {
    const tls = new TypeError("fetch failed", { cause: new Error("certificate expired") });
    await expect(fetchEventsPage({ ...conn, fetch: failing(tls) })).rejects.toThrow(
      "(certificate expired)",
    );
    await expect(
      fetchEventsPage({ ...conn, fetch: failing(new Error("offline")) }),
    ).rejects.toThrow("(offline)");
    await expect(fetchEventsPage({ ...conn, fetch: failing("down") })).rejects.toThrow("(down)");
  });

  it("rethrows an abort unchanged", async () => {
    const controller = new AbortController();
    controller.abort();
    const abort = new DOMException("aborted", "AbortError");
    const signal = controller.signal;
    await expect(fetchEventsPage({ ...conn, signal, fetch: failing(abort) })).rejects.toBe(abort);
  });
});
