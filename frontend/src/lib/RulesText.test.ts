/**
 * `<RulesText>`'s parser, driven by the REAL corpus rather than synthetic `"a<br>b"` strings.
 *
 * The load-bearing cases are read straight off `@massif/lancer-data` through the app's own
 * compendium loader — so if upstream restructures a body (or our ingest starts normalizing it),
 * these fail instead of quietly certifying a shape the app no longer receives.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { decodeEntities, parseInline, parseRulesText, type RulesBlock, type RulesInline } from "./RulesText";

/** Flatten a parsed run back to its visible characters — the "no rules text was lost" assertion. */
function plain(nodes: RulesInline[]): string {
  return nodes
    .map((n) => {
      if (n.kind === "text") return n.text;
      if (n.kind === "break") return " "; // matches `visibleChars`'s block-tag-as-space normalization
      return plain(n.kids);
    })
    .join("");
}

function blockText(b: RulesBlock): string {
  return b.kind === "p" ? plain(b.kids) : b.items.map(plain).join(" | ");
}

/**
 * Both sides of the "no rules text was lost" comparison, normalized the same way, then whitespace-
 * collapsed. The two tag classes have to normalize differently or the assertion fails on formatting
 * rather than on loss: a **block** tag becomes a space (the parse joins its blocks with one, so the
 * source needs the same separator), while an **inline** tag becomes nothing (the corpus really does
 * write `your thrusters<i></i>.`, and turning that into a space would invent one the parse can't have).
 *
 * Entity decoding is shared with the parser rather than re-implemented — the sweep's property is
 * "no rules text or block boundary was lost", and decoding has its own independent test below, so
 * borrowing it here doesn't make the sweep circular about anything it actually asserts.
 */
function visibleChars(text: string): string {
  return decodeEntities(
    text
      .replace(/<\/?[a-zA-Z][^>]*$/, "") // markup debris the parser drops too — see TRAILING_BROKEN_TAG
      .replace(/<\/?(?:br|p|ul|ol|li)\b[^>]*>/gi, " ")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/\s+/g, " ")
    .trim();
}

/** Every talent rank in the loaded packs, as raw description strings. */
function allRankDescriptions(): string[] {
  return loadCoreCompendium()
    .list("talent")
    .flatMap((t) => t.ranks)
    .map((r) => (r as { description?: string }).description)
    .filter((d): d is string => typeof d === "string" && d.trim() !== "");
}

/**
 * Every prose string the bundled packs carry, harvested by walking the parsed items for the field
 * names that hold rules text. A recursive walk rather than a per-type accessor list: the schemas
 * `passthrough()`, so an upstream field this test doesn't know about still gets swept.
 */
function allProse(): string[] {
  const PROSE_FIELDS = new Set(["description", "detail", "effect", "terse", "trigger", "on_hit", "on_attack", "on_crit"]);
  const out: string[] = [];
  const walk = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node === null || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      if (typeof value === "string") {
        if (PROSE_FIELDS.has(key) && value.trim() !== "") out.push(value);
      } else walk(value);
    }
  };
  const compendium = loadCoreCompendium();
  for (const pack of compendium.packs) walk(pack.items);
  return out;
}

/** The talent rank the developer screenshotted: ENGINEER I, "Prototype". */
function engineerRank1(): string {
  const talent = loadCoreCompendium().getById("talent", "t_engineer");
  const description = (talent?.ranks[0] as { description?: string } | undefined)?.description;
  if (typeof description !== "string") throw new Error("t_engineer rank 1 description missing from the compendium");
  return description;
}

describe("parseRulesText — against the real compendium", () => {
  test("the source really is HTML with no newlines (the premise these tests rest on)", () => {
    const raw = engineerRank1();
    expect(raw).toContain("<br>");
    expect(raw).not.toContain("\n");
  });

  test("t_engineer rank I splits into its seven printed blocks, in order, losing no text", () => {
    const blocks = parseRulesText(engineerRank1());
    expect(blocks.map((b) => b.kind)).toEqual(["p", "p", "p", "p", "p", "p", "p"]);
    // Each block's opening words, transcribed from the printed rank — not re-derived from the parse.
    expect(blocks.map((b) => blockText(b).slice(0, 34))).toEqual([
      "When you perform a Full Repair, yo",
      "Prototype Weapon",
      "Main [Melee, CQB, Rifle, Cannon, L",
      "This weapon is an experimental pro",
      "When you install it, or during a F",
      "Damage: 1d6+2 Kinetic, Explosive o",
      "This weapon counts as an integrate",
    ]);
    // Nothing is dropped: every visible character of the source survives the round trip.
    expect(visibleChars(blocks.map((b) => blockText(b)).join(" "))).toBe(visibleChars(engineerRank1()));
  });

  test("a real `<ul>` talent rank becomes a list block, not runaway paragraphs", () => {
    const withList = allRankDescriptions().find((d) => d.includes("<ul>"));
    expect(withList).toBeDefined();
    const blocks = parseRulesText(withList!);
    const list = blocks.find((b) => b.kind === "ul");
    expect(list).toBeDefined();
    expect((list as { items: RulesInline[][] }).items.length).toBeGreaterThan(1);
    // A `<li>`'s own text is never split into paragraphs by the `<br>` splitter.
    for (const item of (list as { items: RulesInline[][] }).items) expect(plain(item).trim()).not.toBe("");
  });

  test("`<b>` in a real body survives as emphasis rather than being stripped", () => {
    const bolded = allRankDescriptions().find((d) => d.includes("<b>"));
    expect(bolded).toBeDefined();
    const flat: RulesInline[] = [];
    const walk = (ns: RulesInline[]) => {
      for (const n of ns) {
        flat.push(n);
        if (n.kind !== "text" && n.kind !== "break") walk(n.kids);
      }
    };
    walk(parseRulesText(bolded!).flatMap((b) => (b.kind === "p" ? b.kids : b.items.flat())));
    expect(flat.some((n) => n.kind === "strong")).toBe(true);
  });

  test("every prose string in the corpus parses to at least one block and loses no visible text", () => {
    const descriptions = allProse();
    // Guards the sweep against silently checking nothing if the compendium shape changes. This is the
    // test that found both corpus malformations the parser has to tolerate (an unclosed `<ul>`, a
    // `<br>` inside an `<li>`) — a hand-picked sample would have missed both.
    expect(descriptions.length).toBeGreaterThan(500);
    for (const raw of descriptions) {
      const blocks = parseRulesText(raw);
      expect(blocks.length).toBeGreaterThan(0);
      // List items join with a space here, not the ` | ` display separator, so the two sides compare.
      const got = blocks.map((b) => (b.kind === "p" ? blockText(b) : b.items.map(plain).join(" "))).join(" ");
      expect(visibleChars(got)).toBe(visibleChars(raw));
    }
  });
});

describe("parseInline — malformed and hostile input", () => {
  test("an unknown tag is transparent: dropped, its text kept", () => {
    expect(plain(parseInline("a <span class='horus--subtle'>b</span> c"))).toBe("a b c");
  });

  test("a stray close tag is ignored rather than eating the clause", () => {
    expect(plain(parseInline("plain</b> tail"))).toBe("plain tail");
  });

  test("an unclosed emphasis still yields its contents", () => {
    const nodes = parseInline("lead <b>bold to the end");
    expect(plain(nodes)).toBe("lead bold to the end");
    expect(nodes.some((n) => n.kind === "strong")).toBe(true);
  });

  test("entities decode on text nodes only — a decoded angle bracket is never re-read as a tag", () => {
    const nodes = parseInline("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(nodes).toEqual([{ kind: "text", text: "<script>alert(1)</script>" }]);
  });

  test("a real script tag is consumed as markup, so its body renders as inert text", () => {
    // The parser emits text nodes, which React escapes — there is no injection path either way.
    expect(plain(parseInline("<script>alert(1)</script>"))).toBe("alert(1)");
  });

  test("numeric and named entities both decode, `&nbsp;` faithfully to U+00A0", () => {
    expect(plain(parseInline("A&nbsp;B &amp; C &#39;D&#39; &#x2014; E"))).toBe("A\u00a0B & C 'D' — E");
  });
});

describe("parseRulesText — block edges", () => {
  test("a body with no markup is one paragraph", () => {
    expect(parseRulesText("A plain, unpretentious mech.")).toEqual([
      { kind: "p", kids: [{ kind: "text", text: "A plain, unpretentious mech." }] },
    ]);
  });

  test("`<br>` and `<br><br>` produce the same single boundary", () => {
    expect(parseRulesText("one<br><br>two")).toEqual(parseRulesText("one<br>two"));
  });

  test("`<p>` boundaries are normalized to the same delimiter as `<br>`", () => {
    expect(parseRulesText("<p>one</p><p>two</p>").map(blockText)).toEqual(["one", "two"]);
  });

  test("empty and whitespace-only bodies render nothing", () => {
    expect(parseRulesText("")).toEqual([]);
    expect(parseRulesText("<br> <br>")).toEqual([]);
  });

  test("an unclosed `<ul>` still yields its bullets (t_technophile III ships one)", () => {
    const blocks = parseRulesText("Gain:<ul><li>one</li><li>two");
    expect(blocks.map((b) => b.kind)).toEqual(["p", "ul"]);
    expect((blocks[1] as { items: RulesInline[][] }).items.map(plain)).toEqual(["one", "two"]);
  });

  test("a `<br>` inside a `<li>` breaks the line rather than fusing two sentences (t_infiltrator III)", () => {
    const blocks = parseRulesText("<ul><li>bullet.<br>Closing note.</li></ul>");
    const item = (blocks[0] as { items: RulesInline[][] }).items[0]!;
    expect(item.some((n) => n.kind === "break")).toBe(true);
    expect(plain(item)).toBe("bullet. Closing note.");
  });

  test("prose either side of a list keeps its order", () => {
    expect(parseRulesText("Choose:<ul><li>Repulse</li><li>Attract</li></ul>Then fire.").map(blockText)).toEqual([
      "Choose:",
      "Repulse | Attract",
      "Then fire.",
    ]);
  });
});
