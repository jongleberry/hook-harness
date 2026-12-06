import { describe, expect, it } from "vitest";

import { stateAction } from "./state-action.ts";
import { context, fakeFetch, seq, type Reply, type Seq } from "./test-helpers/fakes.ts";

const target = { repo: "o/r", number: 7 };
const page = (n: number) =>
  `GET https://api.github.com/repos/o/r/issues/7/events?per_page=100&page=${n}`;
const issue = (event: string, created_at: string) => ({ event, created_at });
const AT = "2026-12-06T07:44:25.252Z";

async function action(routes: Record<string, Reply | Seq>, pr: unknown = {}) {
  const f = fakeFetch(routes);
  const { ctx, sleeps } = context(f.fetch);
  return { result: await stateAction(ctx, target, AT, pr), sleeps, calls: f.calls };
}

describe("stateAction", () => {
  it("takes the latest state event at or just after the event time", async () => {
    const { result, sleeps } = await action({
      [page(1)]: [
        issue("labeled", "2026-12-06T07:44:25Z"),
        issue("convert_to_draft", "2026-12-06T07:44:04Z"),
        issue("ready_for_review", "2026-12-06T07:44:24Z"),
        issue("closed", "2026-12-06T07:44:26Z"),
        issue("reopened", "2026-12-06T07:50:00Z"),
        { event: "ready_for_review" },
        { created_at: AT },
        "not an event",
      ],
    });
    expect(result).toBe("closed");
    expect(sleeps).toEqual([]);
  });

  it("names each change the way the relay's pull_request actions do", async () => {
    const names = {
      ready_for_review: "ready_for_review",
      convert_to_draft: "converted_to_draft",
      reopened: "reopened",
      merged: "closed",
    };
    for (const [event, expected] of Object.entries(names)) {
      expect((await action({ [page(1)]: [issue(event, AT)] })).result).toBe(expected);
    }
  });

  it("pages to the end of the issue events", async () => {
    const full = Array.from({ length: 100 }, () => issue("labeled", AT));
    const { result, calls } = await action({
      [page(1)]: full,
      [page(2)]: [issue("reopened", AT)],
    });
    expect(result).toBe("reopened");
    expect(calls).toHaveLength(2);
  });

  it("retries once after a pause for the issue event's lag", async () => {
    const { result, sleeps } = await action({
      [page(1)]: seq([], [issue("convert_to_draft", AT)]),
    });
    expect(result).toBe("converted_to_draft");
    expect(sleeps).toEqual([2000]);
  });

  it("falls back to the pull request when the issue events say nothing", async () => {
    expect((await action({}, { merged: true })).result).toBe("closed");
    expect((await action({}, { state: "closed" })).result).toBe("closed");
    expect((await action({}, { state: "open" })).result).toBeNull();
    expect((await action({}, undefined)).result).toBeNull();
  });
});
