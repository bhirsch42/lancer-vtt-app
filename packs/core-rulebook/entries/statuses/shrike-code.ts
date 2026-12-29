import { onAttack, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Shrike Code: the status Neurospike's Shrike Code plants (`ms_neurospike`). "Until the end of the
 * target's next turn, they first take 2 heat whenever they attack." An attacker-side clause on the
 * declared fire, so the heat lands before the d20, on every attack the carrier makes, tech included.
 */
export default {
  id: "Shrike Code",
  effects: [onAttack({ phase: "declared" }, [{ op: "add_heat", target: "self", amount: 2 }])],
} satisfies OverlayEntry;
