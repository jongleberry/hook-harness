import { describe, expect, it } from "vitest";

import { NoEventSourceError } from "./errors.ts";
import { planSources } from "./plan.ts";

const relay = { url: "https://relay.example", token: "hh_t" };
const streams = { githubToken: "gh", pullRequests: [{ repo: "o/r", number: 1 }] };

describe("planSources", () => {
  it("uses every source the options set up", () => {
    expect(planSources(relay)).toEqual({ relay: true, streams: false });
    expect(planSources(streams)).toEqual({ relay: false, streams: true });
    expect(planSources({ ...relay, ...streams, sources: "auto" })).toEqual({
      relay: true,
      streams: true,
    });
  });

  it("restricts to the sources asked for", () => {
    const both = { ...relay, ...streams };
    expect(planSources({ ...both, sources: ["relay"] })).toEqual({ relay: true, streams: false });
    expect(planSources({ ...both, sources: ["streams"] })).toEqual({ relay: false, streams: true });
  });

  it("throws NoEventSourceError when nothing is set up", () => {
    const empty = [
      {},
      { url: relay.url },
      { githubToken: "gh" },
      { githubToken: "gh", pullRequests: [] },
      { ...relay, sources: ["streams" as const] },
      { ...streams, sources: ["relay" as const] },
    ];
    for (const options of empty) expect(() => planSources(options)).toThrow(NoEventSourceError);
  });
});
