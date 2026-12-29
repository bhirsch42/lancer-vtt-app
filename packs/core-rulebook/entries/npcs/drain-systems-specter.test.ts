/**
 * Entry test — `npcf_drain_systems_specter` (Core p.315, optional Tech, Full Tech, +2/+4/+6). The fixture nests `attack: "tech"` in the effect a hit applies, so
 * the feature is now a real tech attack whose hit lands the entry's `onHit` clause (`npc-gaps`
 * 2.14). The drive is `../_helpers/npc-tech-hit.ts`; the module's doc carries the RAW and what stays
 * GM-ruled.
 */
import { describe } from "bun:test";
import { npcTechHitTests } from "../_helpers/npc-tech-hit";

describe("npcf_drain_systems_specter", () => {
  npcTechHitTests({
    entryId: "npcf_drain_systems_specter",
    classId: "npcc_specter",
    optional: true,
    frozen: { activation: "full_tech", attackBonus: 2 },
    status: "Stunned",
    until: { kind: "until_removed" },
    advisory: "DRAIN SYSTEMS:",
  });
});
