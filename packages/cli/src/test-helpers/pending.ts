import { onTestFinished, vi } from "vitest";

import * as config from "../client/config.ts";
import * as tail from "../commands/tail.ts";
import * as wait from "../commands/wait.ts";
import * as store from "../watch/store.ts";
import * as ctx from "./ctx.ts";

// #110: a timeout points only at the test declaration. Report nested calls
// still in flight, without dumping arguments, credentials or cursor contents.
export function reportPendingCalls(): void {
  const calls = {
    harness: vi.spyOn(ctx, "harness"),
    wait: vi.spyOn(wait, "wait"),
    tail: vi.spyOn(tail, "tail"),
    resolveClient: vi.spyOn(config, "resolveClient"),
    readCursor: vi.spyOn(store, "readCursor"),
    writeCursor: vi.spyOn(store, "writeCursor"),
  };
  onTestFinished(() => {
    for (const [name, spy] of Object.entries(calls)) {
      spy.mock.settledResults.forEach((result, index) => {
        if (result.type === "incomplete") console.error(`Pending ${name} call ${index + 1}`);
      });
      spy.mockRestore();
    }
  });
}
