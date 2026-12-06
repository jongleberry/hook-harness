import { emptyEnvelope, type Envelope } from "@hook-harness/protocol";
import { describe, expect, it } from "vitest";

import { crossSourceDedupe } from "./dedupe.ts";

const at = (minutes: number) => new Date(Date.UTC(2026, 11, 6, 8, minutes)).toISOString();
const make = (id: string, minutes: number, over: Partial<Envelope>): Envelope =>
  emptyEnvelope({ id, receivedAt: at(minutes), event: "pull_request", repo: "o/r", ...over });
const pr = (id: string, minutes: number, over: Partial<Envelope> = {}) =>
  make(id, minutes, { action: "closed", prs: [7], headSha: "abc", ...over });
const suite = (id: string, minutes: number, over: Partial<Envelope> = {}) =>
  make(id, minutes, { event: "check_suite", action: "completed", checkSuiteId: 5, ...over });
const ids = (events: Envelope[]) => events.map((event) => event.id);

describe("crossSourceDedupe", () => {
  it("drops the second source's copy of an event, whichever arrives first", () => {
    const dedupe = crossSourceDedupe();
    expect(ids(dedupe("streams", [pr("es:1", 0)]))).toEqual(["es:1"]);
    expect(dedupe("relay", [pr("d1", 1)])).toEqual([]);
    expect(ids(dedupe("relay", [suite("d2", 1, { prs: [] })]))).toEqual(["d2"]);
    expect(dedupe("streams", [suite("es:2", 1, { prs: [7] })])).toEqual([]);
  });

  it("keeps a real repeat from one source, and cancels one copy per match", () => {
    const dedupe = crossSourceDedupe();
    expect(dedupe("streams", [suite("a", 0), suite("b", 1)])).toHaveLength(2);
    expect(dedupe("relay", [suite("c", 1), suite("d", 2)])).toEqual([]);
    expect(dedupe("relay", [suite("e", 3)])).toHaveLength(1);
  });

  it("does not match across keys, PRs, or ten minutes", () => {
    const dedupe = crossSourceDedupe();
    dedupe("streams", [pr("a", 0), suite("b", 0)]);
    const others = [
      pr("1", 1, { prs: [8] }),
      pr("2", 1, { action: "reopened" }),
      pr("3", 1, { headSha: "def" }),
      suite("4", 1, { checkSuiteId: 6 }),
      suite("5", 11),
      pr("6", 11),
    ];
    expect(dedupe("relay", others)).toHaveLength(6);
  });

  it("keys a review by its URL and never matches a thin envelope", () => {
    const dedupe = crossSourceDedupe();
    const review = (id: string, url: string | null) =>
      make(id, 0, { event: "pull_request_review", action: "submitted", url, headSha: "x" });
    expect(dedupe("streams", [review("a", "u1"), review("b", null)])).toHaveLength(2);
    expect(dedupe("relay", [review("c", "u1"), review("d", null)]).map((e) => e.id)).toEqual(["d"]);
    const thin = pr("e", 0, { headSha: null });
    expect(dedupe("streams", [thin])).toHaveLength(1);
    expect(dedupe("relay", [{ ...thin, id: "f" }])).toHaveLength(1);
  });
});
