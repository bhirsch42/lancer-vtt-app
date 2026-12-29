/**
 * The CLI's websocket round-trip timeout (`projects/owed-rulings-2026-10-01.md` 1.1, ruling
 * `cli-ws-client` ^tld0): 15 s by default, overridable by `LVTT_TIMEOUT_MS` and a global
 * `--timeout <ms>`, never retried. The two override tests drive the real `main` against a
 * server that accepts the upgrade and never answers, so only the hard timeout can end the call.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { main } from "./main";
import { DEFAULT_TIMEOUT_MS, resolveTimeoutMs, setRoundTripTimeoutMs } from "./wsRoundTrip";

let server: ReturnType<typeof Bun.serve>;
let url = "";
let upgrades = 0;

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(req, srv) {
      upgrades += 1;
      if (srv.upgrade(req, { data: {} })) return undefined;
      return new Response("upgrade required", { status: 426 });
    },
    // Accept the socket and stay silent: no welcome, no close.
    websocket: { message() {} },
  });
  url = `ws://localhost:${server.port}/ws`;
});

afterAll(() => {
  server.stop(true);
  // `main` sets a process-wide timeout; later files in this shard drive round trips directly.
  setRoundTripTimeoutMs(DEFAULT_TIMEOUT_MS);
});

/** Run `lvtt status` against the silent server; returns the exit code, the stderr text, and the wall time. */
async function silentStatus(argv: string[], env: Record<string, string | undefined>): Promise<{ code: number; stderr: string; ms: number }> {
  const errors: string[] = [];
  const realError = console.error;
  console.error = (...args: unknown[]) => errors.push(args.map(String).join(" "));
  const start = performance.now();
  try {
    const code = await main(["status", "--url", url, ...argv], env);
    return { code, stderr: errors.join("\n"), ms: performance.now() - start };
  } finally {
    console.error = realError;
  }
}

test("the default round-trip timeout is 15 s", () => {
  expect(DEFAULT_TIMEOUT_MS).toBe(15_000);
  expect(resolveTimeoutMs(undefined, {})).toEqual({ ok: true, value: 15_000 });
});

test("--timeout bounds the round trip, and the expired command is not re-sent", async () => {
  const before = upgrades;
  const res = await silentStatus(["--timeout", "150"], {});
  expect(res.stderr).toContain("timed out after 150ms");
  expect(res.ms).toBeLessThan(2_000);
  expect(upgrades - before).toBe(1);
});

test("LVTT_TIMEOUT_MS bounds the round trip, and --timeout outranks it", async () => {
  const fromEnv = await silentStatus([], { LVTT_TIMEOUT_MS: "120" });
  expect(fromEnv.stderr).toContain("timed out after 120ms");
  const flagWins = await silentStatus(["--timeout", "90"], { LVTT_TIMEOUT_MS: "4000" });
  expect(flagWins.stderr).toContain("timed out after 90ms");
});

test("a timeout that isn't a positive number is a usage error", async () => {
  const bad = await silentStatus(["--timeout", "soon"], {});
  expect(bad.code).toBe(2);
  expect(bad.stderr).toContain('--timeout must be a positive number of milliseconds, got "soon"');
  expect(resolveTimeoutMs(undefined, { LVTT_TIMEOUT_MS: "0" }).ok).toBe(false);
});
