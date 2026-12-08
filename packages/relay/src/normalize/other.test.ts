import { describe, expect, it } from "vitest";

import { ctx, fixture } from "../test-helpers/fixture.ts";
import type { Payload } from "../types.ts";
import { mergeGroup, push } from "./branch.ts";
import { checkSuite, status, workflowJob, workflowRun } from "./checks.ts";
import { normalizers } from "./index.ts";

describe("checks", () => {
  it("normalizes a completed check suite", () => {
    expect(checkSuite(fixture("check_suite.completed"), ctx)).toMatchObject({
      event: "check_suite",
      prs: [42, 43],
      headSha: "abc123",
      headRef: "feature",
      conclusion: "failure",
      app: "codecov",
      checkSuiteId: 5555,
      url: "https://github.com/o/r/commit/abc123",
      sender: { login: "github-actions[bot]", type: "Bot" },
    });
  });

  it("normalizes a completed workflow run", () => {
    const envelope = workflowRun(fixture("workflow_run.completed"), ctx);
    expect(envelope).toMatchObject({
      event: "workflow_run",
      workflow: "CI",
      workflowId: 77,
      runId: 9001,
      conclusion: "failure",
      headRef: "main",
      headSha: "abc123",
      prs: [],
      url: "https://github.com/o/r/actions/runs/9001",
    });
    expect(JSON.stringify(envelope)).not.toContain("SECRET");
  });

  it("normalizes a completed workflow job", () => {
    const envelope = workflowJob(fixture("workflow_job.completed"), ctx);
    expect(envelope).toMatchObject({
      event: "workflow_job",
      action: "completed",
      job: "test (ubuntu)",
      workflow: "CI",
      runId: 9001,
      runAttempt: 2,
      conclusion: "failure",
      headRef: "main",
      headSha: "abc123",
      url: "https://github.com/o/r/actions/runs/9001/job/4242",
    });
    expect(JSON.stringify(envelope)).not.toContain("SECRET");
  });

  it("stores an in-progress workflow job without a conclusion", () => {
    const queued = fixture("workflow_job.completed", (p) => {
      p.action = "queued";
      p.workflow_job.conclusion = null;
      p.workflow_job.workflow_name = null;
    });
    expect(workflowJob(queued, ctx)).toMatchObject({ conclusion: null, workflow: null });
  });

  it("collects PR numbers from a workflow run", () => {
    const run = fixture("workflow_run.completed", (p) => {
      p.workflow_run.pull_requests = [{ number: 9 }];
    });
    expect(workflowRun(run, ctx)?.prs).toEqual([9]);
  });

  it("stores incomplete runs and suites", () => {
    const requested = (p: Payload) => (p.action = "requested");
    expect(checkSuite(fixture("check_suite.completed", requested), ctx).action).toBe("requested");
    expect(workflowRun(fixture("workflow_run.completed", requested), ctx).action).toBe("requested");
  });

  it("maps status state to conclusion", () => {
    const envelope = status(fixture("status"), ctx);
    expect(envelope).toMatchObject({
      event: "status",
      action: null,
      headSha: "abc123",
      conclusion: "failure",
      context: "ci/circleci: build",
      headRef: null,
      url: "https://github.com/o/r/commit/abc123",
    });
    expect(JSON.stringify(envelope)).not.toContain("SECRET");
  });
});

describe("mergeGroup", () => {
  it("parses the PR from the queue ref", () => {
    expect(mergeGroup(fixture("merge_group.destroyed"), ctx)).toMatchObject({
      event: "merge_group",
      action: "destroyed",
      reason: "invalidated",
      prs: [42],
      baseRef: "main",
      headRef: "gh-readonly-queue/main/pr-42-abc123abc123",
      headSha: "def456",
    });
  });

  it("tolerates an unparseable ref and a missing reason", () => {
    const envelope = mergeGroup(
      fixture("merge_group.destroyed", (p) => {
        p.action = "checks_requested";
        delete p.reason;
        p.merge_group.head_ref = "refs/heads/odd";
      }),
      ctx,
    );
    expect(envelope).toMatchObject({ prs: [], reason: null });
  });

  it("stores every action", () => {
    expect(
      mergeGroup(
        fixture("merge_group.destroyed", (p) => (p.action = "other")),
        ctx,
      ).action,
    ).toBe("other");
  });
});

describe("push", () => {
  it("keeps default-branch pushes", () => {
    expect(push(fixture("push"), ctx)).toMatchObject({
      event: "push",
      action: null,
      headRef: "main",
      headSha: "abc123",
      url: "https://github.com/o/r/compare/000...abc123",
    });
  });

  it("stores other branches and tags", () => {
    const at = (ref: string) =>
      push(
        fixture("push", (p) => (p.ref = ref)),
        ctx,
      ).headRef;
    expect(at("refs/heads/dev")).toBe("dev");
    expect(at("refs/tags/v1")).toBe("refs/tags/v1");
  });
});

describe("normalizers", () => {
  it("is a static allowlist", () => {
    expect([...normalizers.keys()].sort()).toEqual([
      "check_suite",
      "commit_comment",
      "deployment",
      "deployment_status",
      "issue_comment",
      "issues",
      "merge_group",
      "pull_request",
      "pull_request_review",
      "pull_request_review_comment",
      "pull_request_review_thread",
      "push",
      "release",
      "status",
      "workflow_job",
      "workflow_run",
    ]);
    expect(normalizers.get("constructor")).toBeUndefined();
  });
});
