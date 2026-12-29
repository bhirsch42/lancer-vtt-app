/**
 * Entry test — `npcf_hardened_target_priest`: +1 Accuracy on SYSTEMS saves and +1 Difficulty on tech attacks against
 * the carrier (`npc-gaps` 1.4). The drive is `../_helpers/npc-roll-accuracy.ts`.
 */
import { describe } from "bun:test";
import { systemsHardeningTests } from "../_helpers/npc-roll-accuracy";

describe("npcf_hardened_target_priest", () => {
  systemsHardeningTests({ entryId: "npcf_hardened_target_priest", spawn: { classId: "npcc_priest" }, n: 1 });
});
