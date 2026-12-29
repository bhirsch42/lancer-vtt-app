/**
 * Guard: the e2e runner's process-group teardown (`../../scripts/e2e-reap.ts`) actually kills a
 * flow's descendants — the stand-in for a Playwright Chrome tree — both when the flow's own process
 * has already died and when the runner is killed mid-flow. Real processes, no browser: a `sleep`
 * grandchild plays Chrome, and the assertion is that its pid is gone afterwards.
 *
 * Plain `.test.ts` in `frontend/e2e/` for the same reason as `expectedRed.pin.test.ts`: it runs in
 * the ordinary `bun run test` shard, never the browser tier.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { killGroup, spawnInGroup } from "../../scripts/e2e-reap";

const REAP_MODULE = resolve(import.meta.dir, "../../scripts/e2e-reap.ts");

// A "flow" that forks a long-lived grandchild (stdio detached so it can't pin our pipe), prints its
// pid, then either exits at once (a flow that died, leaving Chrome behind) or waits on it.
const flowScript = (leaderExits: boolean) =>
  `sleep 60 </dev/null >/dev/null 2>&1 & echo $!; ${leaderExits ? "exit 0" : "wait"}`;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function waitDead(pid: number, ms = 3000): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (!alive(pid)) return true;
    await Bun.sleep(25);
  }
  return !alive(pid);
}

async function readLine(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (!text.includes("\n")) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  reader.releaseLock();
  return (text.split("\n")[0] ?? "").trim();
}

const strays: number[] = [];
const tmpDirs: string[] = [];
afterEach(() => {
  for (const pid of strays.splice(0)) if (alive(pid)) process.kill(pid, "SIGKILL");
  for (const dir of tmpDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("e2e runner process-group reaping", () => {
  test("killGroup reaps a grandchild that outlived its flow process", async () => {
    const flow = spawnInGroup(["sh", "-c", flowScript(true)]);
    const grandchild = Number(await readLine(flow.stdout));
    strays.push(grandchild);
    expect(await flow.exited).toBe(0);
    expect(alive(grandchild)).toBe(true); // the orphan the runner used to leave behind

    expect(killGroup(flow.pid)).toBe(true);
    expect(await waitDead(grandchild)).toBe(true);
    expect(killGroup(flow.pid)).toBe(false); // group now empty: ESRCH, not a throw
  });

  test("SIGTERM to the runner kills the in-flight flow's whole group", async () => {
    const dir = mkdtempSync(join(tmpdir(), "e2e-reap-"));
    tmpDirs.push(dir);
    const runnerPath = join(dir, "runner.ts");
    // A minimal runner: install the reaper, start one flow, hand the grandchild pid up, then wait.
    writeFileSync(
      runnerPath,
      `import { installReaper, spawnInGroup } from ${JSON.stringify(REAP_MODULE)};
const reaper = installReaper();
const flow = spawnInGroup(["sh", "-c", ${JSON.stringify(flowScript(false))}]);
reaper.track(flow.pid);
const reader = flow.stdout.getReader();
const { value } = await reader.read();
process.stdout.write(new TextDecoder().decode(value));
await flow.exited;
`,
    );
    const runner = Bun.spawn(["bun", runnerPath], { stdout: "pipe", stderr: "ignore" });
    const grandchild = Number(await readLine(runner.stdout));
    strays.push(grandchild);
    expect(alive(grandchild)).toBe(true);

    runner.kill("SIGTERM");
    expect(await runner.exited).toBe(143);
    expect(await waitDead(grandchild)).toBe(true);
  });
});
