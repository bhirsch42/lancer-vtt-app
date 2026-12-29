/**
 * The `lvtt game <verb>` command family — drives the durable **Game** (slot admin,
 * room password, slot view-state) by constructing a `GameCommand` and applying it
 * through a {@link GameDriver} — the SAME `applyGame` reducer runs at the other end
 * whichever transport is in play.
 *
 * One transport (see {@link runGame}): the **ws-client** path — a thin client of a
 * running, authoritative server. The CLI authenticates as the GM over `/ws/game`,
 * sends the command, and awaits the broadcast; the server owns the truth **and hashes
 * the room password server-side** (the CLI runs no argon2). A `--server`/`LVTT_SERVER`
 * is required — there is no local-authority file mode.
 *
 * The verb logic is transport-agnostic: it builds a command and applies it through the
 * driver. Each handler returns an exit code and does its own output (human + `--json`):
 * 0 ok, 1 op failed, 2 usage, 3 transport.
 */
import type { GameCommand, SavedRuling, Slot, SlotRole, SlotViewState } from "@lancer-vtt/domain";
import { ATTACK_VERBS, NARRATIVE_SCENE, backdropReadout, describeTableScene, encounterScene, isAttackVerb, isBackdropEntry } from "@lancer-vtt/domain";
import { hasFlag, optionValue, type ParsedArgs } from "./args";
import { EXIT, makeReporter, type Reporter } from "./report";
import { need, needEnum, resolveByRef } from "./argHelpers";
import {
  SLOT_ROLES,
  defineSlot,
  deleteSavedRuling,
  removeSlot,
  saveRuling,
  setBackdrop,
  setTableScene,
  setSlotRole,
  setSlotView,
} from "./game-commands";
import { WsGameDriver, type GameDriver } from "./game-driver";
import { GameSessionError, resolveServerUrl } from "./game-session";
import { fetchCodex, resolveCodexEntry } from "./codex-cli";
import { CredentialUsageError, resolveCredential } from "./wsRoundTrip";
import { BANNER_TONES, bannerTone, errorMessage } from "@lancer-vtt/shared";

type GameCtx = {
  json: boolean;
  /** The server URL, for the `show` header. */
  source: string;
  /** The shared reporter bound to (`json`, "game"). */
  r: Reporter;
}

/** A handler operates on an already-connected driver; mutations commit through it. */
type GameHandler = (parsed: ParsedArgs, ctx: GameCtx, game: GameDriver) => Promise<number>;

/**
 * Resolve a `--slot <ref>` (id or name substring, case-insensitive) to a slot, or
 * null. Unlike pilots/combatants, slot resolution treats ambiguity as an error
 * (slots are few + GM-named — `onAmbiguous: "error"`), preserved as the seam.
 */
type ResolveSlotArgs = {
  ctx: GameCtx;
  parsed: ParsedArgs;
  game: GameDriver;
  verb: string;
};

function resolveSlot(args: ResolveSlotArgs): Slot | null {
  const { ctx, parsed, game, verb } = args;
  const ref = need({ r: ctx.r, parsed, key: "slot", verb: verb });
  if (ref === null) return null;
  const slots = game.state.slots;
  const res = resolveByRef<Slot>(ref, {
    byId: (id) => slots[id],
    candidates: () => Object.values(slots),
    fields: (s) => [s.name],
    idOf: (s) => s.id,
    onAmbiguous: "error",
  });
  if (res === undefined) {
    ctx.r.fail(`${verb}: no slot matching "${ref}"`, EXIT.failed);
    return null;
  }
  if ("ambiguous" in res) {
    ctx.r.fail(`${verb}: "${ref}" is ambiguous (${res.ambiguous.join(", ")})`, EXIT.failed);
    return null;
  }
  return res.match;
}

/**
 * Apply a Game command through the driver, surfacing a rejection as a clean CLI
 * failure (exit 1) — the proof the reducer guardrails fire at the CLI.
 * Returns true on success.
 */
async function tryApply(ctx: GameCtx, game: GameDriver, command: GameCommand): Promise<boolean> {
  const result = await game.apply(command);
  if (!result.ok) {
    ctx.r.fail(result.error, EXIT.failed, { command });
    return false;
  }
  return true;
}

/**
 * Resolve a saved ruling by id or label substring (case-insensitive), mirroring
 * {@link resolveSlot} — same `onAmbiguous: "error"` posture, and for the same reason:
 * the library holds single-digit, GM-named rows, so guessing between two matches is
 * worse than making the GM name one.
 */
function resolveSavedRuling(args: { ctx: GameCtx; ref: string; game: GameDriver; verb: string }): SavedRuling | null {
  const { ctx, ref, game, verb } = args;
  const rulings = game.state.savedRulings;
  const res = resolveByRef<SavedRuling>(ref, {
    byId: (id) => rulings[id],
    candidates: () => Object.values(rulings),
    fields: (r) => [r.label],
    idOf: (r) => r.id,
    onAmbiguous: "error",
  });
  if (res === undefined) {
    ctx.r.fail(`${verb}: no saved ruling matching "${ref}"`, EXIT.failed);
    return null;
  }
  if ("ambiguous" in res) {
    ctx.r.fail(`${verb}: "${ref}" is ambiguous (${res.ambiguous.join(", ")})`, EXIT.failed);
    return null;
  }
  return res.match;
}

/** One saved ruling as a scannable line — id, label, and the mechanics it actually carries. */
function savedRulingSummary(r: SavedRuling): string {
  const bits: string[] = [];
  if (r.ruling.accuracy !== undefined) bits.push(`${r.ruling.accuracy > 0 ? "+" : ""}${r.ruling.accuracy} acc`);
  const dice = r.ruling.extraDamage?.dice;
  if (dice !== undefined) bits.push(`+${dice.count}d${dice.sides} dmg`);
  if (r.ruling.extraDamage?.amount !== undefined) bits.push(`+${r.ruling.extraDamage.amount} dmg`);
  if (r.ruling.verb !== undefined) bits.push(`${r.ruling.verb} only`);
  if (r.ruling.consumeOnAttack === true) bits.push("next attack");
  if (r.expiry?.kind === "turn") bits.push("end of turn");
  // An advisory ruling carries no mechanics at all, and saying so is the honest read —
  // the palette's own advisory presets make the same promise-nothing claim out loud.
  return `${r.id}\t${r.label}\t[${bits.length > 0 ? bits.join(", ") : "advisory"}]`;
}

function slotSummary(s: Slot): string {
  const banner = s.viewState.activeBanner ? ` [banner]` : "";
  return `${s.id}\t${s.role}\t${s.name}${banner}`;
}

// ── verbs ──────────────────────────────────────────────────────────────────────

const vShow: GameHandler = async (_parsed, ctx, game) => {
  const g = game.state;
  const slots = Object.values(g.slots);
  ctx.r.out(
    () => {
      console.log(`game: ${g.name} (${g.id}) — ${ctx.source}`);
      console.log(`password: ${g.passwordSet ? "set" : "none"}`);
      console.log(`table scene: ${describeTableScene(g.tableScene)}`);
      console.log(`backdrop: ${g.backdrop ?? "none"}`);
      console.log(`slots (${slots.length}):`);
      for (const s of slots) console.log(`  ${slotSummary(s)}`);
    },
    { ok: true, source: ctx.source, game: g },
  );
  return EXIT.ok;
};

const vLs: GameHandler = async (_parsed, ctx, game) => {
  const slots = Object.values(game.state.slots);
  ctx.r.out(
    () => {
      console.log(`slots (${slots.length}):`);
      for (const s of slots) console.log(`  ${slotSummary(s)}`);
    },
    { ok: true, slots },
  );
  return EXIT.ok;
};

const vDefineSlot: GameHandler = async (parsed, ctx, game) => {
  const name = need({ r: ctx.r, parsed, key: "name", verb: "define-slot" });
  if (name === null) return EXIT.usage;
  const role = (optionValue(parsed, "role") ?? "player") as SlotRole;
  if (!SLOT_ROLES.includes(role)) {
    return ctx.r.fail(`define-slot: --role must be one of ${SLOT_ROLES.join("|")}`, EXIT.usage);
  }
  const slotId = optionValue(parsed, "slot-id") ?? crypto.randomUUID();
  if (!(await tryApply(ctx, game, defineSlot({ slotId, name, role })))) return EXIT.failed;
  ctx.r.out(
    () => console.log(`defined ${role} slot "${name}" — ${slotId}`),
    { ok: true, slotId, undoState: game.undoState() },
  );
  return EXIT.ok;
};

const vSetSlotRole: GameHandler = async (parsed, ctx, game) => {
  const slot = resolveSlot({ ctx, parsed, game, verb: "set-slot-role" });
  if (slot === null) return EXIT.failed;
  const role = needEnum<SlotRole>({ r: ctx.r, parsed, key: "role", verb: "set-slot-role", allowed: SLOT_ROLES });
  if (role === null) return EXIT.usage;
  if (!(await tryApply(ctx, game, setSlotRole({ slotId: slot.id, role })))) return EXIT.failed;
  ctx.r.out(() => console.log(`set slot ${slot.id} role = ${role}`), { ok: true, undoState: game.undoState() });
  return EXIT.ok;
};

const vRemoveSlot: GameHandler = async (parsed, ctx, game) => {
  const slot = resolveSlot({ ctx, parsed, game, verb: "remove-slot" });
  if (slot === null) return EXIT.failed;
  if (!(await tryApply(ctx, game, removeSlot({ slotId: slot.id })))) return EXIT.failed;
  ctx.r.out(() => console.log(`removed slot ${slot.id}`), { ok: true, undoState: game.undoState() });
  return EXIT.ok;
};

const vSetPassword: GameHandler = async (parsed, ctx, game) => {
  // `--clear` clears the password (open join); otherwise --password is hashed (locally
  // in the driver, or server-side over ws — never in this verb logic).
  let plaintext: string | null;
  if (hasFlag(parsed, "clear")) {
    plaintext = null;
  } else {
    plaintext = need({ r: ctx.r, parsed, key: "password", verb: "set-password" });
    if (plaintext === null) return EXIT.usage;
  }
  const result = await game.setPassword(plaintext);
  if (!result.ok) return ctx.r.fail(result.error, EXIT.failed);
  ctx.r.out(
    () => console.log(plaintext !== null ? "room password set." : "room password cleared."),
    { ok: true, hasPassword: plaintext !== null, undoState: game.undoState() },
  );
  return EXIT.ok;
};

const vCheckPassword: GameHandler = async (parsed, ctx, game) => {
  const plaintext = need({ r: ctx.r, parsed, key: "password", verb: "check-password" });
  if (plaintext === null) return EXIT.usage;
  const valid = await game.checkPassword(plaintext);
  ctx.r.out(
    () => console.log(valid ? "password OK" : "password rejected"),
    { ok: true, valid },
  );
  // check-password is read-only; exit 0 either way, the JSON `valid` carries the answer.
  return EXIT.ok;
};

const vSetSlotView: GameHandler = async (parsed, ctx, game) => {
  const slot = resolveSlot({ ctx, parsed, game, verb: "set-slot-view" });
  if (slot === null) return EXIT.failed;
  // Build the view-state from flags: --banner <text> (+ optional --banner-image <url> and
  // --banner-tone omninet|alert|narration), or --clear-banner.
  const next: SlotViewState = { activeBanner: slot.viewState.activeBanner };
  const banner = optionValue(parsed, "banner");
  if (banner !== undefined) {
    const image = optionValue(parsed, "banner-image");
    const toneArg = optionValue(parsed, "banner-tone");
    const tone = BANNER_TONES.find((t) => t === toneArg);
    if (toneArg !== undefined && tone === undefined) {
      return ctx.r.fail(`--banner-tone must be one of ${BANNER_TONES.join(", ")}`, EXIT.usage);
    }
    next.activeBanner = { text: banner, ...(image !== undefined ? { image } : {}), ...(tone !== undefined ? { tone } : {}) };
  }
  if (hasFlag(parsed, "clear-banner")) next.activeBanner = null;
  if (!(await tryApply(ctx, game, setSlotView({ slotId: slot.id, viewState: next })))) return EXIT.failed;
  ctx.r.out(() => console.log(`set slot ${slot.id} view-state`), {
    ok: true,
    slotId: slot.id,
    viewState: next,
    undoState: game.undoState(),
  });
  return EXIT.ok;
};

const vShowSlotView: GameHandler = async (parsed, ctx, game) => {
  const slot = resolveSlot({ ctx, parsed, game, verb: "show-slot-view" });
  if (slot === null) return EXIT.failed;
  ctx.r.out(
    () => {
      console.log(`slot ${slot.id} (${slot.name}) view-state:`);
      const b = slot.viewState.activeBanner;
      console.log(`  banner: ${b ? `${b.text} [${bannerTone(b)}]${b.image ? ` (+image ${b.image})` : ""}` : "—"}`);
    },
    { ok: true, slotId: slot.id, viewState: slot.viewState },
  );
  return EXIT.ok;
};

/**
 * `set-table-scene <encounterId>` puts that encounter on the table (the live fight players
 * are admitted to); `--narrative` puts the table back in theatre of the mind. The id is a
 * positional (positionals[2]: after "game" and the verb). Undo with `lvtt game undo`.
 */
const vSetTableScene: GameHandler = async (parsed, ctx, game) => {
  const id = parsed.positionals[2];
  const narrative = hasFlag(parsed, "narrative");
  if (narrative === (id !== undefined)) {
    return ctx.r.fail("set-table-scene needs exactly one of <encounterId> or --narrative", EXIT.usage);
  }
  const scene = id === undefined ? NARRATIVE_SCENE : encounterScene(id);
  if (!(await tryApply(ctx, game, setTableScene({ scene })))) return EXIT.failed;
  ctx.r.out(
    () => console.log(`table scene = ${describeTableScene(scene)}`),
    { ok: true, tableScene: scene, undoState: game.undoState() },
  );
  return EXIT.ok;
};

const vShowTableScene: GameHandler = async (_parsed, ctx, game) => {
  const scene = game.state.tableScene;
  ctx.r.out(() => console.log(`table scene: ${describeTableScene(scene)}`), { ok: true, tableScene: scene });
  return EXIT.ok;
};

/**
 * `backdrop --set <entry-ref>` pins a codex place as the narrative backdrop every client's stage
 * shows while the table is narrative; `--clear` takes it down; bare `backdrop` prints it. The ref
 * resolves against the served codex like `lvtt codex show`. Undo with `lvtt game undo`.
 */
const vBackdrop: GameHandler = async (parsed, ctx, game) => {
  const ref = optionValue(parsed, "set");
  const clear = hasFlag(parsed, "clear");
  if (ref !== undefined && clear) return ctx.r.fail("backdrop takes one of --set <entry-ref> or --clear", EXIT.usage);
  const codex = await fetchCodex(ctx.source);
  if (ref !== undefined || clear) {
    let entryId: string | null = null;
    if (ref !== undefined) {
      const entry = resolveCodexEntry(codex, ref);
      if ("error" in entry) return ctx.r.fail(`backdrop: ${entry.error}`, EXIT.failed);
      if (!isBackdropEntry(entry)) return ctx.r.fail(`backdrop: ${entry.name} is a ${entry.kind} — only a place can be a backdrop`, EXIT.failed);
      entryId = entry.id;
    }
    if (!(await tryApply(ctx, game, setBackdrop({ entryId })))) return EXIT.failed;
  }
  const id = game.state.backdrop;
  const entry = id === null ? undefined : codex.entries.find((e) => e.id === id);
  const readout = entry === undefined ? null : backdropReadout(entry);
  ctx.r.out(
    () => {
      if (id === null) return console.log("backdrop: none");
      if (readout === null) return console.log(`backdrop: ${id} (not in the served codex — the stage shows the bare desk)`);
      console.log(`backdrop: ${id} — ${readout.name.toUpperCase()}`);
      if (readout.designation !== null) console.log(`  ${readout.designation}`);
      if (readout.details.length > 0) console.log(`  ${readout.details.join(" · ")}`);
    },
    { ok: true, backdrop: id, readout, undoState: game.undoState() },
  );
  return EXIT.ok;
};

/**
 * `reset-world` — wipe the whole world back to a fresh table: every pilot/mech, every
 * encounter room, and every non-GM slot, in ONE undoable step.
 * Preserves the GM slot(s), the game name/password, and loaded packs. The server does
 * the capture+wipe server-side; this verb never sees the payload — the same shape as
 * `lvtt encounter delete-room`, just for the whole world instead of one room.
 */
const vResetWorld: GameHandler = async (_parsed, ctx, game) => {
  const result = await game.resetWorld();
  if (!result.ok) return ctx.r.fail(result.error, EXIT.failed);
  ctx.r.out(
    () => console.log("world reset — roster, every encounter, and non-GM slots cleared (undo with: lvtt game undo)"),
    { ok: true, undoState: game.undoState() },
  );
  return EXIT.ok;
};

// ── the GM's saved-ruling library ──────────────────────────────────────────────
//
// CLI-first, per the core rule: these three verbs are what validate the commands
// against a running server BEFORE any palette UI is built. The spec flags mirror
// `RulingSpec`'s own optional facets one-for-one — this is a form over the fixed atom
// vocabulary, never a free-text expression field.

/** Parse `--dice 2d6` into `{ count, sides }`, or null when the flag is absent/malformed. */
function parseDice(spec: string): { count: number; sides: number } | null {
  const m = /^(\d+)d(\d+)$/.exec(spec.trim());
  if (m === null) return null;
  const count = Number(m[1]);
  const sides = Number(m[2]);
  if (count <= 0 || sides <= 0) return null;
  return { count, sides };
}

const vSaveRuling: GameHandler = async (parsed, ctx, game) => {
  const label = need({ r: ctx.r, parsed, key: "label", verb: "save-ruling" });
  if (label === null) return EXIT.usage;
  const status = optionValue(parsed, "status") ?? label;
  // A save onto an existing id IS the edit — so `--id` is how a GM edits an entry,
  // and omitting it mints a fresh one.
  const id = optionValue(parsed, "id") ?? crypto.randomUUID();

  const ruling: SavedRuling["ruling"] = {};
  const accuracy = optionValue(parsed, "accuracy");
  if (accuracy !== undefined) {
    const n = Number(accuracy);
    if (!Number.isInteger(n)) return ctx.r.fail("save-ruling: --accuracy must be an integer (negative for difficulty)", EXIT.usage);
    ruling.accuracy = n;
  }
  const dice = optionValue(parsed, "dice");
  const amount = optionValue(parsed, "damage");
  if (dice !== undefined || amount !== undefined) {
    const extraDamage: NonNullable<SavedRuling["ruling"]["extraDamage"]> = {};
    if (dice !== undefined) {
      const parsedDice = parseDice(dice);
      if (parsedDice === null) return ctx.r.fail(`save-ruling: --dice must look like "1d6" (got "${dice}")`, EXIT.usage);
      extraDamage.dice = parsedDice;
    }
    if (amount !== undefined) {
      const n = Number(amount);
      if (!Number.isInteger(n) || n < 0) return ctx.r.fail("save-ruling: --damage must be a non-negative integer", EXIT.usage);
      extraDamage.amount = n;
    }
    ruling.extraDamage = extraDamage;
  }
  const verb = optionValue(parsed, "verb");
  if (verb !== undefined) {
    if (!isAttackVerb(verb)) return ctx.r.fail(`save-ruling: --verb must be one of ${ATTACK_VERBS.join(", ")} (got "${verb}")`, EXIT.usage);
    ruling.verb = verb;
  }
  if (hasFlag(parsed, "consume-on-attack")) ruling.consumeOnAttack = true;

  const savedRuling: SavedRuling = {
    id,
    label,
    status,
    defaultReason: optionValue(parsed, "reason") ?? "",
    ruling,
    // `--until-end-of-turn` is the one expiry the palette presets use; absent means
    // `until_removed`, which is what `grant_ruling` defaults to.
    ...(hasFlag(parsed, "until-end-of-turn")
      ? { expiry: { kind: "turn", edge: "end", who: "target" } as const }
      : {}),
  };
  if (!(await tryApply(ctx, game, saveRuling({ savedRuling })))) return EXIT.failed;
  ctx.r.out(
    () => console.log(`saved ruling "${label}" — ${id}`),
    { ok: true, id, savedRuling, undoState: game.undoState() },
  );
  return EXIT.ok;
};

const vDeleteRuling: GameHandler = async (parsed, ctx, game) => {
  const ref = need({ r: ctx.r, parsed, key: "id", verb: "delete-ruling" });
  if (ref === null) return EXIT.usage;
  const entry = resolveSavedRuling({ ctx, ref, game, verb: "delete-ruling" });
  if (entry === null) return EXIT.failed;
  if (!(await tryApply(ctx, game, deleteSavedRuling({ id: entry.id })))) return EXIT.failed;
  ctx.r.out(() => console.log(`deleted saved ruling ${entry.id}`), { ok: true, id: entry.id, undoState: game.undoState() });
  return EXIT.ok;
};

const vListRulings: GameHandler = async (_parsed, ctx, game) => {
  const rulings = Object.values(game.state.savedRulings);
  ctx.r.out(
    () => {
      console.log(`saved rulings (${rulings.length}):`);
      for (const r of rulings) console.log(`  ${savedRulingSummary(r)}`);
    },
    { ok: true, savedRulings: rulings },
  );
  return EXIT.ok;
};

const vUndo: GameHandler = async (_parsed, ctx, game) => {
  const { noop } = await game.undo();
  ctx.r.out(() => console.log(noop ? "nothing to undo" : "undone."), {
    ok: true,
    noop,
    undoState: game.undoState(),
  });
  return EXIT.ok;
};

const vRedo: GameHandler = async (_parsed, ctx, game) => {
  const { noop } = await game.redo();
  ctx.r.out(() => console.log(noop ? "nothing to redo" : "redone."), {
    ok: true,
    noop,
    undoState: game.undoState(),
  });
  return EXIT.ok;
};

/** Map of game verb → handler. Exported for help/listing. */
export const GAME_VERBS = {
  ls: vLs,
  show: vShow,
  "define-slot": vDefineSlot,
  "set-slot-role": vSetSlotRole,
  "remove-slot": vRemoveSlot,
  "set-password": vSetPassword,
  "check-password": vCheckPassword,
  "set-slot-view": vSetSlotView,
  "show-slot-view": vShowSlotView,
  "set-table-scene": vSetTableScene,
  "show-table-scene": vShowTableScene,
  backdrop: vBackdrop,
  "save-ruling": vSaveRuling,
  "delete-ruling": vDeleteRuling,
  "list-rulings": vListRulings,
  "reset-world": vResetWorld,
  undo: vUndo,
  redo: vRedo,
} as const;

/**
 * Resolve the game server URL the CLI acts as a ws client of: an explicit `--server`
 * flag, or the `LVTT_SERVER` / `LVTT_URL` env var. Returns `null` when none is
 * configured — a usage error (there is no local-authority file mode to fall back to).
 */
function gameServerUrl(parsed: ParsedArgs, env: Record<string, string | undefined>): string | null {
  const flag = optionValue(parsed, "server");
  if (flag === undefined && env.LVTT_SERVER === undefined && env.LVTT_URL === undefined) return null;
  return resolveServerUrl(flag, env);
}

/**
 * Dispatch `lvtt game <verb> ...`. The CLI is a ws client of the authoritative server
 * (`--server` / `LVTT_SERVER` / `LVTT_URL` is required): authenticate with the
 * resolved credential (`--as`/`--host-key`, `resolveCredential`) over `/ws/game`,
 * send the command, await the broadcast. Game commands are GM-only — `runGameOnce`
 * refuses a non-GM credential by name before sending anything. The server runs the
 * same `applyGame` reducer the CLI builds commands for.
 */
export async function runGame(
  parsed: ParsedArgs,
  json: boolean,
  env: Record<string, string | undefined>,
): Promise<number> {
  const r = makeReporter(json, "game");
  const serverUrl = gameServerUrl(parsed, env);

  // Validate the verb before opening any connection.
  const verb = parsed.positionals[1];
  if (verb === undefined) return r.fail("game needs a verb — run `lvtt game --help`", EXIT.usage);
  const handler = GAME_VERBS[verb as keyof typeof GAME_VERBS] as GameHandler | undefined;
  if (!handler) return r.fail(`unknown game verb "${verb}" — run \`lvtt game --help\``, EXIT.usage);

  // The CLI is a ws client of the authoritative server; there is no local mode.
  if (serverUrl === null) {
    return r.fail(
      "game needs a server — pass --server <ws-url> or set LVTT_SERVER (the local-authority game file mode was retired)",
      EXIT.usage,
    );
  }

  const ctx: GameCtx = { json, source: serverUrl, r };
  try {
    // A malformed --as/--host-key combination never opens a connection — a usage
    // error (EXIT.usage), not a transport failure.
    const credential = resolveCredential(parsed, env);
    const driver = await WsGameDriver.connect({ serverUrl, credential });
    return await handler(parsed, ctx, driver);
  } catch (err) {
    if (err instanceof CredentialUsageError) return r.fail(err.message, EXIT.usage);
    if (err instanceof GameSessionError) return r.fail(err.message, EXIT.transport);
    return r.fail(errorMessage(err), EXIT.failed);
  }
}
