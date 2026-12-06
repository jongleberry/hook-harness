import { describe, expect, it } from "vitest";

import { commandOf } from "./command.ts";

describe("commandOf", () => {
  it("takes a lowercased slash command from the first token", () => {
    expect(commandOf("  /Shepherd now")).toBe("/shepherd");
    expect(commandOf("/plan\nmore")).toBe("/plan");
  });

  it("returns null for other text, an empty body or no body", () => {
    expect(commandOf("please /plan")).toBeNull();
    expect(commandOf("")).toBeNull();
    expect(commandOf(null)).toBeNull();
    expect(commandOf(undefined)).toBeNull();
  });
});
