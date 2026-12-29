/**
 * The npc-content end-to-end proof: a REAL Massif NPC — spawned
 * from the actual purchased `.lcp` fixture through the same `spawnNpc` adapter the
 * CLI's `lvtt encounter add --npc <class> --tier <n>` path uses — deploys into a
 * live encounter and SURVIVES an attack resolution across two synced clients.
 *
 * This closes the loop the manual/unit tiers couldn't: the data path
 * (`loadPackFromZip` → `npc_class` → `spawnNpc`) feeds the authoritative
 * `EncounterRoom`, the authority resolves a scripted-dice attack, and BOTH sockets
 * see the NPC's HP drop (server-authoritative broadcast). The fixture is the bytes
 * a GM actually drops into `<world>/packs/`; the CLI loads the same file (see
 * `cli/src/roster.ts` `loadWorldPacks`) so the ids resolve identically.
 *
 * Deterministic by construction: a `scriptedDiceSource` pins the attack's draws,
 * exactly like the mech-vs-mech `cli/proofs/attack-encounter.test.ts` acceptance run — live play
 * uses a real random source; the seam exists only so this proof is reproducible.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { emptyEncounter } from "@lancer-vtt/domain";
import { scriptedDiceSource, spawnNpc, type NpcClassBlock } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

/** A fake socket that records every decoded message it's sent (mirrors encounterRoom.test.ts). */
class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  last<T extends EncounterServerMessage["type"]>(type: T) {
    const hit = [...this.received].reverse().find((m) => m.type === type);
    return hit as Extract<EncounterServerMessage, { type: T }> | undefined;
  }
}

const FIXTURES = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures");
const V3_LCP = join(FIXTURES, "lancer-npc-data-v3.lcp");

/** The first real NPC class from the v3 pack that spawns a working tier-1 combatant. */
function firstRealNpc(tier: 1 | 2 | 3): { cls: NpcClassBlock; combatant: ReturnType<typeof spawnNpc> } {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const classes = pack.items.npc_class as NpcClassBlock[];
  for (const cls of classes) {
    const r = spawnNpc({ combatantId: `npc-${cls.id}`, npcClass: cls, tier, compendium });
    if (r.ok) return { cls, combatant: r };
  }
  throw new Error("no real NPC class spawned — fixture regression");
}

describe("npc-content e2e — a REAL NPC survives an attack across two synced clients", () => {
  test("spawnNpc resolves the real v3 pack and deploys a working combatant", () => {
    const { cls, combatant } = firstRealNpc(1);
    expect(combatant.ok).toBe(true);
    if (!combatant.ok) return;
    expect(combatant.value.kind).toBe("npc");
    expect(combatant.value.base.maxHp).toBeGreaterThan(0);
    // maxHeat freezes from the real `heatcap` stat — null only for a Biological-signature
    // class (heatcap 0/absent); the first real v3 class (npcc_ace) carries a real heat cap.
    expect(combatant.value.base.maxHeat).toBeGreaterThan(0);
    expect(combatant.value.base.noCrits).toBe(true);
    expect(combatant.value.name).toBe(cls.name ?? cls.id ?? "NPC");
  });

  test("the NPC deploys, takes a scripted-dice hit, survives, and BOTH clients see the HP drop", () => {
    const { combatant } = firstRealNpc(3); // tier 3 = the toughest, so it survives a single hit
    expect(combatant.ok).toBe(true);
    if (!combatant.ok) return;
    // Pin the NPC's evasion low enough that d20=18 is a guaranteed hit, and use a
    // tier-3 (high-HP) class so a single fallback-1d6 strike can't drop it.
    const target = { ...combatant.value, id: "npc", base: { ...combatant.value.base, evasion: 5 } };
    const startHp = target.base.maxHp;
    expect(startHp).toBeGreaterThan(6); // a 1d6 strike can't kill it — it survives

    // d20=18 (vs evasion 5 → hit, <20 not a crit), fallback strike 1d6 = 6 (max).
    const room = new EncounterRoom({ encounterId: "enc-npc", initial: emptyEncounter("enc-npc", "enc-npc"), dice: scriptedDiceSource([18, 6]) });
    const a = new FakeSocket();
    const b = new FakeSocket();
    const aid = room.join(a, "a");
    room.join(b, "b");

    // An attacker mech with a guaranteed-hit bonus, and the real NPC as the target.
    const attacker = {
      id: "atk",
      kind: "mech" as const,
      name: "Attacker",
      base: { maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, save: 10, attackBonus: 0 },
      current: { hp: 15, heat: 0 },
      statuses: [],
    };
    for (const c of [attacker, target]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }

    // Both clients see the deployed NPC at full HP before the attack.
    for (const s of [a, b]) {
      const st = s.last("encounter_change")!.state as ReturnType<typeof emptyEncounter>;
      expect(st.combatants["npc"]!.current.hp).toBe(startHp);
    }

    // The authority resolves the attack (rolls its own dice) and broadcasts.
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "npc" }, accuracy: 0 },
    });

    // The NPC took 6 damage and SURVIVED (HP dropped but stays > 0).
    const after = room.state.combatants["npc"]!.current.hp;
    expect(after).toBe(startHp - 6);
    expect(after).toBeGreaterThan(0);

    // BOTH synced clients see the same authoritative post-attack HP.
    for (const s of [a, b]) {
      const st = s.last("encounter_change")!.state as ReturnType<typeof emptyEncounter>;
      expect(st.combatants["npc"]!.current.hp).toBe(after);
    }
  });
});
