/**
 * The `lvtt world <verb>` command family — READ-ONLY diagnostics over REST about the world's
 * own content load, as opposed to the game state inside it.
 *
 * ── WHY THIS FAMILY EXISTS ──
 *
 * `sidecars` answers "what actually loaded, and what got skipped" for the world's sidecar
 * overlay packs. Before `decisions/0135`'s 2026-09-03 amendment there was nothing to ask: one
 * overlay entry whose id no loaded pack provided threw pack-level and dropped the WHOLE
 * sidecar, so the only observable states were "all of it" and "none of it". Per-entry skip
 * makes partial load the normal case — a world without the purchased NPC `.lcp` boots with
 * 146 of 184 entries and thirty-eight `npcf_*` ids skipped — and that partial state needs a
 * surface you can read. This is it.
 *
 * **The served `manifest.json` is NOT that surface and must not be used as one.** It lists
 * every entry the pack declares, including the ones the server skipped, so it says 184 in a
 * world where 146 loaded. The proofs read this verb's `--json` instead
 * (`cli/proofs/sidecar-unresolvable-skip.test.ts`, `cli/proofs/prove-npc-features.test.ts` §7a-pre).
 *
 * ── EXIT CODE IS NOT THE VERDICT HERE ──
 *
 * Unlike `lvtt overlay validate` — which is a pre-ship gate and exits 1 on any unresolvable id
 * (`decisions/0135` amendment D7: strict at authoring, tolerant at boot, because "a world is
 * not a pack") — this verb exits 0 on any successful read, however many entries were skipped.
 * It reports a state; it does not judge it. A proof that wants a verdict asserts on the JSON.
 * Non-zero here means the read itself failed: usage (2), transport (3), or a server that
 * answered but not with a load report (1).
 *
 * Exit codes are the house contract: 0 ok, 1 op failed, 2 usage, 3 transport.
 */
import {
  errorMessage,
  httpOriginOf,
  parseUrl,
  WORLD_SIDECARS_PATH,
  type WorldSidecarLoadEntry,
  type WorldSidecarLoadReport,
  type WorldSidecarsResponse,
} from "@lancer-vtt/shared";
import { optionValue, type ParsedArgs } from "./args";
import { EXIT, makeReporter, type Reporter } from "./report";
import { resolveServerUrl } from "./game-session";

export const WORLD_HELP = `lvtt world — read-only diagnostics about the world's own content load

  world sidecars [--json]              What loaded from the world's sidecar packs, and what was skipped

Reports the server's boot-time sidecar load: per pack, how many overlay entries were accepted,
which were skipped because no loaded pack provides their id (unresolvable), and which failed the
schema gate (rejected). Sidecars that failed to load at all (a bad manifest, a stray file) are
listed as dropped.

An unresolvable entry is skipped BY ITSELF and the rest of the pack still loads, so a world
missing a purchased .lcp boots with that content absent rather than blank. This verb is how you
see that. The served manifest.json is not — it counts entries the pack declares, not entries
that loaded.

  --json        Machine-readable output (the load report verbatim).

Exits 0 on any successful read, whatever the counts — it reports a state, it does not judge one.
For a pass/fail gate on whether a pack is safe to ship, use \`lvtt overlay validate\` instead,
which is strict by design.

Requires a server (--server, env LVTT_SERVER). No host key — the sidecar channel is public, the
same content every player's browser already fetches.`;

type WorldCtx = {
  /** The server URL, for the human header. */
  source: string;
  /** The boot-time load report, fetched over REST. */
  load: WorldSidecarLoadReport;
  /** The shared reporter bound to (`json`, "world"). */
  r: Reporter;
}

type WorldHandler = (parsed: ParsedArgs, ctx: WorldCtx) => number;

/**
 * The total entry count a sidecar DECLARED: everything that loaded plus both per-entry skip
 * buckets. Derived rather than read off the manifest on purpose — the manifest is the surface
 * this verb exists to replace, and re-reading it here would reintroduce exactly the drift the
 * verb is meant to expose.
 */
function declaredTotal(entry: WorldSidecarLoadEntry): number {
  return entry.accepted + entry.rejected.length + entry.unresolvable.length;
}

/**
 * One sidecar's summary line, word-for-word the same sentence the server logs at boot
 * (`world/rooms.ts`) so a GM comparing a boot log against this verb sees one claim, not two
 * phrasings of one claim.
 */
function summaryLine(entry: WorldSidecarLoadEntry): string {
  return (
    `${entry.name}: ${entry.accepted} of ${declaredTotal(entry)} entries accepted ` +
    `(${entry.unresolvable.length} unresolvable, ${entry.rejected.length} schema-rejected)`
  );
}

/**
 * Render the whole report as terminal lines. Pure and exported so the formatter is unit-tested
 * over a fixture report with no server in the loop — the shape of the output is a thing humans
 * read at 2am mid-session, so it is worth pinning independently of the transport.
 */
export function formatLoadReport(load: WorldSidecarLoadReport, source: string): string[] {
  const lines: string[] = [`world sidecars — ${source}`];
  if (load.sidecars.length === 0 && load.dropped.length === 0) {
    lines.push("  (this world holds no sidecar packs)");
    return lines;
  }
  for (const entry of load.sidecars) {
    lines.push(`  ${summaryLine(entry)}`);
    for (const miss of entry.unresolvable) lines.push(`    unresolvable  ${miss.id} — ${miss.reason}`);
    for (const miss of entry.rejected) lines.push(`    rejected      ${miss.id} — ${miss.reason}`);
  }
  for (const drop of load.dropped) {
    lines.push(`  ${drop.name}: DROPPED — ${drop.reason}`);
  }
  lines.push(`  total accepted: ${load.acceptedEntryCount}`);
  return lines;
}

// ── verbs ──────────────────────────────────────────────────────────────────────

const vSidecars: WorldHandler = (_parsed, ctx) => {
  ctx.r.out(
    () => {
      for (const line of formatLoadReport(ctx.load, ctx.source)) console.log(line);
    },
    ctx.load,
  );
  return EXIT.ok;
};

/** Map of world verb → handler. Exported for help/listing (`help.test.ts` pins it against `WORLD_HELP`). */
export const WORLD_VERBS = {
  sidecars: vSidecars,
} as const;

/**
 * Fetch the world's sidecar load report over REST. The family's server knob accepts either a
 * `ws://`/`wss://` URL (mirroring `lvtt game`'s convention) or a plain `http://`/`https://`
 * one; either way this is the only network call the family makes.
 *
 * A server that answers without a `load` field is reported as a named failure rather than
 * being allowed to surface as a `TypeError` on `undefined`: that is precisely what a
 * deployment predating this field looks like from the client side, and "this server predates
 * the sidecar load report" is an answer a GM can act on, where a stack trace is not.
 */
async function fetchLoadReport(serverUrl: string): Promise<WorldSidecarLoadReport> {
  const response = await fetch(`${httpOriginOf(serverUrl)}${WORLD_SIDECARS_PATH}`);
  if (!response.ok) throw new Error(`the server returned ${response.status} for ${WORLD_SIDECARS_PATH}`);
  const body = (await response.json()) as Partial<WorldSidecarsResponse>;
  if (body.load === undefined) {
    throw new Error(
      `${WORLD_SIDECARS_PATH} answered without a "load" report — this server predates ` +
        `the per-entry sidecar load report (decisions/0135's 2026-09-03 amendment); redeploy it`,
    );
  }
  return body.load;
}

/**
 * Dispatch `lvtt world <verb> ...`. The verb is validated **before** any network call is made
 * (a typo shouldn't cost a request), then the report is fetched over REST and handed to the
 * handler.
 */
export async function runWorld(
  parsed: ParsedArgs,
  json: boolean,
  env: Record<string, string | undefined>,
): Promise<number> {
  const r = makeReporter(json, "world");

  const verb = parsed.positionals[1];
  if (verb === undefined) return r.fail("world needs a verb — run `lvtt world --help`", EXIT.usage);
  const handler = WORLD_VERBS[verb as keyof typeof WORLD_VERBS] as WorldHandler | undefined;
  if (!handler) return r.fail(`unknown world verb "${verb}" — run \`lvtt world --help\``, EXIT.usage);

  const flag = optionValue(parsed, "server");
  if (flag === undefined && env.LVTT_SERVER === undefined && env.LVTT_URL === undefined) {
    return r.fail("world needs a server — pass --server <url> or set LVTT_SERVER", EXIT.usage);
  }
  const serverUrl = resolveServerUrl(flag, env);
  // Same guard `errors ls` carries, for the same measured reason: an unnormalizable
  // `LVTT_SERVER` (`10.0.0.5:3001`, `localhost:3001`) otherwise reaches `httpOriginOf` and
  // surfaces as an uncaught TypeError or a literal `could not reach null`.
  const parsedServer = parseUrl(serverUrl);
  if (!parsedServer.ok) {
    return r.fail(`world ${verb}: \`${serverUrl}\` is not a usable server URL — ${parsedServer.error}`, EXIT.usage);
  }

  try {
    const load = await fetchLoadReport(serverUrl);
    return handler(parsed, { source: serverUrl, load, r });
  } catch (err) {
    if (err instanceof TypeError) return r.fail(`could not reach ${serverUrl} — ${err.message}`, EXIT.transport);
    return r.fail(errorMessage(err), EXIT.failed);
  }
}
