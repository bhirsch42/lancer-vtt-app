/**
 * Entry test — `mw_shatterhead_colony_missiles`: "The final attack roll for this weapon can never be
 * affected by difficulty."
 *
 * A Shatterhead shot by an Impaired attacker at a target in hard cover rolls with no Difficulty dice
 * (the scripted stream holds only the d20, so a Difficulty die would exhaust it); the same shot
 * with another launcher rolls 2 Difficulty (and draws two d6). Accuracy still counts: a +1 from the
 * GM's `accuracy` survives. The control: the entity out of the overlay rolls the Difficulty.
 */
import { describe, expect, test } from "bun:test";
import { squareCell, type ToHitStep, type WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, type OverlayEntry } from "@lancer-vtt/rules";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "mw_shatterhead_colony_missiles";
const SHATTERHEAD: WeaponProfile = { id: ENTITY_ID, name: "Shatterhead Colony Missiles", type: "Launcher", mount: "Main", damage: { count: 1, sides: 3, bonus: 1, type: "energy" }, range: [{ kind: "range", val: 15 }], ap: false, overkill: false, reliable: 0 };
const LAUNCHER: WeaponProfile = { ...SHATTERHEAD, id: "mw_other_launcher", name: "Other Launcher" };
const OVERLAY: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };

/** A (Impaired: Difficulty 1) fires at B (in the open; the shot itself carries Difficulty 1 more through `accuracy: -1`). */
const field = () =>
  arena(
    combatant("A", { pos: squareCell(0, 0), weapons: [SHATTERHEAD, LAUNCHER], statuses: [{ name: "Impaired", expiry: { kind: "until_removed" } }] }),
    combatant("B", { allegiance: "npc", pos: squareCell(5, 0), evasion: 5 }),
  );
const fire = (args: { weapon: string; accuracy: number; dice: number[]; overlay?: Record<string, OverlayEntry> }) =>
  resolvedOrThrow(resolve({ state: field(), intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: args.weapon, accuracy: args.accuracy }, input: diceInputSource(scriptedDiceSource(args.dice)), actorId: "A", effects: { overlay: args.overlay ?? OVERLAY } }));
const toHit = (r: ReturnType<typeof fire>) => r.command.steps.find((s): s is ToHitStep => s.op === "to_hit")!;

describe("mw_shatterhead_colony_missiles — the attack roll ignores Difficulty", () => {
  test("Impaired and a -1 shot: the Shatterhead draws no Difficulty die", () => {
    expect(toHit(fire({ weapon: ENTITY_ID, accuracy: -1, dice: [15, 2] })).accuracy).toBe(0);
  });

  test("another launcher, same shot: 2 Difficulty, two d6 drawn, the higher subtracted", () => {
    expect(toHit(fire({ weapon: LAUNCHER.id, accuracy: -1, dice: [15, 3, 5, 2] })).accuracy).toBe(-5);
  });

  test("Accuracy still counts: a +1 shot while Impaired rolls +1 on the Shatterhead", () => {
    expect(toHit(fire({ weapon: ENTITY_ID, accuracy: 1, dice: [15, 4, 2, 2] })).accuracy).toBe(4);
  });

  test("CONTROL — the entity out of the overlay rolls the Difficulty", () => {
    expect(toHit(fire({ weapon: ENTITY_ID, accuracy: -1, dice: [15, 3, 5, 2], overlay: SEED_OVERLAY })).accuracy).toBe(-5);
  });
});
