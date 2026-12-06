// Real CloudEvents captured from an Event Streams subscription on jongleberry/hook-harness#61.
export interface CloudEvent {
  specversion: string;
  datacontenttype: string;
  dataschema: string;
  id: string;
  source: string;
  type: string;
  subject: string;
  time: string;
  data: { api_url: string; conclusion?: string };
}

export const suite: CloudEvent = {
  specversion: "1.0",
  id: "21e9616f-39c1-5f68-8d53-5bf37d462ed5",
  source: "https://api.github.com/repositories/1452247126",
  type: "com.github.pull_request.check_suite.status.changed.v1",
  subject: "pulls/61",
  datacontenttype: "application/json",
  dataschema:
    "https://api.github.com/schemas/events/pull-request-check-suite-status-changed/1.0.0/schema.json",
  time: "2026-12-06T07:42:57.002581357Z",
  data: {
    api_url: "https://api.github.com/repositories/1452247126/check-suites/128770329345",
    conclusion: "success",
  },
};

export const head: CloudEvent = {
  specversion: "1.0",
  id: "2971c7e0-df6a-4787-b68d-bd83f6c86100",
  source: "https://api.github.com/repositories/1452247126",
  type: "com.github.pull_request.head.changed.v1",
  subject: "pulls/61",
  datacontenttype: "application/json",
  dataschema: "https://api.github.com/schemas/events/thin-resource-change/1.0.0/schema.json",
  time: "2026-12-06T07:43:05.56167531Z",
  data: {
    api_url: "https://api.github.com/repositories/1452247126/pulls/61",
  },
};

export const suiteAgain: CloudEvent = {
  specversion: "1.0",
  id: "61a17b1d-63f9-5f5f-a0ab-71bdf3c372ae",
  source: "https://api.github.com/repositories/1452247126",
  type: "com.github.pull_request.check_suite.status.changed.v1",
  subject: "pulls/61",
  datacontenttype: "application/json",
  dataschema:
    "https://api.github.com/schemas/events/pull-request-check-suite-status-changed/1.0.0/schema.json",
  time: "2026-12-06T07:43:23.959873676Z",
  data: {
    api_url: "https://api.github.com/repositories/1452247126/check-suites/128770405658",
    conclusion: "success",
  },
};

export const review: CloudEvent = {
  specversion: "1.0",
  id: "7403a911-a7bd-4fc3-af23-a69971b49c6e",
  source: "https://api.github.com/repositories/1452247126",
  type: "com.github.pull_request.review.submitted.v1",
  subject: "pulls/61",
  datacontenttype: "application/json",
  dataschema: "https://api.github.com/schemas/events/thin-resource-change/1.0.0/schema.json",
  time: "2026-12-06T07:43:57.433856487Z",
  data: {
    api_url: "https://api.github.com/repositories/1452247126/pulls/61/reviews/6209328405",
  },
};

export const state: CloudEvent = {
  specversion: "1.0",
  id: "c6b2cab7-13ee-4659-b667-5b3280e8cdb1",
  source: "https://api.github.com/repositories/1452247126",
  type: "com.github.pull_request.state.changed.v1",
  subject: "pulls/61",
  datacontenttype: "application/json",
  dataschema: "https://api.github.com/schemas/events/thin-resource-change/1.0.0/schema.json",
  time: "2026-12-06T07:44:04.21144247Z",
  data: {
    api_url: "https://api.github.com/repositories/1452247126/pulls/61",
  },
};

export const conflict: CloudEvent = {
  specversion: "1.0",
  id: "5afe8c8f-6bf9-43ac-b4d5-1d38c622efb6",
  source: "https://api.github.com/repositories/1452247126",
  type: "com.github.pull_request.merge_conflict.v1",
  subject: "pulls/61",
  datacontenttype: "application/json",
  dataschema: "https://api.github.com/schemas/events/thin-resource-change/1.0.0/schema.json",
  time: "2026-12-06T07:44:16.805306196Z",
  data: {
    api_url: "https://api.github.com/repositories/1452247126/pulls/61",
  },
};
