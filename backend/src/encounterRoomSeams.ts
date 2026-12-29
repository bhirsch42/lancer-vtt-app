/**
 * The **injection seams** an {@link import("./encounterRoomCore").EncounterRoom} is constructed
 * with — the write-through persistence hook, the encounter → game feed/decision-card bridge, the
 * pack-set advertise shape, and the named constructor arguments that carry them. Declarations only;
 * the room class itself lives in `./encounterRoomCore`.
 */
import type { EncounterState, ForwardLogEntry, ResolvedStep } from "@lancer-vtt/domain";
import type { DiceSource, LoadedOverlay, MoveCheckpointConsumer } from "@lancer-vtt/rules";
import type { Compendium } from "@lancer-vtt/compendium";
import type { DirectiveTarget, GameDecisionMessage, PackRef } from "@lancer-vtt/shared";
import type { RoleOf } from "./commandRoom";

/**
 * The write-through persistence hook an encounter room flushes through after a
 * successful apply, **before** it acks/broadcasts (ack-after-write).
 * It persists the fast-boot **snapshot** (the whole raw state) and
 * **appends the new forward-log entries** since the last flush (the append-only
 * replay/audit record — the undo stacks are NOT persisted). The boot layer
 * (`world/rooms.ts`) injects one per encounter; left undefined the room is memory-only
 * (every existing test + the legacy registry, unchanged).
 */
export type EncounterPersist = {
  /** Write the whole raw state through as the fast-boot snapshot. */
  snapshot(state: EncounterState): Promise<void>;
  /** Append one new forward-log entry (append-only — the replay/audit record). */
  appendLog(entry: ForwardLogEntry): Promise<void>;
}

/**
 * The **server-side encounter → game bridge**, which also carries the ephemeral decision-card
 * channel. Resolutions + command activity happen on `/ws/encounter`, but the durable shared
 * feed AND the ephemeral `/ws/game` broadcasts (game_fx-shaped) both live on `/ws/game`;
 * `WorldRooms.boot` injects this so the encounter room can thread its outcomes across (the
 * bridge locus is server-side, for client + persistence consistency). Fire-and-forget — a
 * rejected feed append / decision broadcast is logged, never thrown into the resolution/apply
 * path. Left undefined the room is feed-silent (every existing test + the legacy registry,
 * unchanged) and card-silent (no `game_decision`/`game_decision_resolved` ever fires).
 */
export type EncounterFeedBridge = {
  /** Bridge a resolution as a `ResultCard` system entry: recorded steps + name map. */
  resolution(r: { actorId: string; resolutionId: string; steps: ResolvedStep[]; kind?: string; names: Record<string, string>; text: string; warnings?: string[] }): void;
  /** Bridge an applied authoring/lifecycle command as a `system` activity line. */
  command(c: { actorId: string; label: string; detail?: string }): void;
  /**
   * Bridge a cross-actor decision into the ephemeral `game_decision` card broadcast — NEVER
   * persisted, NEVER part of `feed.jsonl`. `target` is pre-resolved by the caller (the encounter
   * room), already fog-gated: `"all"` normally, or the decider+GM slot set alone when the
   * triggering resolution touched a concealed/still-Hidden combatant.
   */
  decision(d: Omit<GameDecisionMessage, "type">, target: DirectiveTarget): void;
  /**
   * Bridge the decision's teardown into `game_decision_resolved` — fired once the decision
   * resolves, to the SAME `target` the matching {@link decision} call used.
   */
  decisionResolved(promptId: string, target: DirectiveTarget): void;
  /**
   * Append the **durable outcome line** for a resolved cross-actor decision into the shared feed
   * (`event: "decision"` — the persistent sibling of the ephemeral card above). Fired from the
   * same teardown choke point every answer path funnels through, so a window answer, a card
   * answer, a GM backstop answer and the ✕/Cancel dismiss-as-decline all leave the same record.
   * The caller has already applied the fog rule (a suppressed decision's outcome is not
   * table-published, mirroring how a fog-touched resolution skips its feed entry entirely).
   */
  decisionOutcome(o: { text: string; slotId?: string }): void;
  /**
   * Append the durable **"X undid <action>"** line for an encounter undo/redo
   * (`comms-undo-entry`). `resolutionIds` are the COMMS cards the walked undo unit bridged, which
   * the client strikes (undo) or un-strikes (redo). The caller has already applied the fog rule.
   * Optional so bare test bridges need not stub it.
   */
  undo?(u: { actorId: string; direction: "undo" | "redo"; label: string; resolutionIds: string[] }): void;
  /**
   * The fight ended (`end_combat`, `over: true`) or reopened (`reopen_combat`, `over: false`):
   * the Game room follows with the table scene (`GameRoom.followCombatOver`). Every end path
   * (the END COMBAT panel's two buttons, the Director, `lvtt encounter end`) lands here.
   * Optional so bare test bridges need not stub it.
   */
  combatOver?(c: { actorId: string; encounterId: string; over: boolean }): void;
}

/** The pack set an encounter room resolves against — the join-handshake advertise shape. */
export function encounterPacks(compendium: Compendium): PackRef[] {
  return compendium.packs.map((p) => ({ id: p.id, version: p.manifest.version }));
}

/** Named arguments for the {@link import("./encounterRoomCore").EncounterRoom} constructor — all but `encounterId` default. */
export type EncounterRoomArgs = {
  encounterId: string;
  compendium?: Compendium;
  initial?: EncounterState;
  dice?: DiceSource;
  persist?: EncounterPersist;
  initialLog?: ForwardLogEntry[];
  roleOf?: RoleOf;
  /** The server-side encounter → game feed bridge; undefined ⇒ feed-silent. */
  feed?: EncounterFeedBridge;
  /**
   * The **loaded action overlay** granted-action gating/resolution reads — mirrors the `dice`
   * seam's shape: live play defaults to `SEED_OVERLAY` (the real authored content), a test
   * injects a synthetic one (`loadOverlay([...])`) so a granted action's gate/resolve can be
   * proven against a hand-built fixture (e.g. a Limited/1-scene quick action no shipped content
   * authors yet) without touching the real seed content. Every granted-action-facing call site
   * in this room reads `this.overlay`, never the bare `SEED_OVERLAY` constant.
   */
  overlay?: LoadedOverlay;
  /**
   * The **movement checkpoint-consumer list** {@link applyMoveIntent}'s pre-apply gather reads —
   * mirrors the `overlay` seam's shape exactly: live play defaults to
   * {@link MOVE_CHECKPOINT_CONSUMERS}, which is **not empty** — it carries
   * `OVERWATCH_CHECKPOINT_CONSUMER` + `AUTHORED_MOVE_REACTION_CHECKPOINT_CONSUMER`
   * (`packages/rules/src/encounter/checkpointRegistry.ts`), so a genuine hostile-Overwatch or
   * authored-move-reaction offer halts a real `request_move` at the table. A test injects a
   * synthetic consumer list so a checkpoint offer's halt/round-trip loop can be proven end-to-end
   * (including this room's cross-actor `who` routing + GM backstop) against a fixture that
   * doesn't depend on real content. **This constructor arg is THE injection seam** — a real
   * consumer arrives by wiring it to the real registry, never by rewiring `applyMoveIntent`'s
   * call site.
   */
  moveCheckpointConsumers?: readonly MoveCheckpointConsumer[];
}
