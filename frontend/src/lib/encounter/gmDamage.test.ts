/**
 * Unit tests for the GM-damage palette model — the pure seam, no DOM.
 *
 * The band component above this is deliberately thin, so these are where the affordance rules are
 * actually pinned: what counts as a ready amount, when AP is meaningful, and that a normalised
 * intent never carries an armor-piercing burn onto the wire.
 */
import { describe, expect, test } from "bun:test";
import { GM_DAMAGE_TYPES, apMeaningful, damageDestination, gmDamageIntent, parseAmount } from "./gmDamage";

describe("GM_DAMAGE_TYPES", () => {
  test("offers every concrete damage type and never the authoring-only `variable`", () => {
    // Pinned by COUNT as well as membership: `satisfies` catches a member the union lacks, but it
    // cannot catch a member silently DROPPED from this list, which would quietly remove an option
    // from the GM's picker with nothing going red.
    expect(GM_DAMAGE_TYPES).toEqual(["kinetic", "energy", "explosive", "burn", "heat"]);
    expect(GM_DAMAGE_TYPES).not.toContain("variable" as never);
  });
});

describe("parseAmount", () => {
  test("an EMPTY field is 'not ready', never zero", () => {
    // `Number("") === 0` is the same trap that made the HP stepper commit phantom zeroes. A GM
    // who has typed nothing has not asked to deal 0 damage.
    expect(parseAmount("")).toEqual({ ok: false, error: "enter an amount" });
    expect(parseAmount("   ")).toEqual({ ok: false, error: "enter an amount" });
  });

  test("a typed zero IS ready — 0 is a legitimate adjudication", () => {
    expect(parseAmount("0")).toEqual({ ok: true, amount: 0 });
  });

  test("rejects negatives and non-integers with a stated reason", () => {
    expect(parseAmount("-3")).toEqual({ ok: false, error: "amount must not be negative" });
    expect(parseAmount("2.5")).toEqual({ ok: false, error: "amount must be a whole number" });
    expect(parseAmount("lots")).toEqual({ ok: false, error: "amount must be a whole number" });
  });

  test("accepts an ordinary amount with surrounding whitespace", () => {
    expect(parseAmount(" 12 ")).toEqual({ ok: true, amount: 12 });
  });
});

describe("apMeaningful", () => {
  test("AP means something for the three physical types", () => {
    for (const t of ["kinetic", "energy", "explosive"] as const) expect(apMeaningful(t)).toBe(true);
  });

  test("AP is inert for burn and heat, which ignore armor regardless", () => {
    // The band disables the control on this, rather than letting a GM tick a box that changes
    // nothing — a control that silently does nothing teaches a rule that isn't true.
    for (const t of ["burn", "heat"] as const) expect(apMeaningful(t)).toBe(false);
  });
});

describe("damageDestination", () => {
  test("names a DIFFERENT destination for each of the three routing behaviors", () => {
    // The hint earns its place only if the three cases actually differ — a GM picking heat and
    // expecting HP loss has mis-adjudicated, not mis-clicked.
    const physical = damageDestination("kinetic");
    expect(damageDestination("energy")).toBe(physical);
    expect(damageDestination("explosive")).toBe(physical);
    expect(damageDestination("burn")).not.toBe(physical);
    expect(damageDestination("heat")).not.toBe(physical);
    expect(damageDestination("heat")).not.toBe(damageDestination("burn"));
  });
});

describe("gmDamageIntent", () => {
  test("carries AP when it is both ticked and meaningful", () => {
    expect(gmDamageIntent({ target: "c1", amount: 5, damageType: "kinetic", ap: true })).toEqual({
      type: "request_gm_damage", target: "c1", amount: 5, damageType: "kinetic", ap: true,
    });
  });

  test("omits AP entirely when unticked — sparse, never `ap: false`", () => {
    const intent = gmDamageIntent({ target: "c1", amount: 5, damageType: "kinetic", ap: false });
    expect(intent).toEqual({ type: "request_gm_damage", target: "c1", amount: 5, damageType: "kinetic" });
    expect("ap" in intent).toBe(false);
  });

  test("STRIPS a ticked AP on burn/heat — the wire never carries an armor-piercing burn", () => {
    // The referee would ignore it either way, but a recorded intent asserting something untrue is
    // a bad forward-log entry and a worse replay. Normalising here keeps the payload honest.
    for (const t of ["burn", "heat"] as const) {
      const intent = gmDamageIntent({ target: "c1", amount: 5, damageType: t, ap: true });
      expect("ap" in intent).toBe(false);
    }
  });
});
