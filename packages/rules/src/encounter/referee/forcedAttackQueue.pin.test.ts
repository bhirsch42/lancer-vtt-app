/**
 * **The forced-attack queue: finish the action first** (`decisions/0212` item 3, F2b, ruled by
 * the developer; kernel 1.3 pinned it, 6.3 keeps it as the rule, since F2b is today's behaviour).
 * `resolveForcedAttacks` (`./forcedAttacks.ts`) runs a resolution's queued forced attacks after
 * the resolution itself, against its post-resolution state, off the event loop's action queue:
 *   - the triggering resolution's steps come first, each forced attack's after its `link`;
 *   - the queue is FIFO, and an attack a nested attack queues joins the back (breadth-first);
 *   - an attacker the resolution left Destroyed makes no attack, and a warning says so.
 * The queue is the event loop's (`events/loop.ts`, `queueAction`/`nextAction`).
 * `backend/src/npcForcedAttack.integration.test.ts` covers the same skip through a real room.
 *
 * Red-witnessed (2026-10-11) by: `queue.pop()` for `shift()`; nested requests `unshift`ed; the
 * Destroyed-attacker skip deleted.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type ResolvedStep, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../../dice";
import { SEED_OVERLAY, type LoadedOverlay } from "../effects";
import { diceInputSource, type Resolved } from "../resolve";
import { resolveForcedAttacks } from "./forcedAttacks";

const gun = (id: string): WeaponProfile => ({ id, name: id, damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 0 });

/** X's first gun queues a follow-up shot from its second gun on a hit. */
const OVERLAY: LoadedOverlay = {
  ...SEED_OVERLAY,
  w_x_chain: { id: "w_x_chain", effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "forced_attack", weapon: "w_x_plain" }] }] },
};

function npc(id: string, x: number, weapons: WeaponProfile[] = []): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 1, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "npc", weapons },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos: squareCell(x, 0),
  };
}

function scene(): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [npc("X", 0, [gun("w_x_chain"), gun("w_x_plain")]), npc("Y", 1, [gun("w_y")]), npc("P", 3)]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const MARK: ResolvedStep = { op: "status_add", target: "P", status: "Triggering Resolution", expiry: { kind: "until_removed" } };

function run(queue: Resolved["forcedAttacks"], extra: ResolvedStep[] = []) {
  const steps = [MARK, ...extra];
  const base: Resolved = { kind: "resolved", command: { type: "apply_resolved", actorId: "gm", steps, kind: "test" }, steps, warnings: [], forcedAttacks: queue };
  // Every die reads 3: a hit on Evasion 1 and 3 damage, whatever the draw order.
  const r = resolveForcedAttacks({ state: scene(), result: base, input: diceInputSource(scriptedDiceSource(Array(12).fill(3))), actorId: "gm", effects: { overlay: OVERLAY }, choices: undefined });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

/** The step list as a sequence: the triggering mark, each link (attacker:weapon), each to_hit (attacker). */
const shape = (r: Resolved): string[] =>
  r.steps.flatMap((s) => {
    if (s.op === "status_add" && s.status === "Triggering Resolution") return ["triggering"];
    if (s.op === "link") return [`link ${s.actor}:${s.weapon?.id ?? "?"}`];
    if (s.op === "to_hit") return [`to_hit ${s.attacker}`];
    return [];
  });

describe("the forced-attack queue", () => {
  test("the triggering resolution first, then each queued attack in FIFO order behind its link", () => {
    const r = run([
      { attacker: "Y", target: "P", weapon: "w_y" },
      { attacker: "X", target: "P", weapon: "w_x_plain" },
    ]);
    expect(shape(r)).toEqual(["triggering", "link Y:w_y", "to_hit Y", "link X:w_x_plain", "to_hit X"]);
  });

  test("breadth-first: an attack a nested attack queues runs after every attack already queued", () => {
    const r = run([
      { attacker: "X", target: "P", weapon: "w_x_chain" },
      { attacker: "Y", target: "P", weapon: "w_y" },
    ]);
    expect(shape(r)).toEqual(["triggering", "link X:w_x_chain", "to_hit X", "link Y:w_y", "to_hit Y", "link X:w_x_plain", "to_hit X"]);
  });

  test("an attacker the triggering resolution destroyed is skipped with a warning; the rest of the queue still runs", () => {
    const destroyX: ResolvedStep = { op: "status_add", target: "X", status: "Destroyed", expiry: { kind: "until_removed" } };
    const r = run(
      [
        { attacker: "X", target: "P", weapon: "w_x_plain" },
        { attacker: "Y", target: "P", weapon: "w_y" },
      ],
      [destroyX],
    );
    expect(shape(r)).toEqual(["triggering", "link Y:w_y", "to_hit Y"]);
    expect(r.warnings).toContain("forced attack by X: it is Destroyed — no attack");
    expect(r.forcedAttacks).toBeUndefined();
  });
});
