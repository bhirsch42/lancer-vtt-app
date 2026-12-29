/**
 * The `lvtt codex <verb>` command family — a read-only headless browser over the
 * **campaign codex**: the people, places, factions and ships the campaign has authored.
 *
 * ── ONE PAYLOAD, NO STATE ──
 *
 * The codex is a plain read-only browser over whatever is in `<world>/codex.json` — one
 * audience, one payload, served whole. There is no reveal state, no per-viewer
 * projection, and nothing here mutates anything. `list`/`show` are the whole family: a
 * single REST read (`GET /api/world/codex`) formatted for a terminal. Issuing a new
 * record to the table is an edit to the served file (`codex/README.md`'s two-file
 * convention, made from the CLI with agent assistance), not a runtime command — V1
 * deliberately builds no edit verbs here.
 *
 * ── REF RESOLUTION ──
 *
 * `<ref>` resolves like every other GM-named row set (`resolveSavedRuling`): exact id
 * first, then a unique case-insensitive substring of the name or an alias, ambiguity is
 * an error.
 *
 * Exit codes are the house contract: 0 ok, 1 op failed, 2 usage, 3 transport.
 */
import type { CodexContent, CodexEntry } from "@lancer-vtt/domain";
import { codexIndex } from "@lancer-vtt/domain";
import { errorMessage, WORLD_CODEX_PATH } from "@lancer-vtt/shared";
import { optionValue, type ParsedArgs } from "./args";
import { resolveByRef } from "./argHelpers";
import { EXIT, makeReporter, type Reporter } from "./report";
import { resolveServerUrl } from "./game-session";

type CodexCtx = {
  json: boolean;
  /** The server URL, for the `list` header. */
  source: string;
  /** The authored codex content, fetched over REST. */
  codex: CodexContent;
  /** The shared reporter bound to (`json`, "codex"). */
  r: Reporter;
}

type CodexHandler = (parsed: ParsedArgs, ctx: CodexCtx) => number;

/**
 * Fetch the world's authored codex content over REST. The family's server knob accepts
 * either a `ws://`/`wss://` URL (mirroring `lvtt game`'s convention) or a plain
 * `http://`/`https://` one; either way this is the only network call the family makes.
 */
export async function fetchCodex(serverUrl: string): Promise<CodexContent> {
  const httpUrl = new URL(serverUrl);
  if (httpUrl.protocol === "ws:") httpUrl.protocol = "http:";
  if (httpUrl.protocol === "wss:") httpUrl.protocol = "https:";
  const response = await fetch(`${httpUrl.origin}${WORLD_CODEX_PATH}`);
  if (!response.ok) throw new Error(`the server returned ${response.status} for ${WORLD_CODEX_PATH}`);
  return (await response.json()) as CodexContent;
}

/**
 * Resolve an entry `<ref>` by exact id, then by a unique case-insensitive substring of the
 * name or any alias. Ambiguity is an error, matching `resolveSavedRuling`'s posture and for
 * the same reason: the codex holds a few dozen GM-named rows, so guessing between two
 * matches is worse than making the GM name one. Returns the entry, or the failure line.
 */
export function resolveCodexEntry(codex: CodexContent, ref: string): CodexEntry | { error: string } {
  const index = codexIndex(codex);
  const res = resolveByRef<CodexEntry>(ref, {
    byId: (id) => index.get(id),
    candidates: () => codex.entries,
    fields: (e) => [e.name, ...e.aliases],
    idOf: (e) => e.id,
    onAmbiguous: "error",
  });
  if (res === undefined) return { error: `no codex entry matching "${ref}"` };
  if ("ambiguous" in res) return { error: `"${ref}" is ambiguous (${res.ambiguous.join(", ")})` };
  return res.match;
}

function resolveEntry(args: { ctx: CodexCtx; ref: string; verb: string }): CodexEntry | null {
  const { ctx, ref, verb } = args;
  const res = resolveCodexEntry(ctx.codex, ref);
  if ("error" in res) {
    ctx.r.fail(`${verb}: ${res.error}`, EXIT.failed);
    return null;
  }
  return res;
}

/** The entry ref every verb but `list` takes as its first operand (`positionals[2]`). */
function entryRef(parsed: ParsedArgs, ctx: CodexCtx, verb: string): string | null {
  const ref = parsed.positionals[2];
  if (ref === undefined) {
    ctx.r.fail(`${verb} needs an <entry-ref> (an entry id, or part of its name) — run \`lvtt codex --help\``, EXIT.usage);
    return null;
  }
  return ref;
}

/** One entry as a scannable line — id, kind, fact count, name, and the pilot a lancer's file names. */
function entrySummary(entry: CodexEntry): string {
  const lancer = entry.pilot === undefined ? "" : `\tlancer ${entry.pilot}`;
  return `${entry.id}\t${entry.kind}\t${entry.facts.length} fact(s)\t${entry.name}${lancer}`;
}

// ── verbs ──────────────────────────────────────────────────────────────────────

const vList: CodexHandler = (_parsed, ctx) => {
  const entries = ctx.codex.entries;
  ctx.r.out(
    () => {
      console.log(`codex entries (${entries.length}) — ${ctx.source}`);
      for (const entry of entries) console.log(`  ${entrySummary(entry)}`);
    },
    {
      ok: true,
      source: ctx.source,
      entries: entries.map((entry) => ({
        id: entry.id,
        kind: entry.kind,
        name: entry.name,
        ...(entry.pilot !== undefined ? { pilot: entry.pilot } : {}),
        factCount: entry.facts.length,
      })),
    },
  );
  return EXIT.ok;
};

const vShow: CodexHandler = (parsed, ctx) => {
  const ref = entryRef(parsed, ctx, "show");
  if (ref === null) return EXIT.usage;
  const entry = resolveEntry({ ctx, ref, verb: "show" });
  if (entry === null) return EXIT.failed;
  ctx.r.out(
    () => {
      console.log(`${entry.id}\t${entry.kind}`);
      console.log(`  name:    ${entry.name}`);
      console.log(`  aliases: ${entry.aliases.length > 0 ? entry.aliases.join(", ") : "—"}`);
      // The three optional header fields ROLODEX.reg's list/card render. Printed even when
      // absent, unlike `chart` below: a blank here is the GM's answer to "why is this row's
      // sub-line missing / why does it chip as ???", which an omitted line doesn't give.
      console.log(`  role:    ${entry.role ?? "—"}`);
      console.log(`  affil:   ${entry.affiliation ?? "—"}`);
      console.log(`  located: ${entry.location ?? "—"}`);
      // A lancer's file names its roster pilot (`decisions/0205`); every other entry has none.
      if (entry.pilot !== undefined) console.log(`  pilot:   ${entry.pilot}`);
      console.log(`  links:   ${entry.links.length > 0 ? entry.links.join(", ") : "—"}`);
      if (entry.chart !== undefined) console.log(`  chart:   x=${entry.chart.x} y=${entry.chart.y}`);
      console.log(`  facts (${entry.facts.length}):`);
      for (const fact of entry.facts) console.log(`    ${fact.id}\t${fact.text}`);
    },
    { ok: true, entry },
  );
  return EXIT.ok;
};

/** Map of codex verb → handler. Exported for help/listing (`help.test.ts` pins it against `CODEX_HELP`). */
export const CODEX_VERBS = {
  list: vList,
  show: vShow,
} as const;

/**
 * Dispatch `lvtt codex <verb> ...`. The verb is validated **before** any network call is
 * made (a typo shouldn't cost a request), then the content is fetched over REST and
 * handed to the handler.
 */
export async function runCodex(
  parsed: ParsedArgs,
  json: boolean,
  env: Record<string, string | undefined>,
): Promise<number> {
  const r = makeReporter(json, "codex");

  const verb = parsed.positionals[1];
  if (verb === undefined) return r.fail("codex needs a verb — run `lvtt codex --help`", EXIT.usage);
  const handler = CODEX_VERBS[verb as keyof typeof CODEX_VERBS] as CodexHandler | undefined;
  if (!handler) return r.fail(`unknown codex verb "${verb}" — run \`lvtt codex --help\``, EXIT.usage);

  const flag = optionValue(parsed, "server");
  if (flag === undefined && env.LVTT_SERVER === undefined && env.LVTT_URL === undefined) {
    return r.fail("codex needs a server — pass --server <url> or set LVTT_SERVER", EXIT.usage);
  }
  const serverUrl = resolveServerUrl(flag, env);

  try {
    const codex = await fetchCodex(serverUrl);
    const ctx: CodexCtx = { json, source: serverUrl, codex, r };
    return handler(parsed, ctx);
  } catch (err) {
    if (err instanceof TypeError) return r.fail(`could not reach ${serverUrl} — ${err.message}`, EXIT.transport);
    return r.fail(errorMessage(err), EXIT.failed);
  }
}
