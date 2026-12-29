/**
 * Entry test — `npcf_chain_witch` (Core p.320, optional Tech, Quick Tech, +2/+4/+6). The fixture nests `attack: "tech"` in the effect a hit applies, so
 * the feature is now a real tech attack whose hit lands the entry's `onHit` clause (`npc-gaps`
 * 2.14). The drive is `../_helpers/npc-tech-hit.ts`; the module's doc carries the RAW and what stays
 * GM-ruled.
 */
import { describe } from "bun:test";
import { npcTechHitTests } from "../_helpers/npc-tech-hit";

describe("npcf_chain_witch", () => {
  npcTechHitTests({
    entryId: "npcf_chain_witch",
    classId: "npcc_witch",
    optional: true,
    frozen: { activation: "quick_tech", attackBonus: 2 },
    status: "Chained",
    until: { kind: "scene" },
    advisory: "CHAIN:",
  });
});
