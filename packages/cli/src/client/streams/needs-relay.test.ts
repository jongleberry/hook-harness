import { describe, expect, it } from "vitest";

import { relayOnly } from "./needs-relay.ts";

describe("relayOnly", () => {
  it("names the presets the relay alone can serve", () => {
    const on = ["ejection", "main-failure", "/shepherd", "label:needs-review", "workflow:ci"];
    expect(relayOnly({ on })).toEqual(on);
    expect(
      relayOnly({ on: ["review-requested", "deployment", "release", "dependabot-pr"] }),
    ).toHaveLength(4);
  });

  it("serves what streams produce", () => {
    const filters = [
      { pr: 7 },
      { repo: "o/r" },
      { event: "pull_request", action: ["synchronize", "closed"] },
      { event: "pull_request" },
      { event: ["check_suite", "pull_request_review"], conclusion: "failure" },
      { action: "completed" },
      { event: "pull_request_review", minAssociation: "MEMBER" },
    ];
    expect(relayOnly({ filters })).toEqual([]);
    expect(relayOnly({})).toEqual([]);
  });

  it("names a filter on events or fields streams do not have", () => {
    const filters = [
      { event: "push" },
      { event: ["pull_request", "workflow_run"] },
      { event: "check_suite", action: "requested" },
      { action: "dequeued" },
      { sender: "dependabot[bot]" },
      { command: "/plan" },
    ];
    expect(relayOnly({ filters })).toEqual(filters.map((filter) => JSON.stringify(filter)));
  });
});
