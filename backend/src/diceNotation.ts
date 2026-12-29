/**
 * `diceNotation` — the `/roll` notation parser + roll executor for the chat & activity feed.
 *
 * The chat side deliberately **takes a raw-dice string** (`"2d6kh1+3"`), unlike the
 * resolver's structured-only path (`packages/rules/src/dice.ts` — no user types raw dice in
 * the resolution flow). So this module owns the one place raw notation
 * is accepted: it parses a **compound** expression — any number of `NdM[kh|kl<n>]` pools and
 * flat `±<int>` terms joined by `+`/`-` — into a list of {@link NotationTerm}s, then rolls each
 * dice term through the **existing** `dice.ts` API (`roll` over an injected `DiceSource`),
 * recording every draw exactly as the combat resolver does. It never touches `dice.ts`; it
 * rides it as a consumer.
 *
 * **Compound is the shape, not a special case.** `1d20 + 2d6` is two pools of different die
 * sizes in one roll, so the recorded outcome is an ordered list of {@link RollTermGroup}s
 * (one per dice term) plus a single authoritative `total` — the wire (`RollFeedEntry`) carries
 * exactly that, and a dice-overlay consumer picks a mesh per group. Two rules make the
 * arithmetic unambiguous: a `-` applies to the **whole term's contribution** (`-2d6` subtracts
 * the summed kept faces of that pool, it does not negate individual dice), and a keep clause
 * selects **within its own pool only** (`4d6kh3 + 2d6kh1` keeps independently in each).
 *
 * **Why keep-low isn't a `DiceDescriptor` field.** `DiceDescriptor.keep` is keep-**highest**
 * only — a deliberate combat-resolution constraint, and `dice.ts` is treated as read-only
 * from here. So `kh<n>` maps straight onto `descriptor.keep`
 * and `dice.ts` does the selection; `kl<n>` (keep-lowest) is carried as a small per-term sidecar
 * and applied by {@link rollNotation} over the *recorded* draws — `dice.ts` still does the
 * drawing, this layer only picks which of the recorded faces count.
 *
 * Everything here is **pure** given a `DiceSource` — the unit tests script the source for
 * deterministic, hand-checkable assertions.
 */
import { roll, type DiceDescriptor, type DiceSource } from "@lancer-vtt/rules";
import { ok, err, type Result, type RollTermGroup } from "@lancer-vtt/shared";

/** Sane bounds so a `/roll 99999d99999` can't tie up the server. Applied **per term**. */
const MAX_COUNT = 100;
const MAX_SIDES = 1000;
/** Sane bound on the compound expression itself, so `1d6+1d6+…` a thousand times can't either. */
const MAX_TERMS = 20;

/** The examples every "that isn't notation" error names, so a typo gets a worked way out. */
const EXAMPLES = "`2d6`, `1d20+3`, `4d6kh3`, `1d20+2d6`";

/**
 * One term of a parsed compound notation, in input order. A **dice** term is a pool
 * (`descriptor`, plus `keepLow` for a `kl<n>` clause); a **flat** term is a bare `±<int>`.
 * `sign` is the term's own operator — `1` for the leading term and after a `+`, `-1` after a `-`
 * — and applies to the term's *whole* contribution.
 */
export type NotationTerm =
  | {
      kind: "dice";
      sign: 1 | -1;
      /** The dice to roll. `keep` is set only for `kh<n>` (keep-highest). */
      descriptor: DiceDescriptor;
      /** Keep-LOWEST count for `kl<n>`; omitted otherwise. Applied over the recorded draws. */
      keepLow?: number;
    }
  | {
      kind: "flat";
      sign: 1 | -1;
      /** The magnitude of the flat term (always positive — the direction lives in `sign`). */
      value: number;
    };

/** A parsed `/roll`: its terms in input order, plus the normalized notation echoed for display. */
export type ParsedNotation = {
  /** Every term, in input order. Guaranteed to hold at least one `kind: "dice"` term. */
  terms: NotationTerm[];
  /** The normalized notation echoed back for display (e.g. `"4d6kh3+1d20-2"`). */
  canonical: string;
};

/** The recorded outcome of a rolled notation — the raw material for a `RollFeedEntry`. */
export type RolledNotation = {
  /** One group per **dice** term, in notation order (flat terms produce none). */
  groups: RollTermGroup[];
  /** The final total: each group's kept faces summed and signed, plus the flat terms. */
  total: number;
};

/**
 * One term: `NdM` with an optional `kh<n>`/`kl<n>`, or a bare flat integer. **Sticky** (`y`) —
 * {@link parseDiceNotation} scans term-by-term from an explicit offset rather than matching the
 * whole string, which is what lets an arbitrary number of terms chain. The `NdM` alternative is
 * first so `2d6` never lexes as the flat `2` followed by junk.
 */
const TERM_RE = /(\d*)d(\d+)(?:(kh|kl)(\d+))?|(\d+)/y;

/**
 * Parse a `/roll` notation string into a {@link ParsedNotation}, or an error describing why it's
 * malformed. Pure — no randomness. Accepts any number of terms joined by `+`/`-`, where a term is
 * either `NdM` (count optional, default 1) with an optional `kh<n>`/`kl<n>` keep clause, or a flat
 * integer. At least one dice term is required. Whitespace is stripped and the input is lower-cased
 * first, so `2D6 KH1 + 1D20` parses.
 */
export function parseDiceNotation(input: string): Result<ParsedNotation, string> {
  const cleaned = input.replace(/\s+/g, "").toLowerCase();
  if (cleaned === "") return err("empty roll — try `2d6` or `1d20+3`");

  const unrecognized = err(`unrecognized dice notation \`${input.trim()}\` — try ${EXAMPLES}`);
  const terms: NotationTerm[] = [];
  let pos = 0;

  while (pos < cleaned.length) {
    // Every term after the first is introduced by its own operator; the leading one is implicitly `+`.
    let sign: 1 | -1 = 1;
    if (terms.length > 0) {
      const op = cleaned[pos];
      if (op !== "+" && op !== "-") return unrecognized;
      sign = op === "+" ? 1 : -1;
      pos++;
    }

    TERM_RE.lastIndex = pos;
    const m = TERM_RE.exec(cleaned);
    if (m === null) return unrecognized;
    pos = TERM_RE.lastIndex;

    if (terms.length >= MAX_TERMS) return err(`too many terms (max ${MAX_TERMS})`);

    if (m[5] !== undefined) {
      terms.push({ kind: "flat", sign, value: Number.parseInt(m[5], 10) });
      continue;
    }

    const count = m[1] === "" ? 1 : Number.parseInt(m[1]!, 10);
    const sides = Number.parseInt(m[2]!, 10);
    const keepKind = m[3]; // "kh" | "kl" | undefined
    const keepCount = m[4] === undefined ? undefined : Number.parseInt(m[4], 10);
    // Errors name the offending term verbatim — in a compound roll a bare "too many dice"
    // doesn't say *which* pool blew the cap.
    const where = `\`${m[0]}\``;

    if (count < 1) return err(`${where}: dice count must be at least 1`);
    if (count > MAX_COUNT) return err(`${where}: too many dice (max ${MAX_COUNT})`);
    if (sides < 1) return err(`${where}: dice must have at least 1 side`);
    if (sides > MAX_SIDES) return err(`${where}: too many sides (max ${MAX_SIDES})`);

    if (keepKind === undefined) {
      terms.push({ kind: "dice", sign, descriptor: { count, sides } });
      continue;
    }
    const k = keepCount!;
    if (k < 1) return err(`${where}: keep count must be at least 1`);
    if (k > count) return err(`${where}: cannot keep ${k} of ${count} dice`);
    // keep-high rides `descriptor.keep` (dice.ts selects); keep-low is a sidecar applied over
    // the recorded draws in `rollNotation` (see the module doc).
    terms.push(
      keepKind === "kh"
        ? { kind: "dice", sign, descriptor: { count, sides, keep: k } }
        : { kind: "dice", sign, descriptor: { count, sides }, keepLow: k },
    );
  }

  if (!terms.some((t) => t.kind === "dice")) return err(`a roll needs at least one dice term — try ${EXAMPLES}`);

  return ok({ terms, canonical: canon(terms) });
}

/** Reconstruct the normalized notation string for display — every term, in input order. */
function canon(terms: readonly NotationTerm[]): string {
  return terms
    .map((term, i) => {
      // The leading term shows a sign only when negative; every later one always shows its operator.
      const op = term.sign === -1 ? "-" : i === 0 ? "" : "+";
      if (term.kind === "flat") return `${op}${term.value}`;
      const { count, sides, keep } = term.descriptor;
      const keepPart = keep !== undefined ? `kh${keep}` : term.keepLow !== undefined ? `kl${term.keepLow}` : "";
      return `${op}${count}d${sides}${keepPart}`;
    })
    .join("");
}

/**
 * Roll a {@link ParsedNotation} through a {@link DiceSource}, recording every draw. Dice terms
 * draw **in notation order** (so a scripted source reads left-to-right), each riding `dice.ts`'s
 * `roll` for the actual drawing — and for keep-highest, via `descriptor.keep`; keep-lowest is
 * applied here over that term's recorded faces. Each term contributes its **kept** sum, signed by
 * the term's own operator, to the one authoritative total; flat terms contribute directly and
 * produce no group.
 */
export function rollNotation(parsed: ParsedNotation, source: DiceSource): RolledNotation {
  const groups: RollTermGroup[] = [];
  let total = 0;

  for (const term of parsed.terms) {
    if (term.kind === "flat") {
      total += term.sign * term.value;
      continue;
    }
    const result = roll(term.descriptor, source);
    const draws = result.draws.map((d) => d.value);
    const kept = term.keepLow === undefined ? result.kept : markKeepLowest(draws, term.keepLow);
    groups.push({ sides: term.descriptor.sides, draws, kept, sign: term.sign });
    total += term.sign * sumKept(draws, kept);
  }

  return { groups, total };
}

/**
 * Mark the `keep` lowest of `draws` as kept (the rest dropped), tie-broken by draw order
 * (earlier draws kept first) — the keep-highest mirror of `dice.ts`'s private `keepHighest`,
 * which `dice.ts` doesn't expose for the keep-low case.
 */
function markKeepLowest(draws: readonly number[], keep: number): boolean[] {
  const kept = new Array<boolean>(draws.length).fill(false);
  if (keep >= draws.length) return kept.fill(true);
  const order = draws
    .map((value, idx) => ({ idx, value }))
    .sort((a, b) => a.value - b.value || a.idx - b.idx);
  for (let k = 0; k < keep; k++) kept[order[k]!.idx] = true;
  return kept;
}

function sumKept(draws: readonly number[], kept: readonly boolean[]): number {
  let total = 0;
  for (let i = 0; i < draws.length; i++) if (kept[i]) total += draws[i]!;
  return total;
}
