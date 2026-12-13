import { readdir, readFile, truncate } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { main } from "../main.ts";
import { ev, lastLine, ownersHarness, page, watchHarness } from "../test-helpers/watch.ts";

const job = (id: number, action: string, second: number, owner = "o") =>
  ev(`${id}-${action}-${second}`, second, {
    owner,
    event: "workflow_job",
    action,
    job: "build",
    repo: owner + "/r",
    url: `https://github.com/${owner}/r/actions/runs/11/job/${id}`,
  });
const args = ["queue", "--owner", "o", "--json"];

describe("queue", () => {
  it("shows usage without credentials and requires valid owners", async () => {
    const h = await watchHarness([]);
    delete h.ctx.env.HOOK_HARNESS_TOKEN;
    expect(await main(["queue", "--help"], h.ctx)).toBe(0);
    expect(h.out[0]).toContain("--watch");
    for (const flags of [
      [],
      ["--owner", "o/r"],
      ["--owner", "o", "extra"],
      ["--owner", "o", "--seed", "s", "--since", "1h"],
    ]) {
      expect(await main(["queue", ...flags], h.ctx)).toBe(2);
    }
    expect(h.calls.urls).toHaveLength(0);
  });

  it("drains each owner before printing counts and resumes both positions independently", async () => {
    const h = await ownersHarness({
      o: [
        { ...page([job(1, "queued", 1), job(2, "queued", 2)], "o1"), more: true },
        page([job(1, "in_progress", 3), job(2, "waiting", 4), job(3, "completed", 5)], "o2"),
        page(
          [job(1, "queued", 1), job(2, "queued", 6), job(3, "in_progress", 6), ev("other", 7)],
          "o3",
        ),
      ],
      p: [page([job(1, "queued", 2, "p")], "p1"), page([job(1, "completed", 4, "p")], "p2")],
    });
    expect(await main([...args, "--owner", "P,o"], h.ctx)).toBe(0);
    expect(lastLine(h)).toMatchObject({
      seeded: false,
      owners: [
        { owner: "o", running: 1, queued: 0 },
        { owner: "p", running: 0, queued: 1 },
      ],
      total: { running: 1, queued: 1 },
    });
    expect(await main(["queue", "--owner", "p,o", "--json"], h.ctx)).toBe(0);
    expect(lastLine(h).owners).toEqual([
      { owner: "p", running: 0, queued: 0 },
      { owner: "o", running: 1, queued: 1 },
    ]);
    expect(
      h.calls.urls
        .slice(-2)
        .map((u) => u.searchParams.get("after"))
        .sort(),
    ).toEqual(["o2", "p1"]);
    expect(
      h.calls.urls.every(
        (u) => u.origin === "https://relay.example" && u.searchParams.get("payload") === "0",
      ),
    ).toBe(true);
    const dir = join(h.dir, "state", "queue");
    const files = await readdir(dir);
    expect(files).toHaveLength(1);
    expect(await readFile(join(dir, files[0]!), "utf8")).not.toMatch(/hh_token|github\.com|build/);
  });

  it("refuses a truncated cache until the caller explicitly rebuilds it", async () => {
    const h = await watchHarness([page([job(7, "queued", 1)])]);
    expect(await main(args, h.ctx)).toBe(0);
    const dir = join(h.dir, "state", "queue");
    await truncate(join(dir, (await readdir(dir))[0]!));
    expect(await main(args, h.ctx)).toBe(1);
    expect(h.err.at(-1)).toContain("--seed");
    expect(h.out).toHaveLength(1);
    expect(await main([...args, "--since", "5m"], h.ctx)).toBe(0);
    expect(lastLine(h).total).toEqual({ running: 0, queued: 1 });
  });

  it("keeps the last good cache on failure and refuses a partial count after a gap", async () => {
    const h = await watchHarness([
      page([job(7, "queued", 1)], "first"),
      page([job(7, "completed", 2)], "gap", true),
      new Response("", { status: 401 }),
      page([], "last"),
    ]);
    expect(await main(args, h.ctx)).toBe(0);
    expect(await main(args, h.ctx)).toBe(1);
    expect(h.err.at(-1)).toMatch(/gap.*--seed/);
    expect(await main(args, h.ctx)).toBe(1);
    expect(h.out).toHaveLength(1);
    expect(await main(args, h.ctx)).toBe(0);
    expect(lastLine(h).total).toEqual({ running: 0, queued: 1 });
    expect(h.calls.urls[3]!.searchParams.get("after")).toBe("first");
  });

  it("watches with an interruptible interval and drops old completion records", async () => {
    const h = await watchHarness([
      page([job(8, "completed", -800), job(9, "queued", 0)], "a"),
      page([job(9, "in_progress", 1)], "b"),
    ]);
    h.ctx.sleep = async (ms) => {
      h.clock.ms += ms;
      if (h.out.length === 2) h.abort();
    };
    expect(
      await main(["queue", "--owner", "o", "--interval", "2s", "--watch", "--since", "20m"], h.ctx),
    ).toBe(0);
    expect(h.out[0]).toMatch(/Total\s+0\s+1/);
    expect(h.out[1]).toMatch(/Total\s+1\s+0/);
    expect(h.calls.times[1]! - h.calls.times[0]!).toBe(2000);
    const dir = join(h.dir, "state", "queue");
    expect(await readFile(join(dir, (await readdir(dir))[0]!), "utf8")).not.toContain("completed");
  });
});
