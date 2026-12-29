import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { backdropReadout, isBackdropEntry } from "./backdrop";
import { parseCodexFile } from "./validate";
import type { CodexEntry } from "./types";

const seed = parseCodexFile(readFileSync(join(import.meta.dir, "../../../../codex/session-one.codex.json"), "utf8"));
if (!seed.ok) throw new Error(seed.error);
const entry = (id: string): CodexEntry => seed.value.entries.find((e) => e.id === id)!;

describe("backdropReadout", () => {
  test("Verdigris: designation, then ring and line from the charter fact (the star is in the designation)", () => {
    expect(backdropReadout(entry("verdigris"))).toEqual({
      name: "Verdigris",
      designation: "C-621c · CHARTER AC-2",
      details: ["RING 10", "CASCADE LINE"],
    });
  });

  test("an entry with no star/ring fact falls back to role and affiliation", () => {
    const plain: CodexEntry = {
      id: "x",
      kind: "place",
      name: "Somewhere",
      aliases: [],
      facts: [{ id: "f", text: "A quiet moon." }],
      links: [],
      role: "Mining moon",
      affiliation: "Harrison Armory",
      chart: { x: 0, y: 0, ratified: true },
    };
    expect(backdropReadout(plain)).toEqual({
      name: "Somewhere",
      designation: null,
      details: ["Mining moon", "Harrison Armory"],
    });
  });

  test("only places can be a backdrop", () => {
    expect(isBackdropEntry(entry("verdigris"))).toBe(true);
    const person = seed.value.entries.find((e) => e.kind === "person")!;
    expect(isBackdropEntry(person)).toBe(false);
  });
});
