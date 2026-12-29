/**
 * Entry test — `npcf_hardened_target_exotic`: +1 Accuracy on SYSTEMS saves and +1 Difficulty on tech attacks against
 * the carrier (`npc-gaps` 1.4). The drive is `../_helpers/npc-roll-accuracy.ts`.
 */
import { describe } from "bun:test";
import { systemsHardeningTests } from "../_helpers/npc-roll-accuracy";

describe("npcf_hardened_target_exotic", () => {
  systemsHardeningTests({ entryId: "npcf_hardened_target_exotic", spawn: { classId: "npcc_assault", templateIds: ["npct_exotic"] }, n: 1 });
});
