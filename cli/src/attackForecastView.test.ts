/**
 * `lvtt encounter forecast-attack` (`projects/target-hover-forecast.md` 2.2), off the real-ws tier:
 * the forecast, mask and format run over a real-spawn state and the real shipped sidecar merged
 * the way the server merges it; the verb's own gate (`--viewer` from a player) and its print /
 * exit-code step are driven through the exported handler pieces with a capturing reporter.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { customTerrainCell, applyEncounter, emptyEncounter, squareCell, weaponInstanceKey, type Cell, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { loadSidecarChain, mergeOverlays, parseSidecar, SEED_OVERLAY, spawnMech, spawnNpc, type NpcClassBlock } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { parseArgs } from "./args";
import { forecastAreaAttackReports, forecastAttackReport, type ForecastViewer } from "./attackForecastView";
import { emitAreaForecastAttack, emitForecastAttack, vForecastAttack } from "./encounter-attack-verbs";
import type { EncCtx } from "./encounter-verb-context";
import { EXIT, type Reporter } from "./report";

const ROOT = join(import.meta.dir, "..", "..");
const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(join(ROOT, "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp"))))]);
const SIDECAR = join(ROOT, "packs", "core-rulebook", "sidecar");
const files: Record<string, string> = { "manifest.json": readFileSync(join(SIDECAR, "manifest.json"), "utf8") };
for (const n of readdirSync(join(SIDECAR, "overlay")).filter((f) => f.endsWith(".json"))) files[`overlay/${n}`] = readFileSync(join(SIDECAR, "overlay", n), "utf8");
/** The verb's own pipeline over the served bytes: parseSidecar → loadSidecarChain → mergeOverlays(SEED_OVERLAY, …). */
const OVERLAY = mergeOverlays(SEED_OVERLAY, loadSidecarChain([parseSidecar(files)]));

function pilot(id: string, weaponId: string): PilotData {
  return {
    id, callsign: id, name: id, level: 2, mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 }, skills: {}, talents: {}, licenses: [], coreBonuses: [], gear: [], printedMechs: {},
    mechs: [{ id: "m1", name: "carrier", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [{ type: "Heavy", slots: [{ weaponId }] }] }] }],
    owner: "p1",
  };
}
function placed(c: Combatant, pos: Cell, statuses: string[] = []): Combatant {
  return { ...c, pos, statuses: [...c.statuses, ...statuses.map((name) => ({ name, expiry: { kind: "until_removed" as const } }))] };
}
function npc(id: string, classId: string, optional: string[] = []): Combatant {
  const npcClass = (compendium.list("npc_class") as NpcClassBlock[]).find((c) => c.id === classId)!;
  return unwrap(spawnNpc({ combatantId: id, npcClass, tier: 1, compendium, optionalFeatureIds: optional }));
}

/** A player's mech (slot p1) with an Accurate AMR, shooting a class-tier Assault in soft cover, with a Guardian Aegis beside it. */
function scene(): EncounterState {
  const cs = [
    placed({ ...unwrap(spawnMech({ combatantId: "A", pilotData: pilot("A", "mw_anti_materiel_rifle"), mechIdx: 0, compendium })), name: "Hawk", controllerSlotId: "p1" }, squareCell(0, 0)),
    placed({ ...npc("B", "npcc_assault"), name: "Assault" }, squareCell(3, 0), ["Lock On"]),
    placed({ ...npc("G", "npcc_aegis", ["npcf_guardian_aegis"]), name: "Aegis" }, squareCell(4, 0)),
  ];
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell: squareCell(1, 0), terrain: customTerrainCell({ cover: "soft" }) })).state;
}

const GM: ForecastViewer = { role: "gm", viewerSlot: null };
const PLAYER: ForecastViewer = { role: "player", viewerSlot: "p1" };

function report(state: EncounterState, viewer: ForecastViewer, over: { weapon?: string; tech?: boolean } = {}) {
  const weapon = over.weapon ?? weaponInstanceKey(state.combatants.A!.base.weapons![0]!);
  return forecastAttackReport({ state, overlay: OVERLAY, viewer, attack: { attackerId: "A", targetId: "B", weapon, ...(over.tech ? { tech: true } : {}) } });
}

/** A reporter that captures stdout/stderr lines instead of printing them. */
function capture(json = false): { r: Reporter; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    r: {
      out(human, value) {
        if (json) return void out.push(JSON.stringify(value));
        const log = console.log;
        console.log = (...a: unknown[]) => void out.push(a.join(" "));
        try {
          human();
        } finally {
          console.log = log;
        }
      },
      fail(message, code) {
        err.push(message);
        return code;
      },
    },
  };
}

describe("forecast-attack — the GM's unmasked view", () => {
  test("names every source in receipt grammar, the real Evasion, hit chance, and the damage modifiers", () => {
    const s = scene();
    const r = report(s, GM);
    if (!r.ok) throw new Error(r.illegal);
    const b = s.combatants.B!.base;
    // Accurate +1, Lock On +1, Guardian −1 (soft cover upgraded to hard), soft cover −1 → net 0.
    expect(r.lines[0]).toBe("STRAIGHT ROLL net:  Accurate +1 · Lock On +1 · Guardian −1 via Aegis · soft cover −1");
    // Net 0: no accuracy dice in the roll.
    expect(r.lines[1]).toBe(`1d20 ${r.forecast.bonus >= 0 ? "+" : "−"}${Math.abs(r.forecast.bonus)}   vs EVASION ${b.evasion}`);
    expect(r.lines[2]).toMatch(/^HIT \d+%  CRIT \d+%$/);
    expect(r.lines[3]).toBe(`AP: ignores ARMOR ${b.armor}`);
    expect(r.lines).toContain("may consume Lock On for its +1 (you are asked before the roll)");
  });
});

describe("forecast-attack — a player's view of a class-tier hostile", () => {
  test("the stat block is ?? and the Aegis's Guardian shows as the sentinel, its −1 kept", () => {
    const r = report(scene(), PLAYER);
    if (!r.ok) throw new Error(r.illegal);
    expect(r.lines[0]).toBe("STRAIGHT ROLL net:  Accurate +1 · Lock On +1 · undisclosed feature −1 via Aegis · soft cover −1");
    expect(r.lines[1]).toMatch(/vs EVASION \?\?$/);
    expect(r.lines[2]).toBe("HIT ??  CRIT ??");
    expect(r.lines[3]).toBe("AP: ignores ARMOR   RESIST ??  IMMUNE ??   OVERSHIELD ??");
  });

  test("--json prints the masked forecast", () => {
    const c = capture(true);
    const r = report(scene(), PLAYER);
    expect(emitForecastAttack(c, { report: r, attackerName: "Hawk", targetName: "Assault", viewerSlot: "p1" })).toBe(EXIT.ok);
    const printed = JSON.parse(c.out[0]!) as { forecast: { defence: { value: unknown }; hitChance: unknown } };
    expect(printed.forecast.defence.value).toBe("unknown");
    expect(printed.forecast.hitChance).toBe("unknown");
  });
});

describe("forecast-attack — a tech Invade", () => {
  test("rolls vs E-DEF, takes no cover and deals no weapon damage", () => {
    const s = scene();
    const r = report(s, GM, { weapon: "act_invade", tech: true });
    if (!r.ok) throw new Error(r.illegal);
    // Lock On alone: no cover term (tech ignores cover), and no Accurate — the AMR is the Hawk's
    // first weapon, but a tech attack is not an attack made with it (`tech-attack-inherits-weapon-tags`).
    // The control is the GM-view case above: the same scene's AMR shot still names Accurate +1.
    expect(r.lines[0]).toBe("+1 ACC net:  Lock On +1");
    expect(r.lines[1]).toMatch(new RegExp(`vs E-DEF ${s.combatants.B!.base.edef}$`));
    expect(r.lines).toContain("no weapon damage");
  });
});

describe("forecast-attack — illegal and rejected", () => {
  test("an illegal pairing exits failed with the reason", () => {
    const c = capture();
    const r = report(scene(), GM, { weapon: "no_such_weapon" });
    expect(emitForecastAttack(c, { report: r, attackerName: "Hawk", targetName: "Assault", viewerSlot: undefined })).toBe(EXIT.failed);
    expect(c.err).toEqual(['forecast-attack: illegal — Hawk has no weapon "no_such_weapon"']);
  });

  test("--viewer from a player is refused before anything is read", async () => {
    const c = capture();
    const ctx: EncCtx = { json: false, url: "ws://127.0.0.1:1/ws/encounter", encounterId: "enc", actorId: "p1", token: "t", credential: { slotId: "p1" }, env: {}, r: c.r };
    const rc = await vForecastAttack(parseArgs(["encounter", "forecast-attack", "--attacker", "A", "--target", "B", "--viewer", "p2"]), ctx);
    expect(rc).toBe(EXIT.usage);
    expect(c.err[0]).toContain("--viewer is GM-only");
  });
});

describe("forecast-attack --cell — an area weapon, per caught target (event-engine-to-hit 5.3)", () => {
  /** An RPG (Blast 2) aimed at (4,0): it catches the Assault and the Aegis, not the shooter. */
  function areaScene(): EncounterState {
    const cs = [
      placed({ ...unwrap(spawnMech({ combatantId: "A", pilotData: pilot("A", "mw_rocket_propelled_grenade"), mechIdx: 0, compendium })), name: "Hawk", controllerSlotId: "p1" }, squareCell(0, 0)),
      placed({ ...npc("B", "npcc_assault"), name: "Assault" }, squareCell(3, 0)),
      placed({ ...npc("G", "npcc_aegis"), name: "Aegis" }, squareCell(5, 0)),
    ];
    let s = emptyEncounter("enc", "Arena", "2d-square");
    for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
    return s;
  }

  test("one block per caught target, in catch order, each its own forecast", () => {
    const s = areaScene();
    const weapon = weaponInstanceKey(s.combatants.A!.base.weapons![0]!);
    const reports = forecastAreaAttackReports({ state: s, overlay: OVERLAY, viewer: GM, attack: { attackerId: "A", weapon, accuracy: 0, cell: squareCell(4, 0) } });
    expect(reports.map((r) => r.targetId)).toEqual(["B", "G"]);
    const c = capture();
    expect(emitAreaForecastAttack(c, { state: s, reports, attackerName: "Hawk", cellText: "4,0", viewerSlot: undefined })).toBe(EXIT.ok);
    expect(c.out[0]).toBe("forecast: Hawk → area at 4,0, 2 caught");
    expect(c.out[1]).toBe("  Assault");
    expect(c.out.indexOf("  Aegis")).toBeGreaterThan(1);
    expect(c.out.filter((l) => /^ {4}HIT \d+%  CRIT \d+%$/.test(l))).toHaveLength(2);
  });

  test("an area that catches no one fails, rather than printing an empty forecast", () => {
    const s = areaScene();
    const weapon = weaponInstanceKey(s.combatants.A!.base.weapons![0]!);
    const reports = forecastAreaAttackReports({ state: s, overlay: OVERLAY, viewer: GM, attack: { attackerId: "A", weapon, accuracy: 0, cell: squareCell(9, 9) } });
    const c = capture();
    expect(emitAreaForecastAttack(c, { state: s, reports, attackerName: "Hawk", cellText: "9,9", viewerSlot: undefined })).toBe(EXIT.failed);
    expect(c.err[0]).toContain("catches no one");
  });
});
