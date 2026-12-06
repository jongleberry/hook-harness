import { describe, expect, it } from "vitest";

import { EVENT_TYPES, toEnvelope } from "./envelope.ts";
import { conflict, head, review, state, suite, suiteAgain } from "./test-helpers/cloudevents.ts";
import { context, fakeFetch, type Reply } from "./test-helpers/fakes.ts";

const target = { repo: "jongleberry/hook-harness", number: 61 };
const PR_URL = "https://api.github.com/repositories/1452247126/pulls/61";
const pr = {
  head: { sha: "abc123", ref: "feature" },
  base: { ref: "main" },
  html_url: "https://github.com/jongleberry/hook-harness/pull/61",
  author_association: "OWNER",
  merged: false,
  state: "open",
};

async function envelope(event: Parameters<typeof toEnvelope>[2], routes: Record<string, Reply>) {
  const f = fakeFetch(routes);
  return toEnvelope(context(f.fetch).ctx, target, event);
}

describe("toEnvelope", () => {
  it("subscribes to the five event types, sorted", () => {
    expect(EVENT_TYPES).toEqual([...EVENT_TYPES].sort());
    expect(EVENT_TYPES).toHaveLength(5);
  });

  it("maps head.changed to a synchronize with the PR's refs", async () => {
    expect(await envelope(head, { [`GET ${PR_URL}`]: pr })).toMatchObject({
      v: 1,
      id: `es:${head.id}`,
      receivedAt: head.time,
      event: "pull_request",
      action: "synchronize",
      owner: "jongleberry",
      repo: "jongleberry/hook-harness",
      prs: [61],
      headSha: "abc123",
      headRef: "feature",
      baseRef: "main",
      url: pr.html_url,
      authorAssociation: "OWNER",
      sender: null,
      payloadOmitted: "disabled",
    });
  });

  it("maps a check suite completion, and keeps a second completion of the same suite", async () => {
    const api = "https://api.github.com/repositories/1452247126/check-suites/128770405658";
    const body = {
      id: 128770405658,
      head_sha: "abc123",
      head_branch: "feature",
      app: { slug: "codecov" },
    };
    const first = await envelope(suiteAgain, { [`GET ${api}`]: body });
    expect(first).toMatchObject({
      event: "check_suite",
      action: "completed",
      conclusion: "success",
      app: "codecov",
      checkSuiteId: 128770405658,
      headSha: "abc123",
      headRef: "feature",
      url: "https://github.com/jongleberry/hook-harness/commit/abc123",
    });
    const again = await envelope({ ...suiteAgain, id: "second" }, { [`GET ${api}`]: body });
    expect(again).toMatchObject({ id: "es:second", checkSuiteId: 128770405658 });
  });

  it("falls back to the suite's own conclusion", async () => {
    const api = "https://api.github.com/repositories/1452247126/check-suites/128770329345";
    const { conclusion: _, ...data } = suite.data;
    const got = await envelope(
      { ...suite, data },
      { [`GET ${api}`]: { id: 1, conclusion: "neutral" } },
    );
    expect(got).toMatchObject({ conclusion: "neutral", checkSuiteId: 1, url: null });
  });

  it("maps a review with its author, association and slash command", async () => {
    const api = "https://api.github.com/repositories/1452247126/pulls/61/reviews/6209328405";
    const body = {
      user: { login: "octocat", type: "User" },
      author_association: "MEMBER",
      body: "/Shepherd now",
      html_url: "https://github.com/o/r/pull/61#pullrequestreview-6209328405",
      commit_id: "def456",
    };
    expect(await envelope(review, { [`GET ${api}`]: body })).toMatchObject({
      event: "pull_request_review",
      action: "submitted",
      author: { login: "octocat", type: "User" },
      authorAssociation: "MEMBER",
      command: "/shepherd",
      url: body.html_url,
      headSha: "def456",
    });
    const ghost = await envelope(review, { [`GET ${api}`]: { user: { login: "x" } } });
    expect(ghost).toMatchObject({ author: { login: "x", type: "User" }, command: null });
    expect(await envelope(review, { [`GET ${api}`]: {} })).toMatchObject({ author: null });
  });

  it("maps merge_conflict, and state.changed by the issue event", async () => {
    expect(await envelope(conflict, { [`GET ${PR_URL}`]: pr })).toMatchObject({
      event: "pull_request",
      action: "merge_conflict",
    });
    const issueEvents =
      "GET https://api.github.com/repos/jongleberry/hook-harness/issues/61/events";
    const got = await envelope(state, {
      [`GET ${PR_URL}`]: pr,
      [`${issueEvents}?per_page=100&page=1`]: [{ event: "closed", created_at: state.time }],
    });
    expect(got).toMatchObject({ event: "pull_request", action: "closed", headSha: "abc123" });
  });

  it("still returns the thin envelope when hydration fails", async () => {
    expect(await envelope(suite, {})).toMatchObject({
      event: "check_suite",
      action: "completed",
      repo: "jongleberry/hook-harness",
      prs: [61],
      checkSuiteId: 128770329345,
      conclusion: "success",
      headSha: null,
      app: null,
    });
    const odd = { ...suite, data: { api_url: "https://api.github.com/x/check-suites/abc" } };
    expect(await envelope(odd, {})).toMatchObject({ checkSuiteId: null });
    expect(await envelope(head, {})).toMatchObject({ action: "synchronize", headSha: null });
  });

  it("returns nothing for a type it did not subscribe to", async () => {
    expect(await envelope({ ...head, type: "com.github.other.v1" }, {})).toBeUndefined();
  });
});
