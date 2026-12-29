/**
 * The content-only lookups behind ROLODEX.reg, driven with no DOM.
 *
 * The codex is one payload for everyone (`decisions/0157`): there is no reveal map and no
 * audience to test here any more, so this file pins the joins a card needs against the
 * codex's own content: a cross-link's target, a location's place file, the files that cite
 * an entry, the brief, and the index's grouping.
 */
import { describe, expect, test } from "bun:test";
import type { CodexContent } from "@lancer-vtt/domain";
import { codexIndex } from "@lancer-vtt/domain";
import {
  affiliationChip,
  aliasesRow,
  briefFiles,
  crossLinks,
  fileReference,
  filterSpineEntries,
  firstRecordExcerpt,
  inboundLinks,
  kindTallies,
  locationRow,
  matchesSpineQuery,
  namedIn,
  spineCursorStep,
  spineFlatOrder,
  spineGroups,
  splitAnnotation,
  splitStamp,
  standingRow,
} from "./codexView";

const content: CodexContent = {
  entries: [
    {
      id: "beltran",
      kind: "person",
      name: "Dispatch Officer Miko Beltran",
      aliases: ["M. Beltran"],
      role: "Junior dispatch officer",
      affiliation: "Union",
      location: "aubade",
      facts: [
        { id: "posting", text: "POSTING: Colonial Escort Desk, Rainier Station." },
        { id: "annotations", text: "ANNOTATIONS: do NOT drink the water at the St. Helens transfer." },
      ],
      links: ["aubade", "night-guild", "beltran"],
    },
    {
      id: "aubade",
      kind: "place",
      name: "Aubade",
      aliases: [],
      facts: [{ id: "status", text: "STATUS: evacuation in progress." }],
      links: [],
    },
    {
      id: "night-guild",
      kind: "org",
      name: "The Night Guild",
      aliases: [],
      facts: [{ id: "nothing", text: "No record." }],
      links: [],
    },
  ],
};

const index = codexIndex(content);
const entry = (id: string) => index.get(id)!;

describe("affiliationChip", () => {
  test("upper-cases the authored affiliation", () => {
    expect(affiliationChip(entry("beltran"))).toBe("UNION");
  });

  test("an entry with no affiliation is ??? — a filed value, not a blank", () => {
    expect(affiliationChip(entry("aubade"))).toBe("???");
  });
});

describe("locationRow", () => {
  test("a location resolves to the place's file: its id and name (F5 — the row opens it)", () => {
    expect(locationRow(entry("beltran"), index)).toEqual({ kind: "known", entryId: "aubade", name: "Aubade" });
  });

  test("an entry with no authored location renders no row at all", () => {
    expect(locationRow(entry("aubade"), index)).toEqual({ kind: "none" });
  });

  test("a dangling location degrades to 'none' rather than throwing", () => {
    const dangling = { ...entry("beltran"), location: "nowhere" };
    expect(locationRow(dangling, index)).toEqual({ kind: "none" });
  });
});

describe("crossLinks", () => {
  test("chips every resolvable link, in authored order", () => {
    const chips = crossLinks(entry("beltran"), index);
    expect(chips.map((e) => e.id)).toEqual(["aubade", "night-guild"]);
  });

  test("a self-link is dropped — a chip back to the open card is noise", () => {
    const chips = crossLinks(entry("beltran"), index);
    expect(chips.map((e) => e.id)).not.toContain("beltran");
  });

  test("a dangling link is dropped rather than throwing", () => {
    const dangling = { ...entry("beltran"), links: ["nowhere"] };
    expect(crossLinks(dangling, index)).toEqual([]);
  });
});

// ── who cites whom: NAMED IN (F5) and the brief (F2), `decisions/0205` ──────────────────

const linked = (
  id: string,
  kind: CodexContent["entries"][number]["kind"],
  more: { links?: string[]; facts?: string[] } = {},
): CodexContent["entries"][number] => ({
  id,
  kind,
  name: id.toUpperCase(),
  aliases: [],
  facts: (more.facts ?? []).map((text, i) => ({ id: `f${i}`, text })),
  links: more.links ?? [],
});

// harvest is cited by 3 (estrella, beltran, shai), aubade by 2 (estrella, harvest), shai by 1
// (harvest), estrella by 0. beltran links harvest twice and itself once.
const web = [
  linked("estrella", "person", { links: ["aubade", "harvest"] }),
  linked("harvest", "ship", { links: ["aubade", "shai"], facts: ["MANIFEST: settlers, 4,000.", "ANNOTATIONS — PEETY: all aboard."] }),
  linked("beltran", "person", { links: ["harvest", "harvest", "beltran"] }),
  linked("aubade", "place"),
  linked("shai", "person", { links: ["harvest"] }),
];

describe("inboundLinks", () => {
  test("maps each entry to the entries that link to it, in authored order", () => {
    const inbound = inboundLinks(web);
    expect(inbound.get("harvest")!.map((e) => e.id)).toEqual(["estrella", "beltran", "shai"]);
    expect(inbound.get("aubade")!.map((e) => e.id)).toEqual(["estrella", "harvest"]);
    expect(inbound.get("estrella")).toEqual([]);
  });

  test("a repeated link counts once and a self-link not at all", () => {
    expect(inboundLinks(web).get("beltran")).toEqual([]);
    expect(inboundLinks(web).get("harvest")!.filter((e) => e.id === "beltran")).toHaveLength(1);
  });

  test("a `location` is not a citation — only `links` are", () => {
    const located = [{ ...linked("shai", "person"), location: "aubade" }, linked("aubade", "place")];
    expect(inboundLinks(located).get("aubade")).toEqual([]);
  });
});

describe("namedIn", () => {
  const inbound = inboundLinks(web);
  const byId = (id: string) => web.find((e) => e.id === id)!;

  test("lists the files that cite this one", () => {
    expect(namedIn(byId("aubade"), inbound).map((e) => e.id)).toEqual(["estrella", "harvest"]);
  });

  test("leaves out a file this one already links back to — that is already an ASSOCIATED RECORDS chip", () => {
    // harvest ↔ shai is mutual, so shai's file names harvest under ASSOCIATED RECORDS only.
    expect(namedIn(byId("harvest"), inbound).map((e) => e.id)).toEqual(["estrella", "beltran"]);
    expect(namedIn(byId("shai"), inbound)).toEqual([]);
  });
});

describe("briefFiles", () => {
  test("ranks by citation count, most-cited first", () => {
    expect(briefFiles(web).map((f) => [f.entry.id, f.cited])).toEqual([
      ["harvest", 3],
      ["aubade", 2],
      ["shai", 1],
    ]);
  });

  test("a tie keeps authored order", () => {
    const tie = [linked("a", "person", { links: ["c"] }), linked("b", "person", { links: ["d"] }), linked("d", "place"), linked("c", "place")];
    expect(briefFiles(tie).map((f) => f.entry.id)).toEqual(["d", "c"]);
  });

  test("caps at the limit, and a file nobody cites never makes the row", () => {
    expect(briefFiles(web, 2).map((f) => f.entry.id)).toEqual(["harvest", "aubade"]);
    expect(briefFiles(web).some((f) => f.entry.id === "estrella" || f.entry.id === "beltran")).toBe(false);
    expect(briefFiles([linked("lonely", "person")])).toEqual([]);
  });
});

describe("firstRecordExcerpt", () => {
  test("the first filed record's body, stamp stripped", () => {
    expect(firstRecordExcerpt(web.find((e) => e.id === "harvest")!)).toBe("settlers, 4,000.");
  });

  test("skips an annotation, and an entry with no record has no excerpt", () => {
    expect(firstRecordExcerpt(linked("x", "person", { facts: ["ANNOTATIONS — PEETY: hi.", "STATUS: live."] }))).toBe("live.");
    expect(firstRecordExcerpt(linked("y", "person"))).toBe("");
  });
});

// ── the spine (`.rlx-spine`) — Phase 4 of `codex-v1` ─────────────────────────────────

const spineEntry = (id: string, kind: CodexContent["entries"][number]["kind"], name: string): CodexContent["entries"][number] => ({
  id,
  kind,
  name,
  aliases: [],
  facts: [],
  links: [],
});

describe("spineGroups", () => {
  test("groups in the FIXED order — person, place, org, faction, ship — regardless of authored order", () => {
    // Authored order below is deliberately scrambled (ship first, person last) to prove the
    // grouping order comes from SPINE_KIND_ORDER, not from the input array's own order.
    const scrambled = [
      spineEntry("early-harvest", "ship", "Early Harvest"),
      spineEntry("union", "faction", "Union"),
      spineEntry("night-guild", "org", "The Night Guild"),
      spineEntry("aubade", "place", "Aubade"),
      spineEntry("beltran", "person", "Beltran"),
    ];
    expect(spineGroups(scrambled).map((g) => g.kind)).toEqual(["person", "place", "org", "faction", "ship"]);
  });

  test("a kind with nothing in the file prints NO heading — the group is absent, not present-with-zero-rows", () => {
    // No faction, no ship anywhere in this content.
    const partial = [spineEntry("beltran", "person", "Beltran"), spineEntry("aubade", "place", "Aubade"), spineEntry("night-guild", "org", "Night Guild")];
    const groups = spineGroups(partial);
    expect(groups.map((g) => g.kind)).toEqual(["person", "place", "org"]);
    expect(groups.some((g) => g.kind === "faction" || g.kind === "ship")).toBe(false);
  });

  test("faction heads as POWERS and ship heads as VESSELS — the heading is not the kind's own name", () => {
    const both = [spineEntry("union", "faction", "Union"), spineEntry("early-harvest", "ship", "Early Harvest")];
    const groups = spineGroups(both);
    expect(groups.find((g) => g.kind === "faction")?.heading).toBe("POWERS");
    expect(groups.find((g) => g.kind === "ship")?.heading).toBe("VESSELS");
  });

  test("the three kinds whose heading IS the plural of their own name", () => {
    const all = [spineEntry("aubade", "place", "Aubade"), spineEntry("beltran", "person", "Beltran"), spineEntry("night-guild", "org", "Night Guild")];
    const groups = spineGroups(all);
    expect(groups.find((g) => g.kind === "person")?.heading).toBe("PERSONS");
    expect(groups.find((g) => g.kind === "place")?.heading).toBe("PLACES");
    expect(groups.find((g) => g.kind === "org")?.heading).toBe("ORGS");
  });

  test("within a group, entries keep their AUTHORED relative order — grouping doesn't re-sort", () => {
    const twoPersons = [spineEntry("shai", "person", "Shai Anand"), spineEntry("beltran", "person", "Beltran")];
    const groups = spineGroups(twoPersons);
    expect(groups[0]?.entries.map((e) => e.id)).toEqual(["shai", "beltran"]);
  });

  test("an empty file produces no groups at all", () => {
    expect(spineGroups([])).toEqual([]);
  });
});

describe("spineFlatOrder", () => {
  test("flattens the grouped shape into the exact order the spine renders — and the cursor steps through", () => {
    const scrambled = [spineEntry("early-harvest", "ship", "Early Harvest"), spineEntry("beltran", "person", "Beltran"), spineEntry("aubade", "place", "Aubade")];
    expect(spineFlatOrder(scrambled).map((e) => e.id)).toEqual(["beltran", "aubade", "early-harvest"]);
  });
});

describe("the LANCERS group (decisions/0205 point 6)", () => {
  const lancerRow = { id: "p-whiz", kind: "lancer" as const, name: "Whiz", role: "Percival Roundabout", meta: "CASS · STARFIGHTER" };

  test("lancers head the index, above PERSONS", () => {
    const groups = spineGroups([spineEntry("beltran", "person", "Beltran"), lancerRow]);
    expect(groups.map((g) => g.heading)).toEqual(["LANCERS", "PERSONS"]);
    expect(spineFlatOrder([spineEntry("beltran", "person", "Beltran"), lancerRow]).map((e) => e.id)).toEqual(["p-whiz", "beltran"]);
  });

  test("a lancer's PLAYER · MECH line is searchable — it is on the row", () => {
    expect(matchesSpineQuery(lancerRow, "cass")).toBe(true);
    expect(matchesSpineQuery(lancerRow, "starfighter")).toBe(true);
  });

  test("BY CLASS tallies count each non-empty class, in the index's order", () => {
    const rows = [spineEntry("aubade", "place", "Aubade"), lancerRow, spineEntry("beltran", "person", "B"), spineEntry("shai", "person", "S")];
    expect(kindTallies(rows)).toEqual([
      { kind: "lancer", heading: "LANCERS", count: 1 },
      { kind: "person", heading: "PERSONS", count: 2 },
      { kind: "place", heading: "PLACES", count: 1 },
    ]);
  });
});

describe("matchesSpineQuery", () => {
  const beltran = { ...spineEntry("beltran", "person", "Dispatch Officer Miko Beltran"), role: "Junior dispatch officer" };

  test("an empty (or whitespace) query matches everything", () => {
    expect(matchesSpineQuery(beltran, "")).toBe(true);
    expect(matchesSpineQuery(beltran, "   ")).toBe(true);
  });

  test("matches the name, case-insensitively", () => {
    expect(matchesSpineQuery(beltran, "beltran")).toBe(true);
    expect(matchesSpineQuery(beltran, "MIKO")).toBe(true);
  });

  test("matches the role/standing line shown under the name", () => {
    expect(matchesSpineQuery(beltran, "dispatch officer")).toBe(true);
  });

  test("a non-matching query matches nothing", () => {
    expect(matchesSpineQuery(beltran, "aubade")).toBe(false);
  });

  test("an entry with no role never matches on role text that isn't there", () => {
    const noRole = spineEntry("aubade", "place", "Aubade");
    expect(matchesSpineQuery(noRole, "aubade")).toBe(true);
    expect(matchesSpineQuery(noRole, "colonial")).toBe(false);
  });
});

describe("filterSpineEntries", () => {
  const all = [
    { ...spineEntry("beltran", "person", "Beltran"), role: "Dispatch officer" },
    spineEntry("aubade", "place", "Aubade"),
    spineEntry("union", "faction", "Union"),
  ];

  test("an empty kind set is the chips' resting state — no kind filtering at all", () => {
    expect(filterSpineEntries(all, { query: "", kinds: new Set() }).map((e) => e.id)).toEqual(["beltran", "aubade", "union"]);
  });

  test("a non-empty kind set narrows to only those kinds", () => {
    const result = filterSpineEntries(all, { query: "", kinds: new Set(["person", "place"]) });
    expect(result.map((e) => e.id)).toEqual(["beltran", "aubade"]);
  });

  test("query and kind filter combine — AND, not OR", () => {
    // "aubade" matches nothing under the person+place kind set once it's also required to
    // match the query text "union" (which only Union's name carries, and Union is filtered
    // out by kind).
    expect(filterSpineEntries(all, { query: "union", kinds: new Set(["person", "place"]) })).toEqual([]);
    expect(filterSpineEntries(all, { query: "beltran", kinds: new Set(["person", "place"]) }).map((e) => e.id)).toEqual(["beltran"]);
  });
});

describe("spineCursorStep", () => {
  const order = [spineEntry("a", "person", "A"), spineEntry("b", "person", "B"), spineEntry("c", "person", "C")];

  test("no cursor yet: ↓ lands on the first row, ↑ lands on the last", () => {
    expect(spineCursorStep(order, null, 1)).toBe("a");
    expect(spineCursorStep(order, null, -1)).toBe("c");
  });

  test("steps forward/backward through the middle", () => {
    expect(spineCursorStep(order, "a", 1)).toBe("b");
    expect(spineCursorStep(order, "b", 1)).toBe("c");
    expect(spineCursorStep(order, "c", -1)).toBe("b");
  });

  test("clamps at either end — no wraparound", () => {
    expect(spineCursorStep(order, "c", 1)).toBe("c");
    expect(spineCursorStep(order, "a", -1)).toBe("a");
  });

  test("a cursor id no longer in the (filtered) order re-anchors like no cursor at all", () => {
    expect(spineCursorStep(order, "gone", 1)).toBe("a");
    expect(spineCursorStep(order, "gone", -1)).toBe("c");
  });

  test("an empty order has nowhere to land", () => {
    expect(spineCursorStep([], null, 1)).toBeNull();
    expect(spineCursorStep([], "a", 1)).toBeNull();
  });
});

// ── splitStamp / splitAnnotation — Phase 5's RECORD column, plan.md §6 ────────────────
//
// Every string below is copied verbatim out of the repo-versioned `codex/session-one.codex.json`
// (`beltran.posting`, `union.escort-desk`, `union.presence`, `st-helens.annotations`,
// `rocket-sans-pareil.annotations`, `shai.annotations`) — the project's own instruction is to
// test against the served seed, not invented strings, and the tracker's Gotchas name the exact
// facts to use. The one exception is `splitStamp`'s no-match fallback: every one of the seed's
// 45 non-annotation facts carries a stamp, so that case is necessarily synthetic.

describe("splitStamp", () => {
  test("the em-dash separator (`— GRADE:`) — beltran.posting", () => {
    expect(
      splitStamp(
        "PERSONNEL FILE — GRADE: junior dispatch officer. POSTING: Colonial Escort Desk, Union administrative offices, Rainier Station, Ring 10 // Cascade Line.",
      ),
    ).toEqual({
      stamp: "PERSONNEL FILE",
      body: "GRADE: junior dispatch officer. POSTING: Colonial Escort Desk, Union administrative offices, Rainier Station, Ring 10 // Cascade Line.",
    });
  });

  test("the plain colon separator — union.presence", () => {
    expect(
      splitStamp(
        "STANDING: administrative authority of record, Ring 10 // Cascade Line. Gate infrastructure, colonial charters, and escort taskings across the region originate under this seal.",
      ),
    ).toEqual({
      stamp: "STANDING",
      body: "administrative authority of record, Ring 10 // Cascade Line. Gate infrastructure, colonial charters, and escort taskings across the region originate under this seal.",
    });
  });

  test("a comma-bearing stamp — union.escort-desk (one of the five the served seed carries)", () => {
    expect(
      splitStamp(
        "BUREAU OF RECORD, THIS FILE: Colonial Escort Desk — the office that contracts lances to accompany chartered colonial transit. Offices: Rainier Station.",
      ),
    ).toEqual({
      stamp: "BUREAU OF RECORD, THIS FILE",
      body: "Colonial Escort Desk — the office that contracts lances to accompany chartered colonial transit. Offices: Rainier Station.",
    });
  });

  test("no leading ALL-CAPS run — the fallback renders the raw string unchanged (synthetic: no record in the served corpus lacks a stamp)", () => {
    const text = "this line has no leading stamp at all, lowercase straight through.";
    expect(splitStamp(text)).toEqual({ stamp: null, body: text });
  });
});

describe("splitAnnotation", () => {
  test("the shortest annotation in the served seed — st-helens.annotations", () => {
    expect(splitAnnotation('ANNOTATIONS — M. BELTRAN: "The water advisory stands."')).toEqual({
      byline: "M. BELTRAN",
      quote: '"The water advisory stands."',
    });
  });

  test("a comma INSIDE the byline — rocket-sans-pareil.annotations (`T. BRANDT, FOREMAN`)", () => {
    expect(
      splitAnnotation(
        'ANNOTATIONS — T. BRANDT, FOREMAN: "They are not interchangeable. Whatever anyone tells you, they are not interchangeable."',
      ),
    ).toEqual({
      byline: "T. BRANDT, FOREMAN",
      quote: '"They are not interchangeable. Whatever anyone tells you, they are not interchangeable."',
    });
  });

  test("a longer comma-bearing byline — shai.annotations (`FILED BY PEETY, ADMINISTRATIVE NHP`)", () => {
    expect(
      splitAnnotation(
        'ANNOTATIONS — FILED BY PEETY, ADMINISTRATIVE NHP: "Commander Anand is the only member of this mission who does not slow down when I ask him to hurry. Retain him."',
      ),
    ).toEqual({
      byline: "FILED BY PEETY, ADMINISTRATIVE NHP",
      quote: '"Commander Anand is the only member of this mission who does not slow down when I ask him to hurry. Retain him."',
    });
  });

  test("a plain filed record is not an annotation — null, so it stays in the numbered register", () => {
    expect(splitAnnotation("STANDING: administrative authority of record, Ring 10 // Cascade Line.")).toBeNull();
  });

  test("ANNOTATIONS with a colon but no em dash also fails to match — the em dash is load-bearing, not decorative", () => {
    expect(splitAnnotation("ANNOTATIONS: no byline separator here.")).toBeNull();
  });
});

// ── the identity plate (`.rlx-lcol`) — Phase 5's left column, plan.md §6 ──────────────
//
// `role`/`aliases` are genuinely optional in the schema, and this file's own top fixture
// already carries both shapes: `beltran` authors both, `aubade` authors neither (its `aliases`
// is `[]`, not absent — `aliases` always normalizes to at least `[]` at load, per `types.ts`).
// Reused rather than adding a third fixture.

describe("standingRow", () => {
  test("the entry's own role — beltran", () => {
    expect(standingRow(entry("beltran"))).toBe("Junior dispatch officer");
  });

  test("no authored role renders the shared empty-state dash — aubade", () => {
    expect(standingRow(entry("aubade"))).toBe("—");
  });
});

describe("aliasesRow", () => {
  test("a single alias — beltran", () => {
    expect(aliasesRow(entry("beltran"))).toBe("M. Beltran");
  });

  test("multiple aliases join in authored order, middle-dot separated", () => {
    const many = { ...entry("beltran"), aliases: ["M. Beltran", "Dispatch"] };
    expect(aliasesRow(many)).toBe("M. Beltran · Dispatch");
  });

  test("an empty aliases array renders the shared empty-state dash — aubade", () => {
    expect(aliasesRow(entry("aubade"))).toBe("—");
  });
});

describe("fileReference", () => {
  test("UCA/R10 · <id>, id upper-cased — beltran", () => {
    expect(fileReference(entry("beltran"))).toBe("UCA/R10 · BELTRAN");
  });

  test("a hyphenated id upper-cases as one token, not two — night-guild", () => {
    expect(fileReference(entry("night-guild"))).toBe("UCA/R10 · NIGHT-GUILD");
  });
});
