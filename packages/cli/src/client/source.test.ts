import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { NotLoggedInError } from "./errors.ts";
import { resolveSource } from "./source.ts";

const empty = async (): Promise<NodeJS.ProcessEnv> => ({
  HOOK_HARNESS_CONFIG_DIR: await mkdtemp(join(tmpdir(), "hh-source-")),
});

describe("resolveSource", () => {
  it("prefers a local serve, with or without a token", async () => {
    const env = {
      ...(await empty()),
      HOOK_HARNESS_SOURCE: "http://127.0.0.1:7391",
      HOOK_HARNESS_URL: "https://relay.example",
      HOOK_HARNESS_TOKEN: "hh_t",
    };
    expect(await resolveSource(env)).toEqual({
      kind: "serve",
      url: env.HOOK_HARNESS_SOURCE,
      token: "",
    });
    const withToken = { ...env, HOOK_HARNESS_SOURCE_TOKEN: "s3cret" };
    expect(await resolveSource(withToken)).toMatchObject({ kind: "serve", token: "s3cret" });
  });

  it("falls back to the relay: env over the saved login", async () => {
    const env = await empty();
    await writeFile(
      join(env.HOOK_HARNESS_CONFIG_DIR!, "client.json"),
      JSON.stringify({ url: "https://saved.example", token: "hh_saved" }),
    );
    expect(await resolveSource(env)).toEqual({
      kind: "relay",
      url: "https://saved.example",
      token: "hh_saved",
    });
    const over = { ...env, HOOK_HARNESS_TOKEN: "hh_env" };
    expect(await resolveSource(over)).toMatchObject({ kind: "relay", token: "hh_env" });
  });

  it("throws NotLoggedInError naming every way to set a source up", async () => {
    const failure = await resolveSource(await empty()).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(NotLoggedInError);
    expect((failure as Error).message).toMatch(
      /HOOK_HARNESS_SOURCE.*hook-harness login.*HOOK_HARNESS_URL and HOOK_HARNESS_TOKEN/,
    );
  });

  it("refuses a URL that would send a token in cleartext", async () => {
    const env = await empty();
    const relay = { ...env, HOOK_HARNESS_URL: "http://relay.example", HOOK_HARNESS_TOKEN: "t" };
    await expect(resolveSource(relay)).rejects.toBeInstanceOf(TypeError);
    const serve = { ...env, HOOK_HARNESS_SOURCE: "http://serve.example" };
    expect(await resolveSource(serve)).toMatchObject({ kind: "serve" });
    const secured = { ...serve, HOOK_HARNESS_SOURCE_TOKEN: "t" };
    await expect(resolveSource(secured)).rejects.toBeInstanceOf(TypeError);
    const ftp = { ...env, HOOK_HARNESS_SOURCE: "ftp://serve.example" };
    await expect(resolveSource(ftp)).rejects.toThrow("use an http(s) URL");
  });
});
