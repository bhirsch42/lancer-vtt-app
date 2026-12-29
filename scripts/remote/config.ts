// Remote test boxes: the Mac-side config and the mode it resolves to. The how-to is
// `TESTING-REMOTE.md` at the repo root; `./route.ts` holds the decision table.
//
// CONFIG: `~/.config/lancer-vtt/remote.json` (`LVTT_REMOTE_CONFIG` overrides the path), shaped
// `{ mode, host, root, env }`. It lives outside the repo for the same reason the queue state does:
// every worktree runs this file at its own commit, and the code repo names no hosts.
//
// MODE: `LVTT_REMOTE` over the file's `mode` over `local-only`. With neither set nothing here
// prints or touches the network, so a box with no config runs exactly as before.
//
// SSH: `LVTT_REMOTE_SSH` replaces the `ssh` command (whitespace-split). The tests point it at a
// shim that runs the command locally, in a temp "home".
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { err, ok, parseJson, type Result, unwrap } from "../../shared/src/result";

export const MODES = ["local-only", "local-first", "remote-first", "remote-only"] as const;
export type Mode = (typeof MODES)[number];

export type RemoteConfig = {
  mode?: Mode;
  /** An ssh destination: a `~/.ssh/config` alias or `user@host`. */
  host?: string;
  /** The runner's directory on the box, absolute or relative to the remote home. */
  root?: string;
  /** Box-specific env for every remote run, e.g. `PLAYWRIGHT_CHROME`, `E2E_CHROME_ARGS`. */
  env?: Record<string, string>;
};

export type Env = Record<string, string | undefined>;

export const DEFAULT_ROOT = "lvtt-runner";

export function configPath(env: Env = process.env): string {
  return env.LVTT_REMOTE_CONFIG ?? join(homedir(), ".config/lancer-vtt/remote.json");
}

/** The config file's contents; `{}` when there is no file. */
export function loadConfig(env: Env = process.env): Result<RemoteConfig> {
  const path = configPath(env);
  if (!existsSync(path)) return ok({});
  const parsed = parseJson<RemoteConfig>(readFileSync(path, "utf8"));
  return parsed.ok ? parsed : err(`${path}: ${parsed.error}`);
}

/** Merge `patch` into the config file, creating it. */
export function writeConfig(patch: RemoteConfig, env: Env = process.env): RemoteConfig {
  const path = configPath(env);
  const next = { ...unwrap(loadConfig(env)), ...patch };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(`${path}.tmp`, path);
  return next;
}

export function isMode(value: string): value is Mode {
  return (MODES as readonly string[]).includes(value);
}

export type ResolvedMode = { mode: Mode; source: "LVTT_REMOTE" | "config" | "default" };

/** The mode in force and where it came from; an unknown mode name is an error. */
export function resolveMode(env: Env, config: RemoteConfig): Result<ResolvedMode> {
  const fromEnv = env.LVTT_REMOTE;
  if (fromEnv) {
    return isMode(fromEnv) ? ok({ mode: fromEnv, source: "LVTT_REMOTE" }) : err(`unknown mode "${fromEnv}" in LVTT_REMOTE; one of ${MODES.join(", ")}`);
  }
  if (config.mode) {
    return isMode(config.mode) ? ok({ mode: config.mode, source: "config" }) : err(`unknown mode "${config.mode}" in ${configPath(env)}; one of ${MODES.join(", ")}`);
  }
  return ok({ mode: "local-only", source: "default" });
}

/** The config file and the mode it resolves to, in one step. */
export function loadMode(env: Env = process.env): Result<{ config: RemoteConfig } & ResolvedMode> {
  const config = loadConfig(env);
  if (!config.ok) return config;
  const mode = resolveMode(env, config.value);
  return mode.ok ? ok({ config: config.value, ...mode.value }) : mode;
}

/** The runner root as the remote shell sees it: `~/x` and `x` both mean `$HOME/x`. */
export function remoteRoot(config: RemoteConfig): string {
  return (config.root ?? DEFAULT_ROOT).replace(/^~\//, "");
}

/** Single-quote for a POSIX shell. */
export function shq(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * The ssh argv prefix (everything before the destination). BatchMode so a missing key fails
 * instead of prompting; the keepalives turn a dead link into exit 255 within a minute.
 */
export function sshCommand(env: Env = process.env, connectTimeoutS = 5): string[] {
  const base = (env.LVTT_REMOTE_SSH ?? "ssh").split(/\s+/).filter(Boolean);
  return [...base, "-o", "BatchMode=yes", "-o", `ConnectTimeout=${connectTimeoutS}`, "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=4"];
}

/** The env a remote run gets from the Mac: an allowlist, never the whole environment. */
export function forwardedEnv(env: Env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    const e2e = key.startsWith("E2E_") && key !== "E2E_SHOT_DIR" && key !== "E2E_TIMING_JSON";
    // LVTT_QUEUE_HELD would make the remote run skip its own queue; LVTT_REMOTE would recurse.
    const lvtt = key.startsWith("LVTT_") && !key.startsWith("LVTT_QUEUE") && !key.startsWith("LVTT_REMOTE");
    // Kept so `bun test` stays as quiet over there as it is here.
    const agent = key === "CLAUDECODE" || key === "AI_AGENT";
    if (e2e || lvtt || agent) out[key] = value;
  }
  return out;
}

/** The summary line a runner prints when it ran on a remote box (`LVTT_RAN_ON` is set there). */
export function ranOnLine(env: Env = process.env): string[] {
  return env.LVTT_RAN_ON ? [` RAN ON: ${env.LVTT_RAN_ON}`] : [];
}
