import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/** Unarmed Plant (Terraforming Rig, Trait): "The rig mounts no weapons whatsoever. … It cannot make attacks." */
export default {
  id: "npcf_unarmed_plant",
  effects: [modifier({ cannotAttack: true })],
} satisfies OverlayEntry;
