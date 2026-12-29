import { onHit, status, type OverlayEntry } from "@lancer-vtt/rules";
import { KRAUL_IMPALED_STATUS, KRAUL_LINE_STATUS } from "@lancer-vtt/domain";

/**
 * Kraul Rifle (`mw_kraul_rifle`, Long Rim, Atlas LL1), Main CQB, Range 8, 1d6 Kinetic, Inaccurate.
 * On hit: "your target is impaled by this weapon's harpoon-like projectile. Any time after your
 * target takes any action or movement during their next turn, you can reel in the line and boost as
 * a reaction, moving toward that target by the most direct route possible. They must then pass a
 * HULL save or be knocked PRONE; succeed or fail, this effect ends. The line snaps if your target
 * teleports."
 *
 * The hit plants both ends of the line, each until the end of the target's next turn: `Kraul
 * Impaled` on the target, sourced by the attacker, and `Kraul Line` on the attacker, partnered to
 * the target. The reel-in is the `Kraul Line` status's reaction (`Kraul Line#Reel In`). A teleport
 * by the target removes both (`kraulLineSnapSteps`). An impale landed during the target's own turn
 * (an Overwatch shot) is stamped with that turn, so it lasts through, and is reeled in on, the
 * target's following turn.
 */
export default {
  id: "mw_kraul_rifle",
  effects: [
    onHit([
      status(KRAUL_IMPALED_STATUS).add("target", { kind: "turn", edge: "end", who: "target" }),
      { ...status(KRAUL_LINE_STATUS).add("self", { kind: "turn", edge: "end", who: "partner" }), partner: "target" },
    ]),
  ],
} satisfies OverlayEntry;
