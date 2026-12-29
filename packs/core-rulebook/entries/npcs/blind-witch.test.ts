/**
 * Entry test — `npcf_blind_witch` (Core p.320, base Tech, Quick Tech, Recharge 4+, +1/+2/+3, +1 Accuracy). The fixture nests `attack: "tech"` in the effect a hit applies, so
 * the feature is now a real tech attack whose hit lands the entry's `onHit` clause (`npc-gaps`
 * 2.14). The drive is `../_helpers/npc-tech-hit.ts`; the module's doc carries the RAW and what stays
 * GM-ruled; Blind leaves nothing to the GM (the engine enforces Blinded's sight cut), so a hit raises
 * no advisory.
 */
import { describe } from "bun:test";
import { npcTechHitTests } from "../_helpers/npc-tech-hit";

describe("npcf_blind_witch", () => {
  npcTechHitTests({
    entryId: "npcf_blind_witch",
    classId: "npcc_witch",
    frozen: { activation: "quick_tech", attackBonus: 1, accuracy: 1 },
    status: "Blinded",
    until: { kind: "turn", edge: "end", who: "target" },
  });
});
