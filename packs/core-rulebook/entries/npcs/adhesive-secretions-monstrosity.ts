import { onHit, status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Adhesive Secretions (Monstrosity, optional mutation, Trait), Core p.325: "[rules text omitted]
 *
 * ."
 *
 * One attacker-side on-hit clause (the Monstrosity is the one dealing damage, so this rides its own
 * hit gather, not the damaged character's `on: "damage"` window). It fires on every attack the
 * Monstrosity makes, capped once per round by `consumeResourceOnApply`, and forces an ENGINEERING
 * save against the Monstrosity's own save target (no `dc`: `defaultSaveDc` is
 * `attacker.base.saveTarget`); a failure is SLOWED for the scene. RAW gives a pass nothing.
 *
 * Three divergences, each told to the GM by an advisory:
 * - it fires on a hit, not on damage dealt: the attack event carries no damage number, so a hit
 *   that Armor or Resistance reduces to 0 still forces the save (`attack_damage_dealt_match`);
 * - the cap is per round, not per turn (it is authored with no `per`, so it resets at
 *   `round_start`), so an Elite/Ultra Monstrosity with extra turns, or one that damages someone off
 *   its own turn, under-fires (`turn_grain_resource_cap`). `ResourceCap` has since gained
 *   `per: "turn"`, which refills at every turn start, anyone's; moving this entry onto it is a
 *   ledgered behaviour change nobody has made yet. `firstAttackThisTurn` was rejected because a missed
 *   first swing would forfeit the turn, and a `who: "source"` turn-end latch because one minted
 *   off-turn would block the Monstrosity's next turn;
 * - nothing expires a status on HP regain, so SLOWED runs to the scene's end (RAW's own second
 *   bound: it can end late, never early) and the `on_fail` advisory tells the GM to clear it on
 *   any heal (`status_expiry_until_hp_regained`).
 *
 * The compendium's own `add_status: [{id: "slow"}]` is inert display data.
 */
export default {
  id: "npcf_adhesive_secretions_monstrosity",
  effects: [
    onHit(
      [
        {
          op: "advisory",
          message:
            "ADHESIVE SECRETIONS: RAW is \"the FIRST CHARACTER DAMAGED by the Monstrosity EACH TURN\". Two divergences are live here, both deliberate and neither faked. (1) TRIGGER — this fires on the first HIT, not on the first character actually dealt damage. There is no settled-damage fact on the attack event (AttackMatch carries `hit`; the damage chain runs BEFORE this fire but its total is never threaded onto the event), so a hit fully absorbed by ARMOR or RESISTANCE still forces this save (demand attack_damage_dealt_match). (2) CADENCE — the once-per gate is per ROUND, not per TURN: `consumeResourceOnApply` resets on the fired `round_start`. Identical in practice for a stock Monstrosity (the class block prints activations: 1), but an ELITE or ULTRA Monstrosity takes two or more turns each round and gets ONE trigger per round where RAW gives it one per TURN, and a Monstrosity that damages someone during another character's turn has already spent this round's trigger. GM: force the ENGINEERING save by hand in those cases (demand turn_grain_resource_cap).",
        },
        {
          op: "force_save",
          actor: "target",
          cause: "adhesive_secretions",
          stat: "engineering",
          on_fail: [
            status("Slowed").add("target", { kind: "scene" }),
            {
              op: "advisory",
              message:
                "ADHESIVE SECRETIONS: RAW's SLOWED lasts \"until the target regains any HP, OR for the rest of the scene\". Only the second half is mechanized — the status carries a scene-grain expiry (RAW's own stated fallback for this exact feature) and NO expiry token watches HP regain (demand status_expiry_until_hp_regained). GM: the moment this character regains ANY HP — a REPAIR, a heal, anything — clear SLOWED by hand; the engine will otherwise hold it to the end of the scene.",
            },
          ],
        },
      ],
      { consumeResourceOnApply: { key: "npcf_adhesive_secretions_monstrosity", max: 1 } },
    ),
  ],
} satisfies OverlayEntry;
