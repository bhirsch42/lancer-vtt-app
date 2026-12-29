/**
 * The **rendered** COMMS attack card (`comms-attack-reaction-cards` Phase 3): single hit / crit /
 * miss, a class-tier hostile's redacted card, a Blast over three targets, an Invade, a two-shot
 * Barrage with a Brace outcome between its shots, and an old feed entry that predates `about.shot`.
 * Read off the real DOM of {@link ResultCard} and COMMS's {@link FeedList}, over recorded step
 * lists shaped like the engine's.
 *
 * Mirrors `DecisionCard.render.test.tsx`'s happy-dom discipline: register the DOM globals before
 * any hoisted react import, and unregister in a matched pair.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { redactUndisclosedSteps, type ResolutionAbout, type ResolvedStep } from "@lancer-vtt/domain";
import { resolutionNote, type FeedEntry, type SystemFeedEntry } from "@lancer-vtt/shared";
import { BRACE_IN_CHAIN, GAME_NIGHT_CHAIN_FEED, GAME_NIGHT_CHAIN_LINKED_STEPS } from "../../../../packages/rules/src/encounter/narrate/chain.fixtures";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ResultCard } = await import("./ResultCard");
const { FeedList } = await import("../../routes/home/CommsApp");

const NAMES: Record<string, string> = {
  lrb: "Little Red Bus",
  gob: "Goblin-3",
  ronin: "Ronin",
  gol: "Goliath",
  asl: "Assault",
  star: "Starfighter",
  cara: "Carapace",
};
const nameOf = (id: string) => NAMES[id] ?? id;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});

function render(el: ReturnType<typeof createElement>): HTMLElement {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(el));
  return host;
}

/** Unmount the current render so a test can mount a second one (afterEach cleans up the last). */
function remountClean(): void {
  act(() => root?.unmount());
  host?.remove();
}

function card(steps: ResolvedStep[], about?: ResolutionAbout, warnings?: string[]): HTMLElement {
  return render(createElement(ResultCard, { steps, nameOf, kind: "attack", ...(about ? { about } : {}), ...(warnings ? { warnings } : {}) })).querySelector<HTMLElement>(".ac")!;
}

const text = (el: Element, sel: string) => el.querySelector(sel)?.textContent;
const texts = (el: Element, sel: string) => [...el.querySelectorAll(sel)].map((e) => e.textContent);
/** A headline's text with its attack mark read as `[sword]` / `[crosshairs]`, after checking the mark's accessible name. */
function titleText(title: Element): string {
  const copy = title.cloneNode(true) as Element;
  for (const mark of copy.querySelectorAll(".ac-arrow")) {
    expect(mark.getAttribute("aria-label")).toBe("attacks");
    mark.replaceWith(` [${mark.querySelector("svg")?.getAttribute("data-icon")}] `);
  }
  return copy.textContent ?? "";
}
const title = (el: Element) => titleText(el.querySelector(".ac-title")!);
const titles = (el: Element) => [...el.querySelectorAll(".ac-title")].map(titleText);
const toggle = (el: Element) => el.querySelector<HTMLButtonElement>(".ac-toggle")!;
const breakdown = (el: Element) => el.querySelector<HTMLElement>(".ac-breakdown")!;

type ToHit = Extract<ResolvedStep, { op: "to_hit" }>;
/** A to-hit by Little Red Bus unless `attacker` says otherwise; `bonus` is whatever closes `d20` to `total`. */
function toHit(t: Pick<ToHit, "target" | "d20" | "total" | "defense" | "result"> & Partial<ToHit>): ToHit {
  return { op: "to_hit", attacker: "lrb", accuracy: 0, bonus: t.total - t.d20, vs: "evasion", ...t };
}
type Damage = Extract<ResolvedStep, { op: "damage" }>;
/** A kinetic weapon hit rolling `pre`, reduced to `final` by armor unless the extras say otherwise. */
function dmg(d: { target: string; pre: number; final: number; weapon: string } & Partial<Damage>): ResolvedStep {
  const { target, pre, final, weapon, ...extra } = d;
  return { op: "damage", dtype: "kinetic", dice: [pre], sides: 6, bonus: 0, preMitigation: pre, ap: false, armor: pre - final, resisted: false, final, crit: false, target, source: { kind: "weapon", name: weapon }, ...extra };
}

const AMR: ResolutionAbout = { actor: "lrb", action: "skirmish", weapon: { name: "Anti-Materiel Rifle" }, targets: ["gob"] };

describe("AttackCard — a single shot", () => {
  const HIT: ResolvedStep[] = [
    toHit({
      target: "gob", d20: 14, total: 21, defense: 8, result: "hit", accuracy: 3,
      statusAccuracy: { intent: 0, attacker: 1, target: 0 },
      accuracyContributions: [{ name: "tg_accurate", carrier: "lrb", side: "attacker", value: 1 }],
    }),
    dmg({ target: "gob", pre: 6, final: 5, weapon: "Anti-Materiel Rifle" }),
    { op: "hp_delta", target: "gob", delta: -5 },
  ];

  test("collapsed: `Actor [crosshairs] Target`, a filled HIT stamp, one big `5 KIN`, and `<weapon> · 21 beats EVA 8`", () => {
    const c = card(HIT, AMR);
    expect(title(c)).toBe("Little Red Bus [crosshairs] Goblin-3");
    expect(text(c, ".ac-stamp")).toBe("HIT");
    expect(c.querySelector(".ac-stamp")!.classList.contains("ac-stamp-hit")).toBe(true);
    expect(text(c, ".ac-dmg")).toBe("5 KIN");
    expect(text(c, ".ac-sub")).toBe("Anti-Materiel Rifle · 21 beats EVA 8");
  });

  test("a GM-forced shot (`about.forced`, decisions/0209) wears the GM OVERRIDE chip; an ordinary one has none", () => {
    expect(card(HIT, AMR).querySelector(".ac-override")).toBeNull();
    remountClean();
    expect(text(card(HIT, { ...AMR, forced: true }), ".ac-override")).toBe("GM OVERRIDE");
  });

  test("the whole glance is one button, collapsed by default; the breakdown is in the DOM but hidden", () => {
    const c = card(HIT, AMR);
    expect(toggle(c).getAttribute("aria-expanded")).toBe("false");
    expect(toggle(c).getAttribute("aria-controls")).toBe(breakdown(c).id);
    expect(breakdown(c).hidden).toBe(true);
    // Hidden, yet readable: the story line and receipt stay in the DOM for anything reading text.
    expect(breakdown(c).textContent).toContain("Little Red Bus fires the Anti-Materiel Rifle at Goblin-3");
  });

  test("a click opens the breakdown: the 58px-label grid over the structured receipt, accuracy sources as chips", () => {
    const c = card(HIT, AMR);
    act(() => toggle(c).click());
    expect(toggle(c).getAttribute("aria-expanded")).toBe("true");
    expect(breakdown(c).hidden).toBe(false);
    const rows = [...c.querySelectorAll(".ac-row")].map((r) => [text(r, ".ac-cell-label"), text(r, ".ac-cell-value")]);
    expect(rows).toEqual([
      ["TO HIT", "21"],
      ["ACC +1", ""],
      ["DAMAGE", "6"],
      ["ARMOR", "5"],
      ["RESULT", ""],
    ]);
    expect(texts(c, ".ac-source")).toEqual(["Accurate +1"]);
    act(() => toggle(c).click());
    expect(breakdown(c).hidden).toBe(true);
  });

  test("the word 'receipt' appears nowhere on the card", () => {
    expect(card(HIT, AMR).textContent!.toLowerCase()).not.toContain("receipt");
  });

  test("a crit: the CRIT stamp (filled yellow)", () => {
    const c = card([toHit({ target: "gob", d20: 20, total: 27, defense: 8, result: "crit" }), dmg({ target: "gob", pre: 9, final: 9, weapon: "Anti-Materiel Rifle", crit: true }), { op: "hp_delta", target: "gob", delta: -9 }], AMR);
    expect(text(c, ".ac-stamp")).toBe("CRIT");
    expect(c.querySelector(".ac-stamp")!.classList.contains("ac-stamp-crit")).toBe(true);
    expect(text(c, ".ac-dmg")).toBe("9 KIN");
  });

  test("a miss: the outlined MISS stamp and a dash for damage", () => {
    const c = card([toHit({ target: "gob", d20: 2, total: 4, defense: 10, result: "miss" })], AMR);
    expect(text(c, ".ac-stamp")).toBe("MISS");
    expect(c.querySelector(".ac-stamp")!.classList.contains("ac-stamp-miss")).toBe(true);
    expect(c.querySelector(".ac-dmg")).toBeNull();
    expect(c.querySelector(".ac-dmg-none")!.getAttribute("aria-label")).toBe("no damage");
    expect(text(c, ".ac-sub")).toBe("Anti-Materiel Rifle · 4 short of EVA 10");
  });

  test("a narration note reads as a plain muted line, apart from the ▲ advisories", () => {
    const c = card([toHit({ target: "gob", d20: 2, total: 4, defense: 10, result: "miss" })], AMR, [resolutionNote("Berserker · Aggression: no one adjacent, no attack"), "random pick: H1 (the only candidate)"]);
    expect(texts(c, ".ac-note")).toEqual(["Berserker · Aggression: no one adjacent, no attack"]);
    expect(texts(c, ".ac-warning")).toEqual(["random pick: H1 (the only candidate)"]);
  });

  test("a melee hit on the defense exactly: a sword between the names, and the total meets it", () => {
    const c = card(
      [toHit({ target: "gob", d20: 6, total: 8, defense: 8, result: "hit" }), dmg({ target: "gob", pre: 3, final: 3, weapon: "Tactical Melee Weapon" }), { op: "hp_delta", target: "gob", delta: -3 }],
      { actor: "lrb", action: "skirmish", weapon: { name: "Tactical Melee Weapon", melee: true }, targets: ["gob"] },
    );
    expect(title(c)).toBe("Little Red Bus [sword] Goblin-3");
    expect(text(c, ".ac-sub")).toBe("Tactical Melee Weapon · 8 meets EVA 8");
  });

  test("a no-op RESIST (`1 → 1`) stays on the record but renders muted; a real halving does not", () => {
    const resisted = (pre: number, final: number) =>
      card([toHit({ target: "gob", d20: 14, total: 21, defense: 8, result: "hit" }), dmg({ target: "gob", pre, final, weapon: "Pistol", armor: 0, resisted: true }), { op: "hp_delta", target: "gob", delta: -final }], {
        actor: "lrb",
        weapon: { name: "Pistol" },
      });
    const noop = resisted(1, 1);
    const row = [...noop.querySelectorAll(".ac-row")].find((r) => text(r, ".ac-cell-label") === "RESIST")!;
    expect(row.classList.contains("ac-row-noop")).toBe(true);
    remountClean();
    const halved = resisted(6, 3);
    const real = [...halved.querySelectorAll(".ac-row")].find((r) => text(r, ".ac-cell-label") === "RESIST")!;
    expect(real.classList.contains("ac-row-noop")).toBe(false);
  });

  test("chips name events (a status, `−1 STRUCTURE`), never a remainder", () => {
    const c = card(
      [
        toHit({ target: "gob", d20: 14, total: 21, defense: 8, result: "hit" }),
        dmg({ target: "gob", pre: 6, final: 6, weapon: "Anti-Materiel Rifle" }),
        { op: "hp_delta", target: "gob", delta: -6 },
        { op: "structure_delta", target: "gob", delta: -1 },
        { op: "status_add", target: "gob", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "lrb" },
      ],
      AMR,
    );
    expect(texts(c, ".ac-toggle .ac-chip")).toEqual(["+IMPAIRED", "−1 STRUCTURE"]);
    expect(toggle(c).textContent).not.toMatch(/left|HP/);
  });

  test("warnings keep their own section, outside the toggle, visible while collapsed", () => {
    const c = card([toHit({ target: "gob", d20: 14, total: 21, defense: 8, result: "hit" })], AMR, ["Goblin-3 is IMMUNE to kinetic damage — no effect."]);
    expect(texts(c, ".ac-warnings .ac-warning")).toEqual(["Goblin-3 is IMMUNE to kinetic damage — no effect."]);
    expect(toggle(c).querySelector(".ac-warnings")).toBeNull();
  });
});

describe("AttackCard — a class-tier hostile's card is redacted exactly as the record is", () => {
  test("no weapon name anywhere (glance or breakdown); the sentinels read through; the player and GM see the same card", () => {
    // Ronin (class-tier) fires its "Ronin Railgun" with its "Ronin Targeting" feature's +1, as the
    // room records it; the room then redacts the steps and drops `about.weapon` before broadcast.
    const raw: ResolvedStep[] = [
      {
        op: "to_hit", attacker: "ronin", target: "lrb", d20: 12, accuracy: 3, bonus: 1, total: 16, vs: "evasion", defense: 10, result: "hit",
        statusAccuracy: { intent: 0, attacker: 1, target: 0 },
        accuracyContributions: [{ name: "Ronin Targeting", carrier: "ronin", side: "attacker", value: 1 }],
      },
      { op: "damage", dtype: "kinetic", dice: [3, 2], sides: 6, bonus: 0, preMitigation: 5, ap: false, armor: 0, resisted: false, final: 5, crit: false, target: "lrb", source: { kind: "weapon", name: "Ronin Railgun", id: "npcw_ronin_railgun" } },
      { op: "hp_delta", target: "lrb", delta: -5 },
    ];
    const steps = redactUndisclosedSteps(raw, (id) => (id === "ronin" ? { weapons: new Set(["Ronin Railgun", "npcw_ronin_railgun"]), features: new Set(["Ronin Targeting"]) } : undefined), "ronin");
    const c = card(steps, { actor: "ronin", action: "skirmish", targets: ["lrb"] });
    expect(title(c)).toBe("Ronin [crosshairs] Little Red Bus");
    expect(text(c, ".ac-sub")).toBe("16 beats EVA 10");
    expect(c.textContent).not.toContain("Railgun");
    expect(c.textContent).not.toContain("Ronin Targeting");
    expect(c.textContent).toContain("undisclosed weapon");
    expect(texts(c, ".ac-source")).toEqual(["undisclosed feature +1"]);
  });
});

describe("AttackCard — area attacks", () => {
  test("a Blast over three targets: one header, one row per target, and no cross-target total", () => {
    const steps: ResolvedStep[] = [
      toHit({ target: "ronin", d20: 17, total: 19, defense: 10, result: "crit", attacker: "star" }),
      { op: "damage", dtype: "explosive", dice: [5, 4], sides: 6, bonus: 0, preMitigation: 9, ap: false, armor: 0, resisted: false, final: 9, crit: true, target: "ronin", source: { kind: "weapon", name: "Howitzer" } },
      { op: "hp_delta", target: "ronin", delta: -9 },
      toHit({ target: "gol", d20: 13, total: 15, defense: 6, result: "hit", attacker: "star" }),
      { op: "damage", dtype: "explosive", dice: [4, 3], sides: 6, bonus: 0, preMitigation: 7, ap: false, armor: 2, resisted: false, final: 5, crit: false, target: "gol", source: { kind: "weapon", name: "Howitzer" } },
      { op: "hp_delta", target: "gol", delta: -5 },
      toHit({ target: "asl", d20: 3, total: 5, defense: 8, result: "miss", attacker: "star" }),
    ];
    const c = card(steps, { actor: "star", action: "skirmish", weapon: { name: "Howitzer", area: { kind: "blast", size: 2 } } });
    expect(title(c)).toBe("Starfighter");
    expect(text(c, ".ac-count")).toBe("3 TARGETS");
    expect(text(c, ".ac-sub")).toBe("Howitzer (Blast 2)");
    const rows = [...c.querySelectorAll(".ac-area-row")].map((r) => [text(r, ".ac-area-name"), text(r, ".ac-area-hit"), text(r, ".ac-stamp"), text(r, ".ac-area-dmg")]);
    expect(rows).toEqual([
      ["Ronin", "19 beats 10", "CRIT", "9 EXP"],
      ["Goliath", "15 beats 6", "HIT", "5 EXP"],
      ["Assault", "5 short of 8", "MISS", "—"],
    ]);
    // 9 + 5 = 14: no figure on the glance adds two targets together.
    expect(toggle(c).textContent).not.toContain("14");
  });
});

describe("AttackCard — tech attacks", () => {
  test("an Invade: `Invade · Fragment Signal · 14 beats E-DEF 8`, no damage, the heat and statuses as chips", () => {
    const steps: ResolvedStep[] = [
      { op: "to_hit", attacker: "star", target: "gol", d20: 13, accuracy: 0, bonus: 1, total: 14, vs: "edef", defense: 8, result: "hit" },
      { op: "heat_delta", target: "gol", delta: 2 },
      { op: "status_add", target: "gol", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "star" },
    ];
    const c = card(steps, { actor: "star", action: "quick_tech", techOption: { id: "fragment_signal", name: "Fragment Signal", action: "Invade" }, targets: ["gol"] });
    expect(title(c)).toBe("Starfighter [crosshairs] Goliath");
    expect(text(c, ".ac-stamp")).toBe("HIT");
    expect(c.querySelector(".ac-dmg-none")).not.toBeNull();
    expect(text(c, ".ac-sub")).toBe("Invade · Fragment Signal · 14 beats E-DEF 8");
    expect(texts(c, ".ac-toggle .ac-chip")).toEqual(["+IMPAIRED", "+2 HEAT"]);
  });
});

// ── COMMS grouping over real feed entries ───────────────────────────────────────────────────

let seq = 0;
function resolutionEntry(steps: ResolvedStep[], about?: NonNullable<SystemFeedEntry["resolution"]>["about"]): SystemFeedEntry {
  seq += 1;
  return { kind: "system", event: "resolution", id: `r${seq}`, authorSlotId: "", ts: seq, text: "resolution", resolution: { steps, names: NAMES, id: `res${seq}`, kind: "attack", ...(about ? { about } : {}) } };
}
function decisionEntry(text: string): SystemFeedEntry {
  seq += 1;
  return { kind: "system", event: "decision", id: `d${seq}`, authorSlotId: "", ts: seq, text };
}
function feed(entries: FeedEntry[]): HTMLElement {
  return render(createElement(FeedList, { entries, nameOf: (id: string) => id, selfSlotId: null }));
}

/** Carapace's two-weapon Barrage at Assault: a Pistol crit, then a Tactical Melee Weapon hit that Assault Braced. */
const SHOT_1 = resolutionEntry(
  [toHit({ target: "asl", d20: 19, total: 21, defense: 8, result: "crit", attacker: "cara" }), dmg({ target: "asl", pre: 2, final: 1, weapon: "Pistol", crit: true }), { op: "hp_delta", target: "asl", delta: -1 }],
  { actor: "cara", action: "barrage", weapon: { name: "Pistol" }, targets: ["asl"], barrage: true, shot: { action: "barrage", index: 1 } },
);
const BRACE_LINE = decisionEntry("Assault · Brace: Brace");
const SHOT_2 = resolutionEntry(
  [toHit({ target: "asl", d20: 11, total: 14, defense: 8, result: "hit", attacker: "cara" }), dmg({ target: "asl", pre: 9, final: 4, weapon: "Tactical Melee Weapon", armor: 1, resisted: true }), { op: "hp_delta", target: "asl", delta: -4 }],
  { actor: "cara", weapon: { name: "Tactical Melee Weapon", melee: true }, targets: ["asl"], barrage: true, shot: { action: "barrage", index: 2 } },
);

describe("COMMS grouping — a two-shot Barrage with a Brace outcome between the shots", () => {
  test("one group header over two numbered shot rows; the Brace line renders after the group", () => {
    // The feed order as the engine writes it: shot 1, the Brace outcome, then shot 2.
    const el = feed([SHOT_1, BRACE_LINE, SHOT_2]);
    const lines = [...el.children];
    expect(lines).toHaveLength(2);
    const group = lines[0]!.querySelector(".ac-group")!;
    expect(group).not.toBeNull();
    expect(lines[1]!.classList.contains("comms-line-decision")).toBe(true);
    expect(lines[1]!.textContent).toContain("Assault · Brace: Brace");

    // One `.comms-line-resolution` per ENTRY still: each shot row carries it, so a spec counting cards counts entries.
    expect(el.querySelectorAll(".comms-line-resolution")).toHaveLength(2);
    expect(text(group, ".ac-group-label")).toBe("BARRAGE · CARAPACE");
    expect(text(group, ".ac-group-sub")).toBe("2 SHOTS · 5 TO ASSAULT");
    expect(text(group, ".ac-group-sum")).toBe("5 TO ASSAULT");
    const shots = [...group.querySelectorAll(".ac-shot")].map((s) => [text(s, ".ac-shot-n"), title(s), text(s, ".ac-stamp"), text(s, ".ac-dmg"), text(s, ".ac-sub")]);
    expect(shots).toEqual([
      ["1", "Pistol", "CRIT", "1 KIN", "21 beats EVA 8"],
      ["2", "Tactical Melee Weapon", "HIT", "4 KIN", "14 beats EVA 8"],
    ]);
  });

  test("each shot row opens on its own; both start collapsed", () => {
    const group = feed([SHOT_1, BRACE_LINE, SHOT_2]).querySelector(".ac-group")!;
    const [t1, t2] = [...group.querySelectorAll<HTMLButtonElement>(".ac-toggle")];
    const [b1, b2] = [...group.querySelectorAll<HTMLElement>(".ac-breakdown")];
    expect([b1!.hidden, b2!.hidden]).toEqual([true, true]);
    act(() => t2!.click());
    expect([t1!.getAttribute("aria-expanded"), t2!.getAttribute("aria-expanded")]).toEqual(["false", "true"]);
    expect([b1!.hidden, b2!.hidden]).toEqual([true, false]);
    expect(b2!.textContent).toContain("attacks Assault with the Tactical Melee Weapon");
  });

  test("a lone opener (a group of one) renders as a plain single card", () => {
    const el = feed([SHOT_1]);
    expect(el.querySelector(".ac-group")).toBeNull();
    expect(title(el)).toBe("Carapace [crosshairs] Assault");
    expect(text(el, ".ac-sub")).toBe("Pistol · 21 beats EVA 8");
  });

  test("old entries without `about.shot` (persisted before it was recorded) render alone, as sensible single cards", () => {
    const old1 = resolutionEntry([toHit({ target: "asl", d20: 15, total: 18, defense: 8, result: "hit", attacker: "cara" }), dmg({ target: "asl", pre: 5, final: 4, weapon: "Pistol" }), { op: "hp_delta", target: "asl", delta: -4 }], { actor: "cara", weapon: { name: "Pistol" }, barrage: true });
    // Older still: no `about` at all — the glance names the attacker off the to-hit.
    const old2 = resolutionEntry([toHit({ target: "asl", d20: 3, total: 6, defense: 8, result: "miss", attacker: "cara" })]);
    const el = feed([old1, old2]);
    expect(el.querySelector(".ac-group")).toBeNull();
    expect(titles(el)).toEqual(["Carapace [crosshairs] Assault", "Carapace [crosshairs] Assault"]);
    expect(texts(el, ".ac-sub")).toEqual(["Pistol · 18 beats EVA 8", "6 short of EVA 8"]);
  });
});

// ── COMMS undo line + struck cards (`comms-undo-entry`) ───────────────────────────────────────

const { undoneResolutionIds } = await import("../../routes/home/commsUndo");

function undoEntry(event: "undo" | "redo", text: string, ids?: string[]): SystemFeedEntry {
  seq += 1;
  return { kind: "system", event, id: `u${seq}`, authorSlotId: "gm", ts: seq, text, ...(ids ? { undoneResolutionIds: ids } : {}) };
}
function feedWithUndo(entries: FeedEntry[]): HTMLElement {
  return render(createElement(FeedList, { entries, nameOf: (id: string) => id, selfSlotId: null, undone: undoneResolutionIds(entries) }));
}

describe("COMMS undo — the 'X undid' line strikes the cards it names", () => {
  const LONE = resolutionEntry([toHit({ target: "asl", d20: 15, total: 18, defense: 8, result: "hit", attacker: "cara" })], { actor: "cara", weapon: { name: "Pistol" }, targets: ["asl"] });
  const loneId = LONE.resolution!.id;

  test("an undone lone card is struck and the undo line reads who undid what", () => {
    const el = feedWithUndo([LONE, undoEntry("undo", "GM undid: Carapace's Pistol", [loneId])]);
    const [card, line] = [...el.children];
    expect(card!.classList.contains("comms-undone")).toBe(true);
    expect(line!.classList.contains("comms-line-undo")).toBe(true);
    expect(line!.textContent).toContain("GM undid: Carapace's Pistol");
  });

  test("a redo lifts the strike; a card no undo names is never struck", () => {
    const el = feedWithUndo([LONE, undoEntry("undo", "GM undid: Carapace's Pistol", [loneId]), undoEntry("redo", "GM redid: Carapace's Pistol", [loneId])]);
    expect(el.querySelectorAll(".comms-undone")).toHaveLength(0);
    const manual = feedWithUndo([LONE, undoEntry("undo", "GM undid: Set HP — Assault → 5")]);
    expect(manual.querySelectorAll(".comms-undone")).toHaveLength(0);
  });

  test("undoing one shot of a Barrage strikes that shot's row alone", () => {
    const el = feedWithUndo([SHOT_1, BRACE_LINE, SHOT_2, undoEntry("undo", "GM undid: Carapace's Tactical Melee Weapon", [SHOT_2.resolution!.id])]);
    const rows = [...el.querySelectorAll(".ac-group .ac-shot")];
    expect(rows.map((r) => r.classList.contains("comms-undone"))).toEqual([false, true]);
  });

  test("an undone shot leaves the Barrage header's damage sum; the header stays unstruck while a shot is live", () => {
    const el = feedWithUndo([SHOT_1, BRACE_LINE, SHOT_2, undoEntry("undo", "GM undid: Carapace's Tactical Melee Weapon", [SHOT_2.resolution!.id])]);
    expect(text(el, ".ac-group-sum")).toBe("1 TO ASSAULT");
    expect(el.querySelector(".ac-group-head")!.classList.contains("comms-undone")).toBe(false);
  });

  test("undoing every shot of a Barrage strikes the header and drops its damage sum", () => {
    const el = feedWithUndo([SHOT_1, BRACE_LINE, SHOT_2, undoEntry("undo", "GM undid: Carapace's Barrage", [SHOT_1.resolution!.id, SHOT_2.resolution!.id])]);
    expect(text(el, ".ac-group-sum")).toBe("NO DAMAGE");
    expect(el.querySelector(".ac-group-head")!.classList.contains("comms-undone")).toBe(true);
  });
});

describe("the game-night chain card (`chained-resolution-sequence` 1.2): one card, one block per link", () => {
  const chainNames = (id: string) => GAME_NIGHT_CHAIN_FEED.names[id] ?? id;

  test("the head row is Brin's shot alone; the Berserker's forced swing and the DESTROYED chip sit in a link block under it", () => {
    const el = render(createElement(ResultCard, { steps: GAME_NIGHT_CHAIN_LINKED_STEPS, about: GAME_NIGHT_CHAIN_FEED.about, nameOf: chainNames, kind: "barrage" }));
    const head = el.querySelector(".ac-toggle > .ac-head")!;
    expect(head.querySelector(".ac-title")!.textContent).toBe("Little Red BusBerserker");
    expect(head.querySelector(".ac-dmg-n")!.textContent).toBe("1");
    const links = el.querySelectorAll(".ac-link");
    expect(links).toHaveLength(1);
    const link = links[0]!;
    expect(link.querySelector(".ac-link-cause")!.textContent).toBe("AGGRESSION · d3 = 1");
    expect(link.querySelector(".ac-title")!.textContent).toBe("BerserkerElite Cataphract");
    expect(link.querySelector(".ac-dmg-n")!.textContent).toBe("7");
    expect([...link.querySelectorAll(".ac-chip")].map((c) => c.textContent)).toEqual(["−1 STRUCTURE", "DESTROYED"]);
    // DESTROYED is not on the head row, which reads the Bus's own shot.
    const headChips = [...el.querySelectorAll(".ac-toggle > .ac-chips .ac-chip")].map((c) => c.textContent);
    expect(headChips).toEqual([]);
  });
});

describe("a reaction inside a chain gets its own row (`chained-resolution-sequence` 4.3)", () => {
  test("pc1's Brace against the forced Chain Axe reads under the Berserker's link block, not as a bare chip", () => {
    const braceNames = (id: string) => BRACE_IN_CHAIN.names[id] ?? id;
    const el = render(createElement(ResultCard, { steps: BRACE_IN_CHAIN.steps, about: BRACE_IN_CHAIN.about, nameOf: braceNames }));
    const link = el.querySelector(".ac-link")!;
    expect(link.querySelector(".ac-dmg-n")!.textContent).toBe("4");
    const reaction = link.querySelector(".ac-reaction")!;
    expect(reaction.querySelector(".ac-reaction-cause")!.textContent).toBe("BRACE");
    expect(reaction.querySelector(".ac-reaction-actor")!.textContent).toBe("pc1");
    expect([...reaction.querySelectorAll(".ac-chip")].map((c) => c.textContent)).toEqual(["+BRACED"]);
    expect(el.querySelectorAll(".ac-reaction")).toHaveLength(1);
  });
});
