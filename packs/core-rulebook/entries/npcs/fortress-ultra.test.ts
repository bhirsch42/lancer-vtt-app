/**
 * Entry test — `npcf_fortress_ultra`: +3 Accuracy on SYSTEMS saves and +3 Difficulty on tech attacks against
 * the carrier (`npc-gaps` 1.4). The drive is `../_helpers/npc-roll-accuracy.ts`.
 */
import { describe } from "bun:test";
import { systemsHardeningTests } from "../_helpers/npc-roll-accuracy";

describe("npcf_fortress_ultra", () => {
  systemsHardeningTests({ entryId: "npcf_fortress_ultra", spawn: { classId: "npcc_assault", templateIds: ["npct_ultra"], optional: ["npcf_fortress_ultra"] }, n: 3 });
});
