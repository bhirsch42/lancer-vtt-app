/**
 * The GM preview (`decisions/0203` point 7) as pure functions: what the stage shows, how a preview
 * reacts to the table moving, the ENCOUNTERS page's scene rows, and the preview overlay's text.
 */
import { describe, expect, test } from "bun:test";
import { NARRATIVE_SCENE, encounterScene } from "@lancer-vtt/domain";
import { previewAfterTableChange, previewBanner, sceneRows, stageScene } from "./stageScene";

const names = new Map([
  ["e1", "Landing Zone"],
  ["e2", "Quarry"],
]);

describe("stageScene", () => {
  test("without a preview the stage shows the table's scene", () => {
    expect(stageScene({ table: NARRATIVE_SCENE, preview: null })).toEqual(NARRATIVE_SCENE);
    expect(stageScene({ table: encounterScene("e1"), preview: null })).toEqual(encounterScene("e1"));
  });

  test("a preview overrides the table's scene on this client only", () => {
    expect(stageScene({ table: NARRATIVE_SCENE, preview: "e2" })).toEqual(encounterScene("e2"));
    expect(stageScene({ table: encounterScene("e1"), preview: "e2" })).toEqual(encounterScene("e2"));
  });
});

describe("previewAfterTableChange", () => {
  test("the preview ends once the table shows the previewed encounter", () => {
    expect(previewAfterTableChange({ preview: "e2", table: encounterScene("e2") })).toBeNull();
  });

  test("any other table change leaves the preview up", () => {
    expect(previewAfterTableChange({ preview: "e2", table: encounterScene("e1") })).toBe("e2");
    expect(previewAfterTableChange({ preview: "e2", table: NARRATIVE_SCENE })).toBe("e2");
    expect(previewAfterTableChange({ preview: null, table: NARRATIVE_SCENE })).toBeNull();
  });
});

describe("sceneRows", () => {
  test("a Narrative row first, then each encounter; the table's scene is tagged and offers no Put on table", () => {
    const rows = sceneRows({ table: encounterScene("e1"), preview: null, encounters: [{ id: "e1" }, { id: "e2" }] });
    expect(rows).toEqual([
      { scene: NARRATIVE_SCENE, onTable: false, previewing: false, canPeek: false, canPut: true },
      { scene: encounterScene("e1"), onTable: true, previewing: false, canPeek: false, canPut: false },
      { scene: encounterScene("e2"), onTable: false, previewing: false, canPeek: true, canPut: true },
    ]);
  });

  test("the previewed encounter is tagged and offers no Peek; Narrative is never peekable", () => {
    const rows = sceneRows({ table: NARRATIVE_SCENE, preview: "e2", encounters: [{ id: "e1" }, { id: "e2" }] });
    expect(rows[0]).toEqual({ scene: NARRATIVE_SCENE, onTable: true, previewing: false, canPeek: false, canPut: false });
    expect(rows[2]).toEqual({ scene: encounterScene("e2"), onTable: false, previewing: true, canPeek: false, canPut: true });
    expect(rows[1]!.canPeek).toBe(true);
  });
});

describe("previewBanner", () => {
  test("no preview, no banner", () => {
    expect(previewBanner({ table: NARRATIVE_SCENE, preview: null, nameOf: (id) => names.get(id) })).toBeNull();
  });

  test("names the previewed encounter and what the table sees, upper-cased", () => {
    expect(previewBanner({ table: NARRATIVE_SCENE, preview: "e2", nameOf: (id) => names.get(id) })).toEqual({
      peeking: "QUARRY",
      onTable: "NARRATIVE",
    });
    expect(previewBanner({ table: encounterScene("e1"), preview: "e2", nameOf: (id) => names.get(id) })).toEqual({
      peeking: "QUARRY",
      onTable: "LANDING ZONE",
    });
  });

  test("an unnamed or unknown encounter falls back to its id", () => {
    expect(previewBanner({ table: encounterScene("gone"), preview: "e9", nameOf: () => undefined })).toEqual({
      peeking: "E9",
      onTable: "GONE",
    });
  });
});
