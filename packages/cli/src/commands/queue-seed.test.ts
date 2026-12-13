import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { main } from "../main.ts";
import { ev, lastLine, page, watchHarness } from "../test-helpers/watch.ts";

const seed = fileURLToPath(new URL("./fixtures/queue-seed.json", import.meta.url));
const args = ["queue", "--owner", "o", "--seed", seed];
const event = (id: number, action: string, second: number) =>
  ev(String(second), second, {
    event: "workflow_job",
    action,
    url: `https://github.com/o/r/actions/runs/99/job/${id}`,
  });

describe("queue reconciliation", () => {
  it("replaces stale counts and replays changes during the scan without counting overlap", async () => {
    const h = await watchHarness([
      page([event(5, "queued", 0)]),
      page(
        [
          event(99, "queued", -1),
          event(2, "completed", 2),
          event(1, "in_progress", 3),
          event(1, "queued", 4),
          event(4, "queued", 5),
          event(4, "waiting", 6),
          event(4, "queued", 5),
          event(6, "queued", 7),
          event(6, "queued", 7),
          event(7, "requested", 8),
          event(8, "queued", 9),
        ],
        "seeded",
      ),
      page([], "next"),
    ]);
    expect(await main(["queue", "--owner", "o"], h.ctx)).toBe(0);
    expect(await main(args, h.ctx)).toBe(0);
    expect(h.out.at(-1)).toMatch(/Total\s+2\s+2/);
    expect(h.calls.urls[1]!.searchParams.get("after")).toBe(String(h.clock.ms));
    expect(await main(["queue", "--owner", "o", "--json"], h.ctx)).toBe(0);
    expect(lastLine(h)).toMatchObject({ seeded: true, total: { running: 2, queued: 2 } });
  });

  it("picks up a new baseline between watch refreshes", async () => {
    const h = await watchHarness([page([], "s1"), page([], "s2"), page([], "s3")]);
    h.ctx.sleep = async () => {
      if (h.out.length === 1) await main(args, h.ctx);
      else h.abort();
    };
    expect(await main(["queue", "--owner", "o", "--watch", "--json"], h.ctx)).toBe(0);
    expect(lastLine(h)).toMatchObject({ seeded: true, total: { running: 2, queued: 1 } });
    expect(h.calls.urls[2]!.searchParams.get("after")).toBe("s2");
  });

  it("refuses a mismatched snapshot or a start outside relay retention", async () => {
    const h = await watchHarness([]);
    for (const owner of ["p", "o,p"]) {
      expect(await main(["queue", "--owner", owner, "--seed", seed], h.ctx)).toBe(2);
      expect(h.err.at(-1)).toContain("exactly");
    }
    h.clock.ms += 86400000;
    expect(await main(args, h.ctx)).toBe(2);
    expect(h.calls.urls).toHaveLength(0);
  });

  it("rejects an unusable job id or a stuck relay page instead of showing zero", async () => {
    const h = await watchHarness([
      page([{ ...event(1, "completed", 1), url: null }]),
      { ...page([], "1794182400000"), more: true },
    ]);
    expect(await main(args, h.ctx)).toBe(1);
    expect(h.err.at(-1)).toContain("identify workflow job");
    expect(await main(args, h.ctx)).toBe(1);
    expect(h.err.at(-1)).toContain("did not advance");
    expect(h.out).toEqual([]);
  });
});
