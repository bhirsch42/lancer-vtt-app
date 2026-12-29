/**
 * Entry test — `npcf_fortress_priest`: +2 Accuracy on SYSTEMS saves and +2 Difficulty on tech attacks against
 * the carrier (`npc-gaps` 1.4). The drive is `../_helpers/npc-roll-accuracy.ts`.
 *
 * Fortress raises the Priest's base Hardened Target from +1 to +3, so the save reads +3 with both entries and +1 with Hardened Target alone.
 */
import { describe } from "bun:test";
import { systemsHardeningTests } from "../_helpers/npc-roll-accuracy";

describe("npcf_fortress_priest", () => {
  systemsHardeningTests({ entryId: "npcf_fortress_priest", spawn: { classId: "npcc_priest", optional: ["npcf_fortress_priest"] }, n: 2, also: ["npcf_hardened_target_priest"], total: 3, without: 1 });
});
