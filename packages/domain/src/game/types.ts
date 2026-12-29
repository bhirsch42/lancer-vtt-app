/**
 * The **durable Game** domain — plain-data, JSON-shaped types for the one game a
 * server hosts (the Foundry-world / Minecraft-server model: one server = one game).
 *
 * Naming, deliberate: the durable domain object is `Game`, NOT `Session`. "Session"
 * means only the ws-*connection* (the throwaway socket driver in
 * `cli/src/{session,encounter-session}.ts`). The durable game state is `Game`
 * everywhere — it matches `GameRegistry` and the "one server = one game" mental
 * model. Do not reintroduce a `Session*` state symbol.
 *
 * This is the *config + roster of slots* half of the world. The tactical/build
 * domains (roster pilots, per-encounter combat) live in their own domains; the
 * Game ties them together as "who may connect and as what." These types are
 * shaped to serialize cleanly to the `WorldStore` / `session.json` write-through
 * (raw values, ids over references, no behavior).
 */

import type { RulingSpec, StatusExpiry } from "../encounter/types";
import type { DirectiveBanner } from "@lancer-vtt/shared";
import type { TableScene } from "./tableScene";

/** A slot's role in the game. Exactly two roles. */
export type SlotRole = "gm" | "player";

/** Stable slot identifier — caller-minted (like roster pilot ids) so inverses can name it. */
export type SlotId = string;

/**
 * Standing **per-slot view-state**: what the GM has put on this slot's client, persisted
 * and re-sent on reconnect. The GM directive subsystem drives it. A fresh slot starts
 * with no banner.
 */
export type SlotViewState = {
  /** A standing in-fiction banner shown to this slot, or null for none. */
  activeBanner: SlotBanner | null;
}

/**
 * A standing banner pinned to a slot's client: text always, an optional image, and its
 * tone (`omninet` when absent). Plain data; the client effect registry renders it.
 */
export type SlotBanner = DirectiveBanner;

/** A fresh slot's view-state — no banner. */
export function emptyViewState(): SlotViewState {
  return { activeBanner: null };
}

/**
 * A **slot** the GM defined — a named seat a player claims from the dropdown.
 * Slots are the unit of identity *and* of ownership and permissions. `viewState`
 * is the standing GM-driven view-state for this slot's client (re-sent on
 * reconnect). The live connection/lock/token is *transport* state, not durable
 * Game state, and is NOT modeled here — it lives in the room/connection layer.
 */
export type Slot = {
  id: SlotId;
  name: string;
  role: SlotRole;
  viewState: SlotViewState;
}

/** Stable saved-ruling identifier — caller-minted, like {@link SlotId}, so inverses can name it. */
export type SavedRulingId = string;

/**
 * One **saved GM ruling** — a ruling the GM built at the table and kept, so it can be
 * fired again next session without rebuilding it.
 *
 * The shape is deliberately the `RulingPalette`'s code-shipped `Preset` plus an `id`:
 * the palette renders `[...PRESETS, ...savedRulings]` through **one** row component into
 * **one** `grant_ruling` dispatch, and two different shapes would force two paths
 * that drift. The seven presets stay code-shipped rather than becoming rows here —
 * not for symmetry, but so a GM cannot delete their own floor with a misclick.
 *
 * **Firing one is a SNAPSHOT, not a link.** `grant_ruling` copies the spec inline
 * onto the `StatusInstance`; a `StatusInstance` never carries a `savedRulingId`. If it
 * did, editing or deleting a library entry would silently change the meaning of every
 * live status pointing at it, mid-encounter, and replay of an old fight would reproduce
 * *today's* library rather than that night's ruling. Do not "normalize" the duplication
 * away — that is the one change that would make this feature silently wrong at the table.
 */
export type SavedRuling = {
  /** The entry's own stable id (also its React key, and what the inverses name). */
  id: SavedRulingId;
  /** The row face in the palette — short enough to scan mid-encounter. */
  label: string;
  /** The status name a grant from this entry takes. */
  status: string;
  /** A default reason, pre-filled so firing stays genuinely two clicks. */
  defaultReason: string;
  /** The mechanical spec, minus the per-grant `reason` the GM states at fire time. */
  ruling: Omit<RulingSpec, "reason">;
  /** How long a grant from this entry lasts; omitted means `until_removed`. */
  expiry?: StatusExpiry;
}

/**
 * The single durable **Game** — server config + the slot roster + the room
 * password. Mirrors `RosterState` / `EncounterState` as a plain, JSON-shaped,
 * `schemaVersion`-stamped blob the reducer treats as immutable input.
 *
 * `passwordHash` is the **single, optional room password** (per-slot passwords are
 * deferred). It is stored as an opaque hash
 * string, **never plaintext** — the hash is computed by the caller/driver and
 * carried in `set_room_password` (the reducer stays pure; hashing is async +
 * salted + non-deterministic, so it can't live inside a pure reducer). `null`
 * means no password set (open join).
 */
export type GameState = {
  schemaVersion: number;
  /** Stable game id (one game per server; the registry-of-one seam keys on it). */
  id: string;
  /** Human-facing game/world name (the world title a GM sees). */
  name: string;
  /** The slots a player may claim, keyed by slot id. */
  slots: Record<SlotId, Slot>;
  /** The opaque hash of the single room password, or null when none is set. */
  passwordHash: string | null;
  /**
   * The **table scene** — what the stage shows every client: narrative, or one encounter
   * (`decisions/0203` §2). An encounter scene is also the live fight players are admitted
   * to. Set by the GM-only, undoable `set_table_scene` command; every client learns of it
   * through the `game_change` broadcast. See `./tableScene.ts`.
   */
  tableScene: TableScene;
  /**
   * The GM's **saved-ruling library** — rulings the GM kept so
   * they can be fired again next session, keyed by id. `GameState` is the home because
   * it is the only candidate that survives a re-seed, follows the GM to another machine,
   * and reaches the reducer as ordinary undoable commands. Reached by the GM-only
   * `save_ruling` / `delete_saved_ruling` (inverse: `restore_saved_rulings`).
   *
   * **Projected to every client unconditionally** — see {@link PublicGameState}'s
   * docstring in `./project.ts` for why the projection stays role-blind.
   */
  savedRulings: Record<SavedRulingId, SavedRuling>;
  /**
   * The **narrative backdrop** — the codex entry id (a `place`, e.g. `verdigris`) the GM has
   * pinned to the stage, or null for the bare GMS desk. Every client shows it whenever the
   * table scene is narrative; it stands across encounters, so a fight ending brings it back.
   * Set by the GM-only, undoable `set_backdrop`. The reducer cannot see the codex, so an id
   * that no longer resolves simply renders the bare desk.
   */
  backdrop: string | null;
}
