import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const rootUrl = new URL("../../", import.meta.url);

function readJson(path: string): Record<string, any> {
  return JSON.parse(readFileSync(new URL(path, rootUrl), "utf8"));
}

const server = { command: "npx", args: ["-y", "hook-harness", "mcp"] };

describe("plugin manifests", () => {
  it("launches `hook-harness mcp` from both MCP configs", () => {
    expect(readJson("plugins/hook-harness/.mcp.json")["hook-harness"]).toEqual(server);
    expect(readJson("plugins/hook-harness/.codex.mcp.json").mcpServers["hook-harness"]).toEqual(
      server,
    );
  });

  it("registers skills and MCP config in each manifest", () => {
    const root = readJson(".claude-plugin/plugin.json");
    const claude = readJson("plugins/hook-harness/.claude-plugin/plugin.json");
    const codex = readJson("plugins/hook-harness/.codex-plugin/plugin.json");

    expect(root.skills).toBe("./plugins/hook-harness/skills/");
    expect(root.mcpServers).toBe("./plugins/hook-harness/.mcp.json");
    expect(claude.skills).toBe("./skills/");
    expect(claude.mcpServers).toBe("./.mcp.json");
    expect(codex.skills).toBe("./skills/");
    expect(codex.mcpServers).toBe("./.codex.mcp.json");
    for (const manifest of [root, claude, codex]) {
      expect(manifest.name).toBe("hook-harness");
      expect(manifest.license).toBe("MIT");
      expect(manifest.version).toMatch(/^\d+\.\d+\.\d+/);
    }
    expect(codex.interface.displayName).toBe("hook-harness");
    expect(codex.interface.defaultPrompt.length).toBeGreaterThan(0);
  });

  it("registers the gh-polling hook in both Claude manifests", () => {
    const root = readJson(".claude-plugin/plugin.json");
    const claude = readJson("plugins/hook-harness/.claude-plugin/plugin.json");
    const file = readJson("plugins/hook-harness/hooks/hooks.json");
    const command = (hooks: Record<string, any>) => hooks.hooks.PreToolUse[0].hooks[0].command;

    // The nested plugin loads hooks/hooks.json by default; naming it again could register it twice.
    expect(claude.hooks).toBeUndefined();
    expect(file.hooks.PreToolUse[0].matcher).toBe("Bash");
    expect(command(file)).toBe('node "${CLAUDE_PLUGIN_ROOT}/hooks/block-gh-polling.ts"');
    expect(command({ hooks: root.hooks })).toBe(
      'node "${CLAUDE_PLUGIN_ROOT}/plugins/hook-harness/hooks/block-gh-polling.ts"',
    );
  });

  it("points both hook commands at a script that exists under their plugin root", () => {
    const root = readJson(".claude-plugin/plugin.json");
    const file = readJson("plugins/hook-harness/hooks/hooks.json");
    const cases = [
      { hooks: root.hooks, pluginRoot: "" },
      { hooks: file.hooks, pluginRoot: "plugins/hook-harness" },
    ];

    for (const { hooks, pluginRoot } of cases) {
      const command: string = hooks.PreToolUse[0].hooks[0].command;
      const script = /\$\{CLAUDE_PLUGIN_ROOT\}\/([^"]+)/.exec(command)![1]!;
      expect(existsSync(new URL(`${pluginRoot}/${script}`.replace(/^\//, ""), rootUrl))).toBe(true);
    }
  });

  it("points the open-format marketplace at the npm package", () => {
    const npm = readJson("marketplace.json");

    expect(npm).toEqual(
      expect.objectContaining({ source: { source: "npm", package: "hook-harness" } }),
    );
  });
});

describe("skill", () => {
  const text = readFileSync(
    new URL("plugins/hook-harness/skills/hook-harness/SKILL.md", rootUrl),
    "utf8",
  );
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  const frontmatter = Object.fromEntries(
    (match?.[1] ?? "").split("\n").map((line) => {
      const i = line.indexOf(":");
      return [line.slice(0, i), line.slice(i + 1).trim()];
    }),
  );

  it("has parseable frontmatter with a name and description", () => {
    expect(match).not.toBeNull();
    expect(frontmatter.name).toBe("hook-harness");
    expect(frontmatter.description?.length).toBeGreaterThan(20);
    expect(frontmatter["allowed-tools"]).toContain("mcp__plugin_hook-harness_hook-harness");
  });

  it("contains every filter example as valid JSON", () => {
    const blocks = [...text.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1]!);
    expect(blocks.length).toBeGreaterThanOrEqual(4);
    for (const block of blocks) expect(() => JSON.parse(block)).not.toThrow();
  });
});
