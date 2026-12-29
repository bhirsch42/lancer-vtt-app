import { modifier, status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * `Forge Clamped` — the marker `ms_forge_clamps` plants. While it holds, the clamper is immune to
 * forced movement (RAW's "Immunity to Knockback"; a pull is refused too) and to Prone. Its protocol,
 * Release clamp, takes the marker off with the Immobilized the clamper gave itself.
 */
export default {
  id: "Forge Clamped",
  effects: [
    modifier({ immunity: [{ kind: "forced_move" }, { kind: "status", name: "Prone" }] }),
    { kind: "action", activation: "protocol", name: "Release clamp", effect: [status("Forge Clamped").remove("self"), { op: "remove_status_from_source", status: "Immobilized" }] },
  ],
} satisfies OverlayEntry;
