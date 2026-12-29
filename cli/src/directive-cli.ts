/**
 * The `lvtt directive <verb>` command family — the GM→clients **directive emitter**, agent-drivable
 * so a GM can point an agent at a live game and fire a directive. Directives are a server-broadcast
 * concern, so this drives a **running server** over `/ws/game`, authenticating with the CLI's
 * resolved credential (`--as`/`--host-key`, `resolveCredential`) — directives are GM-only, so a
 * player credential is refused by name (`fireDirective`), never silently accepted.
 *
 * Two channels, surfaced as verbs:
 *  - **standing view-state** (`banner`, with an optional `--tone`) → a `game_set_view` directive,
 *    persisted + re-sent on reconnect;
 *  - **ephemeral FX** (`glitch`, plus a generic `fx <type>`) → a `game_fx` directive,
 *    fire-and-forget, never replayed.
 *
 * Targeting (`--target all` or `--target <slotId> [--target <slotId> …]`) routes to
 * every connected client or just the named slots.
 */
import { BANNER_TONES, errorMessage, parseJson, type DirectiveBanner, type DirectiveTarget, type GameLoginRequest } from "@lancer-vtt/shared";
import { hasFlag, optionValue, optionValues, type ParsedArgs } from "./args";
import { EXIT, makeReporter, type Reporter } from "./report";
import { dispatchVerbs } from "./verbRouter";
import {
  DirectiveSessionError,
  fireDirective,
  resolveGameUrl,
  type DirectiveDrive,
} from "./game-directive";
import { CredentialUsageError, resolveCredential } from "./wsRoundTrip";

type DirCtx = {
  json: boolean;
  url: string;
  credential: GameLoginRequest;
  /** The shared reporter bound to (`json`, "directive"). */
  r: Reporter;
}

/**
 * Resolve `--target`: `--target all` (or omitted → `all`) targets every connected
 * client; one or more `--target <slotId>` targets just those slots. `all` plus
 * specific ids is a usage error.
 */
function resolveTarget(ctx: DirCtx, parsed: ParsedArgs): DirectiveTarget | null {
  const values = optionValues(parsed, "target");
  if (values.length === 0) return "all";
  if (values.includes("all")) {
    if (values.length > 1) {
      ctx.r.fail("--target all cannot be combined with specific slot ids", EXIT.usage);
      return null;
    }
    return "all";
  }
  return { slotIds: values };
}

function targetLabel(target: DirectiveTarget): string {
  return target === "all" ? "all clients" : `slot(s) ${target.slotIds.join(", ")}`;
}

type DirHandler = (parsed: ParsedArgs, ctx: DirCtx) => Promise<number>;

async function fire(ctx: DirCtx, drive: DirectiveDrive): Promise<void> {
  await fireDirective({ url: ctx.url, credential: ctx.credential, drive });
}

// ── verbs ────────────────────────────────────────────────────────────────────

/** banner — pin a standing in-fiction banner (text | text+image, `--tone omninet|alert|narration`), or --clear it. */
const vBanner: DirHandler = async (parsed, ctx) => {
  const target = resolveTarget(ctx, parsed);
  if (target === null) return EXIT.usage;
  if (hasFlag(parsed, "clear")) {
    await fire(ctx, { type: "set_view", target, activeBanner: null });
    ctx.r.out(() => console.log(`cleared banner for ${targetLabel(target)}`), {
      ok: true,
      directive: "banner",
      target,
      cleared: true,
    });
    return EXIT.ok;
  }
  const text = optionValue(parsed, "text");
  if (text === undefined) return ctx.r.fail("banner requires --text <string> (or --clear)", EXIT.usage);
  const image = optionValue(parsed, "image");
  const toneArg = optionValue(parsed, "tone");
  const tone = BANNER_TONES.find((t) => t === toneArg);
  if (toneArg !== undefined && tone === undefined) {
    return ctx.r.fail(`--tone must be one of ${BANNER_TONES.join(", ")}`, EXIT.usage);
  }
  const banner: DirectiveBanner = { text, ...(image !== undefined ? { image } : {}), ...(tone !== undefined ? { tone } : {}) };
  await fire(ctx, { type: "set_view", target, activeBanner: banner });
  ctx.r.out(() => console.log(`banner for ${targetLabel(target)}: "${text}"${tone ? ` [${tone}]` : ""}${image ? ` (+image)` : ""}`), {
    ok: true,
    directive: "banner",
    target,
    banner,
  });
  return EXIT.ok;
};

/** glitch — fire a one-shot visual FX (ephemeral; never replayed). */
const vGlitch: DirHandler = async (parsed, ctx) => {
  const target = resolveTarget(ctx, parsed);
  if (target === null) return EXIT.usage;
  await fire(ctx, { type: "fx", target, directive: { type: "glitch" } });
  ctx.r.out(() => console.log(`fired glitch at ${targetLabel(target)}`), {
    ok: true,
    directive: "glitch",
    target,
  });
  return EXIT.ok;
};

/**
 * fx — fire a GENERIC ephemeral effect by name (`lvtt directive fx <type>`), with an
 * optional JSON `--payload`. The proof that a new effect needs NO protocol change:
 * register a handler on the client and fire it here by name.
 */
const vFx: DirHandler = async (parsed, ctx) => {
  const fxType = parsed.positionals[2];
  if (fxType === undefined) return ctx.r.fail("fx requires a type: `lvtt directive fx <type>`", EXIT.usage);
  const target = resolveTarget(ctx, parsed);
  if (target === null) return EXIT.usage;
  let payload: unknown;
  const raw = optionValue(parsed, "payload");
  if (raw !== undefined) {
    const parsedPayload = parseJson<unknown>(raw);
    if (!parsedPayload.ok) return ctx.r.fail("--payload must be valid JSON", EXIT.usage);
    payload = parsedPayload.value;
  }
  await fire(ctx, { type: "fx", target, directive: { type: fxType, payload } });
  ctx.r.out(() => console.log(`fired fx "${fxType}" at ${targetLabel(target)}`), {
    ok: true,
    directive: fxType,
    target,
    payload,
  });
  return EXIT.ok;
};

export const DIRECTIVE_VERBS = {
  banner: vBanner,
  glitch: vGlitch,
  fx: vFx,
} as const;

/**
 * Dispatch `lvtt directive <verb> ...`. Opens a throwaway `/ws/game` connection per
 * the verb (the ws-client kind), authenticated with the CLI's resolved credential,
 * fires one directive, reports.
 */
export async function runDirective(
  parsed: ParsedArgs,
  json: boolean,
  env: Record<string, string | undefined>,
): Promise<number> {
  const r = makeReporter(json, "directive");
  const url = resolveGameUrl(optionValue(parsed, "url"), env, optionValue(parsed, "server"));

  // ws-driven: the verb dispatch goes through the shared router; the try/catch
  // keeps the directive family's transport-error classification (a ws concern) and
  // maps a malformed --as/--host-key combination to EXIT.usage before anything
  // connects.
  try {
    const credential = resolveCredential(parsed, env);
    const ctx: DirCtx = { json, url, credential, r };
    return await dispatchVerbs<DirCtx>({
      parsed,
      ctx,
      r,
      subsystem: "directive",
      verbs: DIRECTIVE_VERBS as Record<string, DirHandler>,
    });
  } catch (err) {
    if (err instanceof CredentialUsageError) return r.fail(err.message, EXIT.usage);
    if (err instanceof DirectiveSessionError) {
      return r.fail(err.message, EXIT.transport);
    }
    return r.fail(errorMessage(err), EXIT.failed);
  }
}
