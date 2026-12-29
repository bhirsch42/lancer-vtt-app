import { describe, expect, test } from "bun:test";
import { splitProseParagraphs } from "./prose";

describe("splitProseParagraphs", () => {
  test("a body with no <br> stays one paragraph", () => {
    expect(splitProseParagraphs("A plain, unpretentious mech.")).toEqual(["A plain, unpretentious mech."]);
  });

  test("splits on a single <br> — the frame/weapon/system/talent delimiter", () => {
    // Abridged from lancer-data's Everest (`mf_standard_pattern_i_everest`).
    expect(splitProseParagraphs("…nowhere for humanity to make a home.<br>Just the same, the GMS-SP1 is taken for granted.")).toEqual([
      "…nowhere for humanity to make a home.",
      "Just the same, the GMS-SP1 is taken for granted.",
    ]);
  });

  test("a <br><br> run yields the SAME one boundary as a single <br>", () => {
    // manufacturers/glossary double up where the rest of the corpus uses one — both must land on
    // the same gap, or GMS's own entry would space differently from every frame that cites it.
    expect(splitProseParagraphs("Reliable galactic standards.<br><br>Available anywhere.")).toEqual(
      splitProseParagraphs("Reliable galactic standards.<br>Available anywhere."),
    );
  });

  test("tolerates the self-closing and whitespaced spellings in the corpus", () => {
    expect(splitProseParagraphs("one<br/>two<br />three<br> four")).toEqual(["one", "two", "three", "four"]);
  });

  test("keeps a one-line paragraph as its own entry", () => {
    // The clearest tell of the bug: these were indistinguishable from a wrapped line.
    expect(splitProseParagraphs("Sagarmatha. Chomolungma.<br>Everest – you'll never forget it.")).toEqual([
      "Sagarmatha. Chomolungma.",
      "Everest – you'll never forget it.",
    ]);
  });

  test("keeps an embedded <ul> whole inside its paragraph", () => {
    // ~5% of br-delimited bodies embed a list; it must not be split apart or orphaned, and it is
    // why the renderer wraps in a <div> (a <p> would have the parser eject the <ul>).
    expect(splitProseParagraphs("Upon printing, choose a setting:<ul><li>Repulse</li><li>Attract</li></ul><br>Trailing note.")).toEqual([
      "Upon printing, choose a setting:<ul><li>Repulse</li><li>Attract</li></ul>",
      "Trailing note.",
    ]);
  });

  test("drops empty leading/trailing breaks rather than emitting blank paragraphs", () => {
    expect(splitProseParagraphs("<br>only<br>")).toEqual(["only"]);
    expect(splitProseParagraphs("<br><br>")).toEqual([]);
  });
});
