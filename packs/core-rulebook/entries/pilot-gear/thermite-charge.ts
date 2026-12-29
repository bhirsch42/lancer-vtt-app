import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Thermite Charge (gear, Limited 1): "Thermite Charge (Mine, Burst 1). This charge must be remotely
 * detonated as a quick action. Affected characters must succeed on an Engineering save or take 3
 * Energy AP. Thermal charges automatically hit objects, dealing 10 Energy AP."
 *
 * One quick action with one `deploy_mine`, modeled on HEX Charges' Explosive Mine. The numbers come
 * from `pilot_gear.json`'s `deployables[0].actions` (`decisions/0122`): 3 Energy AP on a failed
 * Engineering save, 10 Energy AP against objects with no save. `burstRadius: 1` appears only in the
 * prose, so it comes from there. `trigger: "remote"` keeps it from proximity-triggering
 * (`mineAdmitsTrigger`, `mine.ts`).
 *
 * `saveAxis` is the full word `"engineering"`: `normalizeSaveAxis` only runs on the auto-derived
 * mine path, and an authored clause reaches `interpretDeployMine` unnormalized, so lancer-data's
 * `"eng"` would ship wrong. The Limited cap is frozen at spawn (`freezePilotGearActionCaps`).
 */
export default {
  id: "pg_thermite_charge",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "deploy_mine",
          name: "Thermite Charge",
          groupId: "thermite_charge",
          trigger: "remote",
          burstRadius: 1,
          saveAxis: "engineering",
          damage: 3,
          damageType: "energy",
          ap: true,
          objectDamage: 10,
        },
      ],
    },
  ],
} satisfies OverlayEntry;
