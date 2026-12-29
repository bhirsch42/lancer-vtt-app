/**
 * The GM state setters over the `lvtt` command surface (`projects/gm-state-setters.md`): the verbs
 * a GM re-creates an old encounter with exactly (`scripts/encounter-recreation-checklist.ts`).
 *
 * Per-unit setters — `set-structure`, `set-stress`, `set-burn`, `set-charge` — each: sets the
 * value, clamps or rejects what it should, undoes to the byte-exact prior unit, and is refused
 * to a player who controls the unit (who may still `set-hp` it, so the refusal is the new
 * commands' gate, not a missing control grant).
 *
 * Turn pointer — `set-activation`'s `--activated`, `--reactions-spent`, `--actions`, `--move`
 * and `--action-uses`: the mid-round state an old `qa-fielded` blob carried (who has acted,
 * whose reaction is spent, and a half-spent acting budget) set in one GM step and undone.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { isTurnVirgin } from "@lancer-vtt/rules";
import type { EncounterState } from "@lancer-vtt/domain";
import { join } from "node:path";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "setters";

let world: ProofWorld;
let gm: Lvtt;
let alice: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ playerSlots: ["alice"], packs: [NPC_PACK_FIXTURE] });
  gm = world.gm;
  alice = world.as("alice");
});

afterEach(async () => {
  await world.down();
});

const enc = (who: Lvtt) => (...args: string[]) => who("encounter", ...args, "--encounter", ENC);

type Unit = { base: Record<string, unknown>; current: Record<string, unknown> };

async function state(): Promise<{ combatants: Record<string, Unit>; activation: Record<string, unknown> }> {
  return expectOk(await enc(gm)("show", "--json")).json!.state;
}

/** An Everest mech (structure 4, stress 4) controlled by alice, and an object with no tracks. */
async function seed(): Promise<void> {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await enc(gm)("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Everest", "--combatant-id", "ev"));
  expectOk(await enc(gm)("add", "--object", "Crate", "--combatant-id", "crate"));
  expectOk(await enc(gm)("set-controller", "ev", "--slot", "alice"));
}

test("set-structure / set-stress / set-burn: set, clamp, reject a trackless unit, undo exactly, GM-only", async () => {
  await seed();
  const before = (await state()).combatants.ev!;
  expect(before.base.maxStructure).toBe(4);

  expectOk(await enc(gm)("set-structure", "--combatant", "ev", "--structure", "2"));
  expectOk(await enc(gm)("set-stress", "--combatant", "ev", "--stress", "99"));
  expectOk(await enc(gm)("set-burn", "--combatant", "ev", "--burn", "3"));
  const after = (await state()).combatants.ev!;
  expect(after.current.structure).toBe(2);
  expect(after.current.stress).toBe(before.base.maxStress); // clamped to the track's maximum
  expect(after.current.burn).toBe(3);

  // A unit with no structure track is refused, not given one.
  expectRejected(await enc(gm)("set-structure", "--combatant", "crate", "--structure", "1"), "no structure track");

  // Each undo restores the exact prior unit (a `restore_combatant_base` snapshot).
  expectOk(await enc(gm)("undo"));
  expectOk(await enc(gm)("undo"));
  expectOk(await enc(gm)("undo"));
  expect((await state()).combatants.ev).toEqual(before);

  // alice controls the Everest: she may set its HP, but not its structure, stress or burn.
  expectOk(await enc(alice)("set-hp", "--combatant", "ev", "--hp", "5"));
  for (const [verb, key] of [["set-structure", "structure"], ["set-stress", "stress"], ["set-burn", "burn"]] as const) {
    expectRejected(await enc(alice)(verb, "--combatant", "ev", `--${key}`, "1"), "denied");
  }
  const refused = (await state()).combatants.ev!;
  expect(refused.current.structure).toBe(before.current.structure);
  expect(refused.current.burn).toBe(before.current.burn);
});

test("set-charge: writes one affordance-ledger entry exactly, clears it, undoes exactly, GM-only", async () => {
  await seed();
  const before = (await state()).combatants.ev!;
  const key = ((before.base.affordances ?? []) as { key: string }[])[0]?.key;
  expect(key).toBeDefined();

  expectOk(await enc(gm)("set-charge", "--combatant", "ev", "--key", key!, "--uses", "1", "--discharged"));
  expect((await state()).combatants.ev!.current.affordanceState).toEqual({ [key!]: { uses: 1, discharged: true } });

  // The entry becomes exactly what the call names: --recharged with no --uses clears both.
  expectOk(await enc(gm)("set-charge", "--combatant", "ev", "--key", key!, "--recharged"));
  expect((await state()).combatants.ev!.current.affordanceState).toBeUndefined();

  expectOk(await enc(gm)("undo"));
  expect((await state()).combatants.ev!.current.affordanceState).toEqual({ [key!]: { uses: 1, discharged: true } });
  expectOk(await enc(gm)("undo"));
  expect((await state()).combatants.ev).toEqual(before);

  expectRejected(await enc(alice)("set-charge", "--combatant", "ev", "--key", key!, "--uses", "1"), "denied");
});

test("set-charge on a pooled Limited affordance key restores the shared pool the activate gate reads", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Ghost", "--name", "Sam Vale", "--json")).json!.pilotId;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Cloudbank", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "equip-system", "--pilot", pilot, "--mech", mech.mechId, "--loadout", mech.loadoutId, "--system", "ms_pattern_a_smoke_charges"));
  expectOk(await enc(gm)("add", "--pilot", pilot, "--mech", "0", "--name", "Thrower", "--combatant-id", "atk"));
  expectOk(await enc(gm)("place", "--combatant", "atk", "--to", "5,4"));

  // The key the help and the recreation checklist point at is the affordance key; its Limited 3
  // uses count on the item-level pool, so that is where all three spent charges must land.
  expectOk(await enc(gm)("set-charge", "--combatant", "atk", "--key", "ms_pattern_a_smoke_charges:0", "--uses", "3"));
  expect((await state()).combatants.atk!.current.affordanceState).toEqual({ ms_pattern_a_smoke_charges: { uses: 3 } });

  expectOk(await enc(gm)("activate-unit", "atk"));
  expectRejected(
    await enc(gm)("activate", "atk", "ms_pattern_a_smoke_charges:0", "--site", "5,0"),
    "already spent this action for the encounter",
  );
});

test("set-activation: sets who has acted, whose reaction is spent and a half-spent acting budget; undo restores", async () => {
  await seed();
  expectOk(await enc(gm)("add", "--object", "Crate 2", "--combatant-id", "crate2"));
  const before = (await state()).activation;

  expectOk(
    await enc(gm)(
      "set-activation", "--side", "pc", "--round", "2",
      "--activating", "ev", "--actions", "0", "--move", "3", "--action-uses", "skirmish,quick_tech",
      "--activated", "crate2", "--reactions-spent", "ev",
    ),
  );
  const a = (await state()).activation;
  expect(a.round).toBe(2);
  expect(a.activated).toEqual(["crate2"]);
  expect((a.reactionSlot as Record<string, number>).ev).toBe(0);
  const speed = (await state()).combatants.ev!.base.speed as number;
  // The forced budget records what ev already spent (2 actions, speed − 3 move), so it is not turn-virgin.
  expect(a.turn).toEqual({
    phase: "acting",
    actor: "ev",
    budget: { actions: 0, move: 3, actionUses: { skirmish: 1, quick_tech: 1 }, spent: { actions: 2, move: speed - 3 } },
  });

  // --reactions-spent names exactly the spent set: re-issuing it for nobody refreshes ev's slot.
  expectOk(await enc(gm)("set-activation", "--side", "pc", "--reactions-spent", ""));
  expect(((await state()).activation.reactionSlot as Record<string, number>).ev).toBe(1);

  // The budget flags shape the ACTING unit's budget, so they need one.
  expect((await enc(gm)("set-activation", "--side", "pc", "--actions", "1")).exitCode).not.toBe(0);

  expectOk(await enc(gm)("undo"));
  expectOk(await enc(gm)("undo"));
  expect((await state()).activation).toEqual(before);
});

test("set-activation: a unit rebuilt mid-turn is not turn-virgin, so the Ordnance/Protocol window stays shut", async () => {
  await seed();
  const speed = (await state()).combatants.ev!.base.speed as number;

  // It Skirmished (one action left) but has not moved: the spent action alone closes the window.
  expectOk(await enc(gm)("set-activation", "--side", "pc", "--activating", "ev", "--actions", "1", "--action-uses", "skirmish"));
  let s = (await state()) as unknown as EncounterState;
  expect((s.activation.turn as { budget: unknown }).budget).toEqual({ actions: 1, move: speed, actionUses: { skirmish: 1 }, spent: { actions: 1, move: 0 } });
  expect(isTurnVirgin(s, "ev")).toBe(false);

  // Explicit counters win over the derivation (a grant can absorb a spend: 2 actions left, 1 spent).
  expectOk(await enc(gm)("set-activation", "--side", "pc", "--activating", "ev", "--actions", "2", "--spent-actions", "1", "--spent-move", "0"));
  s = (await state()) as unknown as EncounterState;
  expect((s.activation.turn as { budget: { spent?: unknown } }).budget.spent).toEqual({ actions: 1, move: 0 });
  expect(isTurnVirgin(s, "ev")).toBe(false);

  // No budget flag at all is a fresh turn: no `spent`, window open.
  expectOk(await enc(gm)("set-activation", "--side", "pc", "--activating", "ev"));
  s = (await state()) as unknown as EncounterState;
  expect((s.activation.turn as { budget: Record<string, unknown> }).budget).toEqual({ actions: 2, move: speed });
  expect(isTurnVirgin(s, "ev")).toBe(true);
});

test("set-activation carries a live move-reaction decline through, so the watcher is not re-offered Overwatch", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Ghost", "--name", "Jane Doe", "--json")).json!;
  expectOk(await enc(gm)("add", "--pilot", pilot.pilotId, "--on-foot", "--name", "Mover", "--combatant-id", "mover"));
  expectOk(await enc(gm)("move", "--combatant", "mover", "--to", "0,0"));
  expectOk(await enc(gm)("add", "--npc", "assault", "--tier", "1", "--packs", join(world.dir, "packs"), "--name", "Watcher", "--combatant-id", "watcher"));
  expectOk(await enc(gm)("move", "--combatant", "watcher", "--to", "1,0"));
  expectOk(await enc(gm)("edit-base", "--combatant", "watcher", "--weapon", "mw_assault_rifle"));
  expectOk(await enc(gm)("activate-unit", "mover"));
  expectOk(await enc(gm)("move", "--combatant", "mover", "--to", "2,0", "--choice", "move_checkpoint:overwatch:watcher=decline"));
  const declines = (await state()).activation.moveReactionDeclines;
  expect(declines).toEqual([{ watcherId: "watcher", moverId: "mover", consumerId: "overwatch" }]);

  expectOk(await enc(gm)("set-activation", "--side", "pc", "--activating", "mover", "--actions", "2", "--move", "2"));
  expect((await state()).activation.moveReactionDeclines).toEqual(declines);
});

/** Split one sheet command (`lvtt encounter …`) into argv, honouring the sheet's double quotes. */
function argv(command: string): string[] {
  const out: string[] = [];
  for (const m of command.matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)) out.push(m[1] !== undefined ? m[1].replace(/\\"/g, '"') : m[2]!);
  return out;
}

test("end to end: a re-creation sheet's own commands rebuild an old encounter that --verify then passes", async () => {
  const { checklist, verify } = await import("../../scripts/encounter-recreation-checklist");
  await seed();
  expectOk(await enc(gm)("place", "--combatant", "ev", "--to", "2,2"));
  expectOk(await enc(gm)("place", "--combatant", "crate", "--to", "6,6"));

  // The "old" blob: this encounter's real units, carrying play state the way a pre-v18 file did.
  const live = await state();
  const ev = live.combatants.ev!;
  const old = {
    ...live,
    id: "rebuilt",
    name: "rebuilt",
    schemaVersion: 13,
    gridWidth: 20,
    gridHeight: 16,
    combatants: {
      ...live.combatants,
      ev: {
        ...ev,
        current: { ...ev.current, hp: 5, heat: 2, structure: 3, stress: 2, burn: 1, resources: { ...(ev.current.resources as object), repair_cap: 3, overshield: 2 } },
        statuses: [
          { name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "crate" },
          { name: "Lock On", expiry: { kind: "until_removed" } },
        ],
      },
    },
    activation: {
      ...live.activation,
      round: 2,
      activeSide: "pc",
      activated: ["crate"],
      reactionSlot: { ev: 0 },
      // A live mid-turn budget carries its `spent` counter; the sheet's --spent-* flags restore it.
      turn: { phase: "acting", actor: "ev", budget: { actions: 1, move: 2, actionUses: { skirmish: 1 }, spent: { actions: 1, move: 1 } } },
    },
  };

  // Run every command the sheet names, map first, units next, the turn state last (as it says).
  const sheet = checklist(old, "rebuilt.json");
  const commands = [...sheet.matchAll(/`(lvtt encounter [^`]+)`/g)].map((m) => m[1]!).filter((c) => !c.includes(" scene ") && !c.includes("…"));
  const turn = commands.filter((c) => c.includes(" set-activation "));
  const mechIndex = "0"; // the seeded pilot's only mech
  for (const c of [...commands.filter((x) => !x.includes(" set-activation ")), ...turn]) {
    const args = argv(c.replace(/"<n>"/, mechIndex)).slice(1);
    expectOk(await gm(...args));
  }

  const rebuilt = expectOk(await gm("encounter", "show", "--json", "--encounter", "rebuilt")).json!.state;
  const report = verify(old, rebuilt);
  expect(report.lines.filter((l) => l.includes("DIFF")), report.lines.join("\n")).toEqual([]);
  expect(report.ok).toBe(true);
});
