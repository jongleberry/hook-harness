import { resolveClient } from "./config.ts";
import { NotLoggedInError } from "./errors.ts";
import { eventsUrl } from "./events.ts";

/** Where events come from: the relay itself, or a local `hook-harness serve` that fans it out. */
export interface EventSourceConfig {
  kind: "relay" | "serve";
  url: string;
  /** The relay token, or `serve --auth-token` (empty when `serve` has none). */
  token: string;
}

/**
 * Throws `TypeError` for a URL that would send the token in cleartext (anything but `https:`,
 * except `http:` to a loopback host), or, for a tokenless `serve`, one that is not http(s).
 */
export function checkSource(source: EventSourceConfig): void {
  if (source.token || source.kind === "relay") {
    eventsUrl(source.url);
    return;
  }
  const { protocol } = new URL(source.url);
  if (protocol !== "http:" && protocol !== "https:") {
    throw new TypeError(`invalid serve URL "${source.url}"; use an http(s) URL`);
  }
}

/**
 * The event source to read: a local `serve` named by `HOOK_HARNESS_SOURCE` (token from
 * `HOOK_HARNESS_SOURCE_TOKEN`, may be empty) wins; otherwise the relay, as `resolveClient` finds
 * it. Throws `NotLoggedInError` when neither is set up and `TypeError` for an unsafe URL.
 */
export async function resolveSource(
  env: NodeJS.ProcessEnv = process.env,
): Promise<EventSourceConfig> {
  let source: EventSourceConfig;
  if (env.HOOK_HARNESS_SOURCE) {
    source = {
      kind: "serve",
      url: env.HOOK_HARNESS_SOURCE,
      token: env.HOOK_HARNESS_SOURCE_TOKEN ?? "",
    };
  } else {
    try {
      source = { kind: "relay", ...(await resolveClient(env)) };
    } catch {
      throw new NotLoggedInError(
        "no event source; set HOOK_HARNESS_SOURCE to a running `hook-harness serve`, " +
          "run `hook-harness login --url <function url> --token <hh_...>`, " +
          "or set HOOK_HARNESS_URL and HOOK_HARNESS_TOKEN",
      );
    }
  }
  checkSource(source);
  return source;
}
