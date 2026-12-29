/**
 * Entry test — `npcf_fortress_specter`: +3 Accuracy on SYSTEMS saves and +3 Difficulty on tech attacks against
 * the carrier (`npc-gaps` 1.4). The drive is `../_helpers/npc-roll-accuracy.ts`.
 */
import { describe } from "bun:test";
import { systemsHardeningTests } from "../_helpers/npc-roll-accuracy";

describe("npcf_fortress_specter", () => {
  systemsHardeningTests({ entryId: "npcf_fortress_specter", spawn: { classId: "npcc_specter", optional: ["npcf_fortress_specter"] }, n: 3 });
});
