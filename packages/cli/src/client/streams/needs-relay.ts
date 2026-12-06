import { preset, type EventFilter } from "@hook-harness/protocol";

/** The (event, action) pairs Event Streams can produce (see `toEnvelope`). */
const SERVED: Record<string, string[]> = {
  pull_request: [
    "synchronize",
    "merge_conflict",
    "ready_for_review",
    "converted_to_draft",
    "closed",
    "reopened",
  ],
  check_suite: ["completed"],
  pull_request_review: ["submitted"],
};

/** Filter fields over values a stream envelope never has (no payload, no sender). */
const RELAY_FIELDS = [
  "reason",
  "command",
  "label",
  "reviewer",
  "workflow",
  "sender",
  "environment",
  "tag",
  "context",
] as const;

const list = (value: string | string[] | undefined): string[] | undefined =>
  value === undefined ? undefined : [value].flat();

/** Whether the filter asks for events only the relay has. */
function needsRelay(filter: EventFilter): boolean {
  if (RELAY_FIELDS.some((field) => filter[field] !== undefined)) return true;
  const events = list(filter.event);
  const actions = list(filter.action);
  if (events?.some((event) => !Object.hasOwn(SERVED, event))) return true;
  return !(events ?? Object.keys(SERVED)).some((event) =>
    SERVED[event]?.some((action) => !actions || actions.includes(action)),
  );
}

/**
 * What `filters`/`on` ask for that Event Streams cannot deliver, named for a message: the `on`
 * preset, or the filter as JSON. Empty when everything asked for can arrive.
 */
export function relayOnly(query: { filters?: EventFilter[]; on?: string[] }): string[] {
  const named = (query.on ?? []).map((name) => ({ name, filter: preset(name)! }));
  const plain = (query.filters ?? []).map((filter) => ({ name: JSON.stringify(filter), filter }));
  return [...plain, ...named].filter(({ filter }) => needsRelay(filter)).map(({ name }) => name);
}
