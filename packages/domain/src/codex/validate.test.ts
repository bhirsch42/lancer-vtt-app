import { describe, expect, spyOn, test } from "bun:test";
import { parseCodexFile, validateCodexContent } from "./validate";
import { CODEX_KINDS, codexIndex, emptyCodex } from "./types";

/**
 * The codex loader's whole rejection surface, driven without a server.
 *
 * This is the tier that matters for this feature: the backend's job is to read a file and
 * hand the text here, so every "what counts as a broken codex" question is answered in
 * this file. A rejection is asserted by its *content* (the offending id appears in the
 * message), not just by `ok === false` — the message is the only thing a GM staring at a
 * server that refused to boot actually gets.
 */

const goodFile = {
  entries: [
    {
      id: "beltran",
      kind: "person",
      name: "M. Beltran",
      aliases: ["Dispatch"],
      facts: [
        { id: "role", text: "Dispatch officer, Union Colonial Escort Desk." },
        { id: "posting", text: "Assigned to the Cascade Line evacuation." },
      ],
      links: ["aubade"],
    },
    {
      id: "aubade",
      kind: "place",
      name: "Aubade",
      facts: [{ id: "status", text: "Evacuation in progress." }],
      chart: { x: 3, y: -1 },
    },
  ],
};

const parse = (value: unknown) => validateCodexContent(value);

describe("validateCodexContent — the accept case", () => {
  test("a well-formed codex loads, preserving authored entry and fact order", () => {
    const r = parse(goodFile);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.entries.map((e) => e.id)).toEqual(["beltran", "aubade"]);
    expect(r.value.entries[0]?.facts.map((f) => f.id)).toEqual(["role", "posting"]);
  });

  test("omitted aliases/links normalize to empty arrays — no consumer needs a `?? []`", () => {
    const r = parse(goodFile);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const aubade = r.value.entries[1];
    expect(aubade?.aliases).toEqual([]);
    expect(aubade?.links).toEqual([]);
  });

  test("optional art and chart carry through; absent ones stay absent", () => {
    const r = parse(goodFile);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // `transits` normalizes to `[]` the way `aliases`/`links` do, so no consumer needs a `?? []`.
    expect(r.value.entries[1]?.chart).toEqual({ x: 3, y: -1, transits: [] });
    expect(r.value.entries[0]?.chart).toBeUndefined();
    expect(r.value.entries[0]?.art).toBeUndefined();
  });

  test("an empty entry list is a legal codex (a world staged before any content)", () => {
    const r = parse({ entries: [] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toEqual(emptyCodex());
  });

  test("the optional header fields (role/affiliation/location) carry through; absent ones stay absent", () => {
    const r = parse({
      entries: [
        {
          id: "beltran",
          kind: "person",
          name: "M. Beltran",
          role: "Junior dispatch officer",
          affiliation: "Union",
          location: "aubade",
          facts: [],
        },
        { id: "aubade", kind: "place", name: "Aubade", facts: [] },
      ],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.entries[0]?.role).toBe("Junior dispatch officer");
    expect(r.value.entries[0]?.affiliation).toBe("Union");
    expect(r.value.entries[0]?.location).toBe("aubade");
    expect(r.value.entries[1]?.role).toBeUndefined();
    expect(r.value.entries[1]?.affiliation).toBeUndefined();
    expect(r.value.entries[1]?.location).toBeUndefined();
  });

  test("a self-link and a forward link both resolve — link checking is a second pass", () => {
    const r = parse({
      entries: [
        { id: "a", kind: "faction", name: "A", facts: [], links: ["b", "a"] },
        { id: "b", kind: "ship", name: "B", facts: [] },
      ],
    });
    expect(r.ok).toBe(true);
  });

  test("`org` is a legal kind — a body, as distinct from a `faction`'s power", () => {
    const r = parse({ entries: [{ id: "night-guild", kind: "org", name: "The Night Guild", facts: [] }] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.entries[0]?.kind).toBe("org");
  });

  test("every member of CODEX_KINDS validates — the union and the runtime list cannot drift", () => {
    for (const kind of CODEX_KINDS) {
      expect(parse({ entries: [{ id: "a", kind, name: "A", facts: [] }] }).ok).toBe(true);
    }
  });

});

describe("validateCodexContent — the rejection cases", () => {
  test("a non-object root is rejected", () => {
    const r = parse([{ id: "a" }]);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("entries");
  });

  test("a missing entries array is rejected", () => {
    const r = parse({ codex: [] });
    expect(r.ok).toBe(false);
  });

  test("a duplicate entry id is rejected, naming the id", () => {
    const r = parse({
      entries: [
        { id: "beltran", kind: "person", name: "One", facts: [] },
        { id: "beltran", kind: "person", name: "Two", facts: [] },
      ],
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("beltran");
    expect(r.error).toContain("duplicate entry id");
  });

  test("a duplicate fact id within one entry is rejected, naming both ids", () => {
    const r = parse({
      entries: [
        {
          id: "beltran",
          kind: "person",
          name: "M. Beltran",
          facts: [
            { id: "role", text: "one" },
            { id: "role", text: "two" },
          ],
        },
      ],
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("beltran");
    expect(r.error).toContain("duplicate fact id");
    expect(r.error).toContain("role");
  });

  test("the SAME fact id in two DIFFERENT entries is fine — fact ids are entry-scoped", () => {
    const r = parse({
      entries: [
        { id: "a", kind: "person", name: "A", facts: [{ id: "role", text: "one" }] },
        { id: "b", kind: "person", name: "B", facts: [{ id: "role", text: "two" }] },
      ],
    });
    expect(r.ok).toBe(true);
  });

  test("an unknown kind is rejected", () => {
    // NB: `org` used to be the fixture here and is now a legal kind — see the accept case above.
    const r = parse({ entries: [{ id: "a", kind: "mech", name: "A", facts: [] }] });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("kind");
  });

  test("a blank entry id, name, or fact text is rejected", () => {
    expect(parse({ entries: [{ id: "  ", kind: "person", name: "A", facts: [] }] }).ok).toBe(false);
    expect(parse({ entries: [{ id: "a", kind: "person", name: "", facts: [] }] }).ok).toBe(false);
    expect(
      parse({ entries: [{ id: "a", kind: "person", name: "A", facts: [{ id: "f", text: "" }] }] }).ok,
    ).toBe(false);
  });

  test("a non-array facts field is rejected", () => {
    const r = parse({ entries: [{ id: "a", kind: "person", name: "A", facts: { f: "x" } }] });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("facts");
  });

  test("a malformed chart position is rejected", () => {
    const r = parse({
      entries: [{ id: "a", kind: "place", name: "A", facts: [], chart: { x: "3", y: 0 } }],
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("chart");
  });

  test("an unknown chart node class is rejected, naming the legal set", () => {
    const r = parse({
      entries: [{ id: "a", kind: "place", name: "A", facts: [], chart: { x: 0, y: 0, node: "moon" } }],
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("chart.node");
    expect(r.error).toContain("station");
    // The rejection names the whole legal set, so it stays in sync with `station-incomplete`
    // rather than silently going stale if the set is edited without touching this assertion.
    expect(r.error).toContain("station-incomplete");
  });

  test("`station-incomplete` is a legal chart node class — a gate half-built, not a plain station", () => {
    const r = parse({
      entries: [{ id: "a", kind: "place", name: "A", facts: [], chart: { x: 0, y: 0, node: "station-incomplete" } }],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.entries[0]?.chart?.node).toBe("station-incomplete");
  });

  test("a non-boolean `ratified` is rejected — absent is the third state, not a falsy string", () => {
    const r = parse({
      entries: [{ id: "a", kind: "place", name: "A", facts: [], chart: { x: 0, y: 0, ratified: "no" } }],
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("chart.ratified");
  });

  test("a transit missing either cost is rejected — a leg with no cost has nothing to say", () => {
    const r = parse({
      entries: [
        { id: "a", kind: "place", name: "A", facts: [], chart: { x: 0, y: 0, transits: [{ to: "b", subjective: "6 wk" }] } },
        { id: "b", kind: "place", name: "B", facts: [], chart: { x: 1, y: 1 } },
      ],
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("realtime");
  });

  test("a transit naming an unknown entry is rejected", () => {
    const r = parse({
      entries: [
        { id: "a", kind: "place", name: "A", facts: [], chart: { x: 0, y: 0, transits: [{ to: "nowhere", subjective: "6 wk", realtime: "~14 mo" }] } },
      ],
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("nowhere");
  });

  test("a transit to an entry with NO chart position is rejected — an edge needs two ends", () => {
    // The requirement is a chart, not a kind: the case that actually happens is an author
    // adding the leg before the far end has coordinates, and "not a place" would misname it.
    const r = parse({
      entries: [
        { id: "a", kind: "place", name: "A", facts: [], chart: { x: 0, y: 0, transits: [{ to: "beltran", subjective: "6 wk", realtime: "~14 mo" }] } },
        { id: "beltran", kind: "person", name: "M. Beltran", facts: [] },
      ],
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("no chart position");
  });

  test("a transit naming its own node is rejected", () => {
    const r = parse({
      entries: [
        { id: "a", kind: "place", name: "A", facts: [], chart: { x: 0, y: 0, transits: [{ to: "a", subjective: "6 wk", realtime: "~14 mo" }] } },
      ],
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("two ends");
  });

  test("a well-formed chart node with the full ladder and a leg is accepted", () => {
    const r = parse({
      entries: [
        {
          id: "verdigris",
          kind: "place",
          name: "Verdigris",
          facts: [],
          chart: {
            x: 120,
            y: 60,
            node: "world",
            designation: "C-621c \u00b7 CHARTER AC-2",
            ratified: false,
            transits: [{ to: "three-sisters", subjective: "2 wk", realtime: "~5 mo" }],
          },
        },
        { id: "three-sisters", kind: "place", name: "Three Sisters Station", facts: [], chart: { x: 140, y: 40, node: "station" } },
      ],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.entries[0]?.chart?.ratified).toBe(false);
    expect(r.value.entries[0]?.chart?.transits).toHaveLength(1);
    expect(r.value.entries[1]?.chart?.node).toBe("station");
  });

  test("a non-string alias is rejected", () => {
    const r = parse({ entries: [{ id: "a", kind: "person", name: "A", facts: [], aliases: [7] }] });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("aliases");
  });

  test("a blank role or affiliation is rejected, naming the field", () => {
    for (const field of ["role", "affiliation"] as const) {
      const r = parse({ entries: [{ id: "a", kind: "person", name: "A", facts: [], [field]: "   " }] });
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.error).toContain(field);
      expect(r.error).toContain("a");
    }
  });

  test("a location naming a non-place entry is rejected, naming the wrong kind — never softened, it's structural", () => {
    const r = parse({
      entries: [
        { id: "beltran", kind: "person", name: "M. Beltran", facts: [], location: "early-harvest" },
        { id: "early-harvest", kind: "ship", name: "Early Harvest", facts: [] },
      ],
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("early-harvest");
    expect(r.error).toContain("ship");
    expect(r.error).toContain("place");
  });
});

/**
 * The developer hand-edits `codex.json` mid-campaign and will, on occasion, remove an
 * entry something else still points at. A dangling `links`/`location` reference is a SOFT
 * failure by default (dropped + warned), and a hard one under `{ strict: true }` — see
 * `validateCodexContent`'s doc comment and `projects/codex-v1/plan.md` §4. A transit's far
 * end is never softened by either mode.
 */
describe("validateCodexContent — drop-and-warn vs. strict mode (§4)", () => {
  test("by default, a dangling link is DROPPED, not rejected — the entry survives with the reference removed", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const r = parse({
        entries: [{ id: "beltran", kind: "person", name: "M. Beltran", facts: [], links: ["shai"] }],
      });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value.entries[0]?.links).toEqual([]);
      expect(warn).toHaveBeenCalledTimes(1);
      const [line] = warn.mock.calls[0] ?? [];
      expect(String(line)).toContain("beltran");
      expect(String(line)).toContain("shai");
    } finally {
      warn.mockRestore();
    }
  });

  test("only the dangling link is dropped — a sibling link that resolves survives untouched", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const r = parse({
        entries: [
          { id: "beltran", kind: "person", name: "M. Beltran", facts: [], links: ["shai", "aubade"] },
          { id: "aubade", kind: "place", name: "Aubade", facts: [] },
        ],
      });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value.entries[0]?.links).toEqual(["aubade"]);
    } finally {
      warn.mockRestore();
    }
  });

  test("by default, a dangling location is DROPPED, not rejected — the entry survives with no location", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const r = parse({
        entries: [{ id: "beltran", kind: "person", name: "M. Beltran", facts: [], location: "nowhere" }],
      });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value.entries[0]?.location).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
      const [line] = warn.mock.calls[0] ?? [];
      expect(String(line)).toContain("beltran");
      expect(String(line)).toContain("nowhere");
    } finally {
      warn.mockRestore();
    }
  });

  test("{ strict: true } rejects a dangling link exactly as the old unconditional behaviour did", () => {
    const r = validateCodexContent(
      { entries: [{ id: "beltran", kind: "person", name: "M. Beltran", facts: [], links: ["shai"] }] },
      { strict: true },
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("beltran");
    expect(r.error).toContain("shai");
  });

  test("{ strict: true } rejects a dangling location exactly as the old unconditional behaviour did", () => {
    const r = validateCodexContent(
      { entries: [{ id: "beltran", kind: "person", name: "M. Beltran", facts: [], location: "nowhere" }] },
      { strict: true },
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("nowhere");
    expect(r.error).toContain("location");
  });

  test("{ strict: true } still rejects a location naming a non-place entry — structural, not a reference softening", () => {
    const r = validateCodexContent(
      {
        entries: [
          { id: "beltran", kind: "person", name: "M. Beltran", facts: [], location: "early-harvest" },
          { id: "early-harvest", kind: "ship", name: "Early Harvest", facts: [] },
        ],
      },
      { strict: true },
    );
    expect(r.ok).toBe(false);
  });

  test("a well-formed file (no dangling refs) is identical under strict and non-strict — strict only tightens rejection", () => {
    const r = validateCodexContent(goodFile, { strict: true });
    expect(r.ok).toBe(true);
  });

  test("a transit to an unknown entry is rejected in BOTH modes — never softened", () => {
    const raw = {
      entries: [
        {
          id: "a",
          kind: "place",
          name: "A",
          facts: [],
          chart: { x: 0, y: 0, transits: [{ to: "nowhere", subjective: "6 wk", realtime: "~14 mo" }] },
        },
      ],
    };
    expect(validateCodexContent(raw).ok).toBe(false);
    expect(validateCodexContent(raw, { strict: true }).ok).toBe(false);
  });
});

describe("parseCodexFile", () => {
  test("malformed JSON is a Result rejection, not a throw", () => {
    const r = parseCodexFile("{ entries: [ ");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("not valid JSON");
  });

  test("valid JSON goes on to the schema gate", () => {
    expect(parseCodexFile(JSON.stringify(goodFile)).ok).toBe(true);
    expect(parseCodexFile(JSON.stringify({ entries: [{ id: "a" }] })).ok).toBe(false);
  });

  test("the options parameter passes through to validateCodexContent — strict tightens rejection here too", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const text = JSON.stringify({
        entries: [{ id: "beltran", kind: "person", name: "M. Beltran", facts: [], links: ["shai"] }],
      });
      expect(parseCodexFile(text).ok).toBe(true);
      expect(parseCodexFile(text, { strict: true }).ok).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("codexIndex", () => {
  test("indexes every entry by id", () => {
    const r = parseCodexFile(JSON.stringify(goodFile));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const index = codexIndex(r.value);
    expect(index.get("beltran")?.name).toBe("M. Beltran");
    expect(index.size).toBe(2);
  });
});

describe("validateCodexContent — a lancer's file: `pilot` on a person entry (decisions/0205 point 8)", () => {
  const lancer = (pilot: unknown, kind = "person") => ({
    entries: [{ id: "guvna", kind, name: "Montgomery Chapman", facts: [], pilot }],
  });

  test("a person entry's pilot id carries through; an entry without one stays without one", () => {
    const r = parse({ entries: [...lancer("p-guvna").entries, { id: "beltran", kind: "person", name: "M. Beltran", facts: [] }] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.entries[0]?.pilot).toBe("p-guvna");
    expect(r.value.entries[1] && "pilot" in r.value.entries[1]).toBe(false);
  });

  test("a blank or non-string pilot is rejected, naming the field", () => {
    for (const bad of ["", "  ", 7]) {
      const r = parse(lancer(bad));
      expect(r.ok).toBe(false);
      if (r.ok) continue;
      expect(r.error).toContain("guvna");
      expect(r.error).toContain("pilot");
    }
  });

  test("a pilot on a non-person entry is rejected — a lancer is a person; structural, in both modes", () => {
    for (const strict of [false, true]) {
      const r = validateCodexContent(lancer("p-guvna", "ship"), { strict });
      expect(r.ok).toBe(false);
      if (r.ok) continue;
      expect(r.error).toContain("person");
    }
  });

  test("two entries filing the same pilot are rejected, naming both — one file per lancer", () => {
    const r = parse({
      entries: [
        { id: "guvna", kind: "person", name: "Montgomery Chapman", facts: [], pilot: "p-guvna" },
        { id: "guvna-2", kind: "person", name: "Monty", facts: [], pilot: "p-guvna" },
      ],
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("guvna");
    expect(r.error).toContain("guvna-2");
  });

  test("with no pilot set to check against, any pilot id passes — the seed is validated without a roster", () => {
    const r = validateCodexContent(lancer("p-nobody"), { strict: true });
    expect(r.ok).toBe(true);
  });

  test("an unknown pilot id is DROPPED with a warning by default — the entry survives as a plain person", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const r = validateCodexContent(
        { entries: [...lancer("p-gone").entries, { id: "whiz", kind: "person", name: "Percival", facts: [], pilot: "p-whiz" }] },
        { pilotIds: new Set(["p-whiz"]) },
      );
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value.entries[0]?.id).toBe("guvna");
      expect(r.value.entries[0] && "pilot" in r.value.entries[0]).toBe(false);
      expect(r.value.entries[1]?.pilot).toBe("p-whiz");
      expect(warn).toHaveBeenCalledTimes(1);
      const [line] = warn.mock.calls[0] ?? [];
      expect(String(line)).toContain("guvna");
      expect(String(line)).toContain("p-gone");
    } finally {
      warn.mockRestore();
    }
  });

  test("{ strict: true } rejects an unknown pilot id when a pilot set is given", () => {
    const r = validateCodexContent(lancer("p-gone"), { strict: true, pilotIds: new Set(["p-whiz"]) });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("p-gone");
  });
});
