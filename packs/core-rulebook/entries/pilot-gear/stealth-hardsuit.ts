import { status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Stealth Hardsuit (armor): "As a quick action, pilots wearing stealth hardsuits can become
 * Invisible. They cease to be Invisible if they take any damage." Stat block: evasion 8,
 * E-Defense 8, speed 4 (replace), folded at construction (`compute.ts`).
 *
 * The quick action grants Invisible `until_removed`: RAW gives it no turn-bound expiry (unlike
 * Active Camouflage). It is authored under the bare id; `gatherActions`' composite-to-bare fallback
 * (`effects/loader.ts`) resolves the granted `pg_stealth_hardsuit:0` to it.
 *
 * An automatic damage clause removes Invisible (`decisions/0166`, `decisions/0175`): on attack
 * damage through `compileAutomaticOutcome` (a hit, a Reliable miss's floor, and Sniper's Mark's
 * structure substitution), and on every non-attack damage emitter through `resolveDamageTrigger`
 * (its doc comment carries the site audit). Still narrower than RAW's "any damage": attack damage
 * while no turn is in progress (the attack path's phase gate), and damage dealt by an effect atom
 * or re-typed heat (`projects/damage-family-inside-interpret-effect.md`).
 */
const invisible = status("Invisible");

export default {
  id: "pg_stealth_hardsuit",
  effects: [
    { kind: "action", activation: "quick", effect: [invisible.add("self", UNTIL_REMOVED)] },
    { kind: "triggered", on: "damage", effect: [invisible.remove()] },
  ],
} satisfies OverlayEntry;
