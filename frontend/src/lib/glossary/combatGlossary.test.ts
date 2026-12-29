/**
 * The combat glossary's registry (`projects/combat-glossary.md` 1.1-1.3): every key family resolves
 * through its real source, and the coverage pin, which enumerates the labels the command menu and
 * the mech sheet render from their own exported constants (the way `statusCatalog.test.ts` pins
 * status coverage) and requires an entry behind every one.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { MECH_ACTIONS } from "@lancer-vtt/rules";
import type { CombatantBase } from "@lancer-vtt/domain";
import { COMMAND_MENU_HEAD_TERM, COMMAND_MENU_SECTION_HEADING, COMMAND_MENU_SECTION_TERM } from "../encounter/commandMenu";
import { STATUS_BLURBS } from "../encounter/statusCatalog";
import { descriptiveStatCells } from "../encounter/combatWindows/unitStats";
import { MECH_TRACK_LABELS } from "../encounter/combatWindows/unitVitals";
import { ACTION_COLUMN_TERM } from "../encounter/combatWindows/unitActions";
import { rowCostType } from "../encounter/TokenCommandMenu";
import { ACTION_TYPE_IDS, CARD_IDS, GLOSSARY_CARDS, GLOSSARY_LINES, ROLL_IDS, STAT_IDS, glossaryEntry, type GlossaryKey } from "./combatGlossary";

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(join(ROOT, "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp"))))]);

/** A mech's frozen base with every optional stat present, so the strip renders every cell it can. */
const BASE: CombatantBase = { maxHp: 20, maxHeat: 6, armor: 1, evasion: 8, edef: 8, speed: 4, size: 1, sensors: 10, saveTarget: 11, attackBonus: 1, allegiance: "pc" };

describe("the written lines", () => {
  test.each([...ACTION_TYPE_IDS.map((id) => `type:${id}`), ...STAT_IDS.map((id) => `stat:${id}`), ...ROLL_IDS.map((id) => `roll:${id}`)] as GlossaryKey[])("%s has a title, a kind, a rule and a Core page", (key) => {
    const [family, id] = key.split(":") as ["type" | "stat" | "roll", string];
    const line = (GLOSSARY_LINES[family] as Record<string, { title: string; kind: string; text: string; page: string }>)[id];
    expect(line).toBeDefined();
    expect(line!.page).toMatch(/^Core p\.\d+/);
    expect(line!.text.length).toBeGreaterThan(40);
    expect(glossaryEntry(key)).toEqual({ title: line!.title, kind: line!.kind, text: line!.text });
  });

  test("Difficulty subtracts the highest die, never a flat amount (Core p.13-14)", () => {
    expect(glossaryEntry("roll:difficulty")!.text).toContain("subtract only the highest die");
  });
});

describe("delegated families read their sources, never a copy", () => {
  test.each(Object.keys(STATUS_BLURBS))("status:%s resolves off the status catalog", (name) => {
    const e = glossaryEntry(`status:${name}`)!;
    expect(e.kind).toBe("Status");
    expect(e.text.toLowerCase()).toContain(STATUS_BLURBS[name]!.toLowerCase().slice(1));
  });

  test.each(MECH_ACTIONS.map((a) => [a.id, a] as const))("action:%s resolves off MECH_ACTIONS", (id, a) => {
    expect(glossaryEntry(`action:${id}`)).toEqual({ title: a.name, kind: expect.any(String), text: a.blurb });
  });

  test("tag: reads the compendium's tags.json rule and fills {VAL}", () => {
    const e = glossaryEntry("tag:tg_reliable", { compendium, val: 3 })!;
    expect(e.title).toBe("RELIABLE 3");
    expect(e.kind).toBe("Weapon tag");
    expect(e.text).toContain("3");
    expect(e.text).not.toContain("{VAL}");
  });

  test.each(CARD_IDS.map((id) => `card:${id}` as GlossaryKey))("%s joins its lines, each with a bold lead and a Core page", (key) => {
    const card = GLOSSARY_CARDS[key.slice("card:".length) as (typeof CARD_IDS)[number]];
    for (const line of card.lines) expect(line.page).toMatch(/^Core p\.\d+/);
    const entry = glossaryEntry(key)!;
    expect(entry.title).toBe(card.title);
    expect(entry.text.match(/<p><b>/g)).toHaveLength(card.lines.length);
  });

  test("the heat card's roll line spells out a 1 by stress left (Core p.81)", () => {
    const roll = GLOSSARY_CARDS.heat.lines.find((l) => l.lead === "The roll.")!;
    expect(roll.text).toContain("3+ stress: Exposed");
    expect(roll.text).toContain("2 stress: an ENGINEERING check, Exposed on a pass, meltdown after 1d6 turns on a fail");
    expect(roll.text).toContain("1 stress: meltdown at the end of its next turn");
  });

  test("a key nothing answers is undefined, so <Term> renders it plain", () => {
    expect(glossaryEntry("status:Not A Status")).toBeUndefined();
    expect(glossaryEntry("action:not_an_action")).toBeUndefined();
    expect(glossaryEntry("tag:tg_reliable")).toBeUndefined(); // no compendium in the context
  });
});

describe("coverage pin: every stat and action-type label the combat surface renders has an entry", () => {
  const cases: [string, GlossaryKey | undefined][] = [
    ...descriptiveStatCells(BASE, { grit: true }).map((c): [string, GlossaryKey | undefined] => [`mech sheet stat strip · ${c.label}`, c.term]),
    ...["QUICK", "FULL", "REACTION"].map((title): [string, GlossaryKey | undefined] => [`sheet action column · ${title}`, ACTION_COLUMN_TERM[title]]),
    ...Object.values(MECH_TRACK_LABELS).map((t): [string, GlossaryKey | undefined] => [`mech sheet track · ${t.label}`, t.term]),
    ...(Object.keys(COMMAND_MENU_SECTION_HEADING) as (keyof typeof COMMAND_MENU_SECTION_HEADING)[]).map((s): [string, GlossaryKey | undefined] => [`menu section · ${COMMAND_MENU_SECTION_HEADING[s]}`, COMMAND_MENU_SECTION_TERM[s]]),
    ...Object.entries(COMMAND_MENU_HEAD_TERM).map(([name, k]): [string, GlossaryKey | undefined] => [`menu head · ${name}`, k]),
    ...[
      { protocol: true, free: false, diamonds: 0 },
      { protocol: false, free: true, diamonds: 0 },
      { protocol: false, free: false, diamonds: 1 },
      { protocol: false, free: false, diamonds: 2 },
    ].map((row): [string, GlossaryKey | undefined] => {
      const cost = rowCostType(row)!;
      return [`menu row cost · ${cost.label}`, `type:${cost.type}`];
    }),
  ];

  test.each(cases)("%s", (_label, key) => {
    expect(key).toBeDefined();
    expect(glossaryEntry(key!)).toBeDefined();
  });

  test("the strip carries every cell it has always carried, each with a term", () => {
    expect(descriptiveStatCells(BASE, { grit: true }).map((c) => c.label)).toEqual(["EVA", "E-DEF", "SPD", "ARM", "SIZE", "SENSORS", "SAVE TGT", "GRIT"]);
  });
});
