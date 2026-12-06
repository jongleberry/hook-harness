import { createSseParser, type SseItem } from "../../watch/sse-parser.ts";
import { text } from "./pick.ts";
import type { CloudEvent } from "./types.ts";

/** What one chunk of an Event Streams response means. */
export type Frame = { type: "alive" } | { type: "event"; event: CloudEvent } | { type: "end" };

const END = "github.stream.end";

/** A CloudEvent from a data line, or undefined when it is not JSON or lacks what we read. */
function cloudEvent(data: string): CloudEvent | undefined {
  let json: unknown;
  try {
    json = JSON.parse(data);
  } catch {
    return undefined;
  }
  const id = text(json, "id");
  const type = text(json, "type");
  const time = text(json, "time");
  const apiUrl = text(json, "data", "api_url");
  if (!id || !type || !time || !apiUrl) return undefined;
  const conclusion = text(json, "data", "conclusion");
  return {
    id,
    type,
    time,
    data: conclusion ? { api_url: apiUrl, conclusion } : { api_url: apiUrl },
  };
}

function frameOf(item: SseItem): Frame | undefined {
  if (item.type === "comment") return { type: "alive" };
  if (item.event === END) return { type: "end" };
  // The CloudEvent's own id, not the SSE `id` line (the parser carries that across frames).
  const event = cloudEvent(item.data);
  return event ? { type: "event", event } : undefined;
}

/** Frames of an Event Streams body. Heartbeats are `alive`; frames it cannot read are skipped. */
export async function* frames(body: AsyncIterable<Uint8Array>): AsyncGenerator<Frame> {
  const parser = createSseParser();
  const decoder = new TextDecoder();
  for await (const chunk of body) {
    for (const item of parser.push(decoder.decode(chunk, { stream: true }))) {
      const frame = frameOf(item);
      if (frame) yield frame;
    }
  }
}
