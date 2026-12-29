/**
 * `intake.ts` — validate, symbolicate and persist an incoming batch of client crash reports.
 *
 * This is the whole body of the `POST /api/client-error` handler, kept out of `index.ts` so it
 * can be unit-tested against an `InMemoryWorldStore` without standing up an HTTP server.
 *
 * **Everything here treats the body as hostile.** The endpoint is unauthenticated by design
 * (see `CLIENT_ERROR_PATH`'s doc for why), so this module never trusts a field's type, length
 * or presence — it re-derives all three. The threat that actually matters is not a forged
 * crash report (they cost nothing and mislead only us); it's an unbounded write to the box's
 * disk, which is why the caps are enforced here rather than assumed from the client.
 */
import {
  CLIENT_ERROR_BATCH_CAP,
  CLIENT_ERROR_FIELD_CAP,
  type ClientErrorBatch,
  type ClientErrorReport,
  type ClientErrorSource,
} from "@lancer-vtt/shared";
import type { WorldStore, ClientErrorRecord } from "../world/store";
import { symbolicateStack } from "./symbolicate";

const SOURCES: readonly ClientErrorSource[] = ["window.onerror", "unhandledrejection", "react"];

/** Clamp an untrusted value to a bounded string, or drop it if it isn't one. */
function str(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  return trimmed.length > CLIENT_ERROR_FIELD_CAP ? trimmed.slice(0, CLIENT_ERROR_FIELD_CAP) : trimmed;
}

/**
 * Normalize one untrusted report, or reject it.
 *
 * A report with no usable `message` is dropped rather than stored as `"unknown"` — a log full
 * of contentless entries is worse than a shorter honest one, and the client already refuses to
 * queue one (`captureError` always synthesizes a message).
 */
export function normalizeReport(raw: unknown, now: number): ClientErrorReport | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  const message = str(r.message);
  if (message === undefined) return undefined;
  const source = SOURCES.includes(r.source as ClientErrorSource) ? (r.source as ClientErrorSource) : "window.onerror";
  // A client clock can be wrong or forged; an out-of-range stamp would sort the log into
  // nonsense. Anything not a finite number in a sane window falls back to server time.
  const claimed = typeof r.capturedAt === "number" && Number.isFinite(r.capturedAt) ? r.capturedAt : undefined;
  const capturedAt = claimed !== undefined && claimed > 0 && claimed < now + 86_400_000 ? claimed : now;
  return {
    capturedAt,
    source,
    message,
    stack: str(r.stack),
    url: str(r.url),
    userAgent: str(r.userAgent),
    slotId: str(r.slotId),
    componentStack: str(r.componentStack),
  };
}

/** Pull the normalized, capped report list out of an untrusted body. */
export function normalizeBatch(body: unknown, now: number): ClientErrorReport[] {
  if (typeof body !== "object" || body === null) return [];
  const reports = (body as ClientErrorBatch).reports;
  if (!Array.isArray(reports)) return [];
  const out: ClientErrorReport[] = [];
  for (const raw of reports.slice(0, CLIENT_ERROR_BATCH_CAP)) {
    const report = normalizeReport(raw, now);
    if (report !== undefined) out.push(report);
  }
  return out;
}

/** Parse the deployed `RELEASE` stamp's `sha=` line. Absent in dev, which is fine. */
export async function readRelease(moduleDir: string): Promise<string | undefined> {
  try {
    const file = Bun.file(`${moduleDir}/RELEASE`);
    if (!(await file.exists())) return undefined;
    for (const line of (await file.text()).split("\n")) {
      if (line.startsWith("sha=")) return line.slice(4).trim() || undefined;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export type IntakeDeps = {
  store: WorldStore;
  /** Where to look for `<dir>/assets/*.js.map` — `candidateDistDirs(import.meta.dir)`. */
  distDirs: string[];
  /** The running release sha, when known. */
  release?: string;
  /** Injectable clock, so tests get deterministic `receivedAt`. */
  now?: () => number;
  /**
   * Called once per stored record — the server's console/`journalctl` echo. Injected rather
   * than called directly so the unit tests don't spray crash lines through the test output.
   */
  onRecord?: (record: ClientErrorRecord) => void;
};

/**
 * Accept one batch: normalize → symbolicate → append. Returns how many records were stored.
 *
 * **A failure to store one report never fails the batch.** The client discards its queue on
 * any 2xx, so throwing here would lose the *other* reports in the batch too — and this whole
 * subsystem exists to preserve evidence, not to be transactional about it.
 */
export async function acceptClientErrors(body: unknown, deps: IntakeDeps): Promise<number> {
  const now = deps.now ?? Date.now;
  const receivedAt = now();
  const reports = normalizeBatch(body, receivedAt);
  let stored = 0;
  for (const report of reports) {
    const frames = report.stack === undefined ? undefined : await symbolicateStack(report.stack, deps.distDirs);
    const record: ClientErrorRecord = { ...report, receivedAt, release: deps.release, frames };
    try {
      await deps.store.appendClientError(record);
      stored += 1;
      deps.onRecord?.(record);
    } catch {
      continue;
    }
  }
  return stored;
}

/**
 * One-line console rendering of an accepted report, so a crash is visible in `journalctl`
 * without anyone opening the world folder. Deliberately the *symbolicated* top frame — the
 * minified one would be noise in a log nobody greps by bundle offset.
 */
export function describeRecord(record: ClientErrorRecord): string {
  const top = record.frames?.find((f) => f.source !== undefined);
  const where = top?.source === undefined ? "" : ` at ${top.source}:${top.sourceLine ?? "?"}`;
  const who = record.slotId === undefined ? "anonymous" : record.slotId;
  return `client error [${record.source}] from ${who}: ${record.message}${where}`;
}
