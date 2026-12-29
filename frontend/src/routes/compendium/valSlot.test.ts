import { describe, expect, test } from "bun:test";
import { splitProseParagraphs } from "../../lib/prose";
import { hasValSlot, markValSlots, splitValSlots, VAL_SLOT_CLASS, VAL_SLOT_TEXT } from "./valSlot";

const CHIP = `<span class="${VAL_SLOT_CLASS}">${VAL_SLOT_TEXT}</span>`;

describe("the slot's visible text", () => {
  /**
   * Pinned against the LITERAL string, not against `VAL_SLOT_TEXT`. Every other assertion in this
   * file interpolates the constant, so they'd all stay green if it were changed to an abbreviating
   * glyph — they pin the *structure* of the split, not what the reader sees. This is the one that
   * pins the visible outcome: the placeholder reads verbatim, braces included.
   */
  test("a slot segment carries `{VAL}` verbatim — never an abbreviating glyph", () => {
    expect(VAL_SLOT_TEXT).toBe("{VAL}");
    expect(splitValSlots("Threat {VAL}").find((s) => s.slot)?.text).toBe("{VAL}");
    expect(markValSlots("Threat {VAL}")).toContain(">{VAL}<");
  });

  test("marking is text-preserving: the visible characters are exactly the source's", () => {
    // The braces survive the round trip, so a reader sees the upstream syntax and not a substitution.
    const body = "Attacks affect characters within a cone, {VAL} spaces long and {VAL} spaces wide.";
    expect(markValSlots(body).replace(/<[^>]+>/g, "")).toBe(body);
  });
});

describe("splitValSlots", () => {
  test("a string with no placeholder is one literal segment", () => {
    expect(splitValSlots("Smart")).toEqual([{ text: "Smart", slot: false }]);
  });

  test("trailing placeholder — the common tag-name shape", () => {
    // lancer-data `tg_threat`.
    expect(splitValSlots("Threat {VAL}")).toEqual([
      { text: "Threat ", slot: false },
      { text: VAL_SLOT_TEXT, slot: true },
    ]);
  });

  test("LEADING placeholder drops the empty literal rather than emitting a blank segment", () => {
    // lancer-data `tg_x_per_turn` — the case a naive `split("{VAL}")` renders as an empty first node.
    expect(splitValSlots("{VAL}/Turn")).toEqual([
      { text: VAL_SLOT_TEXT, slot: true },
      { text: "/Turn", slot: false },
    ]);
  });

  test("two placeholders in one sentence, with the text between them preserved", () => {
    // lancer-data `tg_threat`'s description, abridged — the mid-prose case.
    expect(splitValSlots("Overwatch attacks within {VAL} spaces, or melee within {VAL} spaces.")).toEqual([
      { text: "Overwatch attacks within ", slot: false },
      { text: VAL_SLOT_TEXT, slot: true },
      { text: " spaces, or melee within ", slot: false },
      { text: VAL_SLOT_TEXT, slot: true },
      { text: " spaces.", slot: false },
    ]);
  });

  test("adjacent placeholders each get their own slot", () => {
    expect(splitValSlots("{VAL}{VAL}")).toEqual([
      { text: VAL_SLOT_TEXT, slot: true },
      { text: VAL_SLOT_TEXT, slot: true },
    ]);
  });

  test("an empty string yields no segments", () => {
    expect(splitValSlots("")).toEqual([]);
  });

  test("the match is case-sensitive — only the corpus's own spelling counts", () => {
    expect(hasValSlot("{val}")).toBe(false);
    expect(hasValSlot("{VAL}")).toBe(true);
  });
});

describe("markValSlots", () => {
  test("wraps each placeholder and leaves the surrounding prose byte-identical", () => {
    expect(markValSlots("deals {VAL} Heat to its target.")).toBe(`deals ${CHIP} Heat to its target.`);
  });

  test("survives the punctuation-hugging shapes in the corpus", () => {
    // `tg_recharge` ("Recharge {VAL}+"), `tg_range` ("Range ({VAL})"), `tg_accurate` ("+{VAL} Accuracy").
    expect(markValSlots("Recharge {VAL}+")).toBe(`Recharge ${CHIP}+`);
    expect(markValSlots("Range ({VAL})")).toBe(`Range (${CHIP})`);
    expect(markValSlots("+{VAL} Accuracy")).toBe(`+${CHIP} Accuracy`);
  });

  test("html with no placeholder is returned unchanged", () => {
    const html = "This weapon is <b>smart</b>.<br>It tracks.";
    expect(markValSlots(html)).toBe(html);
  });

  test("composes with splitProseParagraphs — marking does not move a paragraph boundary", () => {
    // The injected markup carries no <br>, so the `<br>`-run splitter sees the same boundaries
    // whether it runs before or after the marking. Marking first is what CompendiumDetail does.
    const body = "Within {VAL} spaces.<br><br>Melee within {VAL} spaces.";
    expect(splitProseParagraphs(markValSlots(body))).toEqual([
      `Within ${CHIP} spaces.`,
      `Melee within ${CHIP} spaces.`,
    ]);
    expect(splitProseParagraphs(markValSlots(body))).toEqual(splitProseParagraphs(body).map(markValSlots));
  });
});
