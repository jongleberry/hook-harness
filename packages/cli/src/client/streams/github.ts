import { StreamsError, StreamsUnavailableError } from "../errors.ts";
import type { PullRequestTarget, StreamsContext } from "./types.ts";

const API_HOST = "api.github.com";

/** The GitHub token goes only to https://api.github.com: every URL is checked before a request. */
export function isApiUrl(url: unknown): url is string {
  try {
    const parsed = new URL(String(url));
    return parsed.protocol === "https:" && parsed.hostname === API_HOST;
  } catch {
    return false;
  }
}

export const apiUrl = (path: string): string => `https://${API_HOST}${path}`;

export function githubHeaders(token: string, accept = "application/vnd.github+json") {
  return {
    authorization: `Bearer ${token}`,
    accept,
    "x-github-api-version": "2022-11-28",
    "user-agent": "hook-harness",
  };
}

/** GET JSON from the API. Undefined when the URL is not the API's or the request fails. */
export async function getJson(ctx: StreamsContext, url: string): Promise<unknown> {
  if (!isApiUrl(url)) return undefined;
  try {
    const response = await ctx.fetch(url, {
      headers: githubHeaders(ctx.githubToken),
      signal: ctx.signal,
    });
    return response.ok ? await response.json() : undefined;
  } catch {
    return undefined;
  }
}

export interface Subscription {
  id: string;
  events_url: string;
}

/** 408, 429, 5xx, and a 403 that is a rate limit: worth retrying. */
function transient(response: Response): boolean {
  const { status, headers } = response;
  if (status === 403)
    return headers.has("retry-after") || headers.get("x-ratelimit-remaining") === "0";
  return status >= 500 || status === 408 || status === 429;
}

async function messageOf(response: Response): Promise<string> {
  const body = (await response.json().catch(() => undefined)) as { message?: unknown } | undefined;
  return typeof body?.message === "string" ? body.message : `HTTP ${response.status}`;
}

/**
 * Creates the subscription for `target`, or returns the live one: GitHub answers 200 with the same
 * id for the same resource and event types. Throws `StreamsUnavailableError` for a refusal
 * retrying cannot fix, `StreamsError` for a transient one.
 */
export async function subscribe(
  ctx: StreamsContext,
  target: PullRequestTarget,
  eventTypes: string[],
): Promise<Subscription> {
  const response = await ctx.fetch(apiUrl("/event-subscriptions"), {
    method: "POST",
    headers: { ...githubHeaders(ctx.githubToken), "content-type": "application/json" },
    body: JSON.stringify({
      resource_url: `https://github.com/${target.repo}/pull/${target.number}`,
      event_types: eventTypes,
    }),
    signal: ctx.signal,
  });
  if (!response.ok) {
    const message = await messageOf(response);
    if (transient(response)) throw new StreamsError(message, response.status);
    throw new StreamsUnavailableError(response.status, message);
  }
  const body = (await response.json()) as Partial<Subscription>;
  if (!isApiUrl(body.events_url)) {
    throw new StreamsUnavailableError(
      response.status,
      "subscription has no api.github.com events_url",
    );
  }
  return { id: String(body.id), events_url: body.events_url };
}
