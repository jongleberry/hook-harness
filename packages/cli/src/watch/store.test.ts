import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { harness } from "../test-helpers/ctx.ts";
import { readCursor, writeCursor } from "./store.ts";

describe("writeCursor", () => {
  it("reads back each save when the cursor grows and shrinks", async () => {
    const { dir } = await harness();
    const env = { HOOK_HARNESS_STATE_DIR: dir };
    for (const cursor of ["medium-cursor", "a-much-longer-cursor-than-before", "short"]) {
      await writeCursor(env, "c", cursor);
      expect(await readCursor(env, "c")).toBe(cursor);
    }
  });

  it("overwrites the file in place without truncating it", async () => {
    const { dir } = await harness();
    const env = { HOOK_HARNESS_STATE_DIR: dir };
    const path = join(dir, "cursors", "c.json");
    await writeCursor(env, "c", "a-longer-cursor");
    const before = await stat(path);
    await writeCursor(env, "c", "short");
    const after = await stat(path);
    expect([after.ino, after.size]).toEqual([before.ino, before.size]);
    expect(await readFile(path, "utf8")).toMatch(/^\{"cursor":"short"\} +\n$/);
  });
});
