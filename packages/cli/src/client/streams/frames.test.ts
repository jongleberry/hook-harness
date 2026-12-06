import { describe, expect, it } from "vitest";

import { frames, type Frame } from "./frames.ts";
import { at, num, text } from "./pick.ts";
import { END, KEEP_ALIVE, frame } from "./test-helpers/fakes.ts";
import { head, suite } from "./test-helpers/cloudevents.ts";

async function* chunks(...parts: string[]): AsyncGenerator<Uint8Array> {
  for (const part of parts) yield new TextEncoder().encode(part);
}

async function read(...parts: string[]): Promise<Frame[]> {
  const out: Frame[] = [];
  for await (const item of frames(chunks(...parts))) out.push(item);
  return out;
}

describe("frames", () => {
  it("reads heartbeats, CloudEvents and the end of a real capture", async () => {
    const result = await read(KEEP_ALIVE, frame(suite), frame(head), END);
    expect(result.map((item) => item.type)).toEqual(["alive", "event", "event", "end"]);
    expect(result[1]).toEqual({
      type: "event",
      event: {
        id: "21e9616f-39c1-5f68-8d53-5bf37d462ed5",
        type: "com.github.pull_request.check_suite.status.changed.v1",
        time: "2026-12-06T07:42:57.002581357Z",
        data: {
          api_url: "https://api.github.com/repositories/1452247126/check-suites/128770329345",
          conclusion: "success",
        },
      },
    });
    expect(result[2]).toMatchObject({
      event: { data: { api_url: expect.stringContaining("/pulls/61") } },
    });
  });

  it("reassembles a frame split across chunks and uses the CloudEvent id, not the SSE id", async () => {
    const text = frame(head).replace(head.id, "sse-id");
    const mid = Math.floor(text.length / 2);
    const [event] = await read(text.slice(0, mid), text.slice(mid));
    expect(event).toMatchObject({ type: "event", event: { id: head.id } });
  });

  it("skips frames that are not a CloudEvent", async () => {
    const bad = ["data: {not json\n\n", 'data: {"id":"x"}\n\n', 'data: {"id":"x","type":"t"}\n\n'];
    expect(await read(...bad)).toEqual([]);
  });
});

describe("pick", () => {
  it("walks objects and returns undefined or null past anything else", () => {
    const value = { a: { b: "s", n: 2 } };
    expect(at(value, "a", "b")).toBe("s");
    expect(at(value, "a", "b", "c")).toBeUndefined();
    expect(at(null, "a")).toBeUndefined();
    expect(text(value, "a", "b")).toBe("s");
    expect(text(value, "a", "n")).toBeNull();
    expect(num(value, "a", "n")).toBe(2);
    expect(num(value, "a", "b")).toBeNull();
  });
});
