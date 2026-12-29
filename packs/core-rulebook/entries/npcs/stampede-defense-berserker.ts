import { modifier, not, or, status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Stampede Defense (Berserker, Trait), Core p.293: "[rules text omitted]
 * ."
 *
 * One modifier: Resistance to all damage unless any of the six named statuses is on the
 * Berserker. `has_status` matches the literal status name only, so it does not reach the engine's
 * composite "functionally Stunned/Slowed" helpers (`isStunned` also covers Shut Down, `isSlowed`
 * also covers Prone): a Shut Down or Prone Berserker still resists. RAW names only the six literal
 * conditions, so this is not a demand.
 */
const BREAKERS = ["Impaired", "Stunned", "Immobilized", "Shredded", "Slowed", "Exposed"];

export default {
  id: "npcf_stampede_defense_berserker",
  effects: [modifier({ resistance: "all" }, { when: not(or(...BREAKERS.map((s) => status(s).isOn()))) })],
} satisfies OverlayEntry;
