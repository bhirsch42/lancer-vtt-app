/**
 * The RAW mount table pin — hand-transcribed from the core rulebook **p.32**,
 * never derived from
 * `MOUNT_SLOT_SIZES`/`SLOT_FITTINGS` (importing either into the expected column
 * would make the pin assert the table equals itself — a tautology, not a proof).
 * Both load-bearing pages were read as rendered page images, not `pdftotext`
 * alone. **p.104 is NOT the source here** — its "[rules text omitted]
 * " phrasing is literally backwards (p.32's own text is
 * "you can, however, add smaller weapons to larger mounts"); p.32 is normative.
 *
 * Table-driven: one row per printed frame mount type. `expectedSlots` is the
 * printed fitting-size sequence (hand-transcribed, not imported); `accepts[i]`
 * is the printed set of weapon sizes slot `i` admits (also hand-transcribed).
 * The test body asserts `slotSizesForMount` against `expectedSlots` and, for a
 * fixed probe set of every weapon size the game prints, `weaponFitsSlot`
 * against `accepts[i]` — never comparing the table to itself.
 *
 * **Scope note:** three mount strings are deliberately outside the table above.
 * `Integrated` is a printed mount type whose RAW text names no weapon-size
 * constraint at all — its weapons are frame-built-in, not size-gated, so there
 * is no independent RAW answer to hand-transcribe without reading back whatever
 * the table says, which is the same tautology this pin exists to avoid.
 * `Superheavy` (COMP/CON's synthetic mount) and `Aux` (our Integrated-Weapon-bonus
 * mount) are not printed mount types at all; `Aux` is live and mislabelled, not
 * dead. The "non-RAW mount types stay absent" block below asserts that
 * `Superheavy`/`Integrated` stay out of `MOUNT_SLOT_SIZES`/`SLOT_FITTINGS`, so a
 * re-addition is a conscious act rather than a silent regression.
 */
import { describe, expect, test } from "bun:test";
import { slotSizesForMount, weaponFitsSlot } from "./mounts";

/** Every weapon size string the game prints — the fit/reject probe set for every row. */
const ALL_WEAPON_SIZES = ["Auxiliary", "Main", "Heavy", "Superheavy", "Ship-class"] as const;

type MountRow = {
  mountType: string;
  /** The printed rule, verbatim, core p.32. */
  printed: string;
  /** Hand-transcribed fitting-size sequence, one entry per slot, in order. */
  expectedSlots: string[];
  /** Hand-transcribed accepted weapon sizes per slot, same order as `expectedSlots`. */
  accepts: (readonly string[])[];
};

const ROWS: MountRow[] = [
  {
    mountType: "Main",
    printed: "Main mounts can take one MAIN or AUXILIARY weapon.",
    expectedSlots: ["Main"],
    accepts: [["Main", "Auxiliary"]],
  },
  {
    mountType: "Heavy",
    // Two clauses on the same page combine to fix this row: the mount-list entry
    // itself ("Heavy mounts can take one HEAVY, MAIN, or AUXILIARY weapon") plus
    // the Superheavy-weapon-cost clause a few lines later ("Superheavy weapons...
    // [rules text omitted] any size") — together
    // they mean a Heavy slot admits Superheavy too, not just the three named sizes.
    printed:
      "Heavy mounts can take one HEAVY, MAIN, or AUXILIARY weapon. Superheavy weapons require both a HEAVY mount and one other mount of any size.",
    expectedSlots: ["Heavy"],
    accepts: [["Superheavy", "Heavy", "Main", "Auxiliary"]],
  },
  {
    mountType: "Aux/Aux",
    printed: "Aux/aux mounts can take up to two AUXILIARY weapons.",
    expectedSlots: ["Auxiliary", "Auxiliary"],
    accepts: [["Auxiliary"], ["Auxiliary"]],
  },
  {
    mountType: "Main/Aux",
    printed:
      "Main/aux mounts can take one MAIN weapon and one AUXILIARY weapon, or two AUXILIARY weapons.",
    expectedSlots: ["Main", "Auxiliary"],
    accepts: [
      ["Main", "Auxiliary"],
      ["Auxiliary"],
    ],
  },
  {
    mountType: "Flex",
    printed: "Flexible mounts can take either one MAIN weapon or up to two AUXILIARY weapons.",
    // Per-slot SET is identical to Main/aux's — the printed text distinguishes
    // Flexible from Main/aux by forbidding (Main, Aux) TOGETHER, a pair
    // constraint no per-slot fitting table can express. That cross-slot
    // exclusivity is a separate reducer wall (`loadoutInvariants.ts`'s "flex"
    // tenant, pinned in `reducer.test.ts`); this table only carries the per-slot
    // set of legal sizes, which is genuinely identical between the two mount types.
    expectedSlots: ["Flex", "Auxiliary"],
    accepts: [
      ["Main", "Auxiliary"],
      ["Auxiliary"],
    ],
  },
];

describe("mounts RAW pin — printed frame mount table (core rulebook p.32)", () => {
  for (const row of ROWS) {
    describe(`${row.mountType}: "${row.printed}" (core p.32)`, () => {
      test("slot set matches the printed fitting-size sequence", () => {
        expect(slotSizesForMount(row.mountType)).toEqual(row.expectedSlots);
      });

      row.expectedSlots.forEach((fittingSize, i) => {
        test(`slot ${i} (${fittingSize} fitting) accepts exactly the printed weapon sizes`, () => {
          const accepted = row.accepts[i]!;
          for (const size of ALL_WEAPON_SIZES) {
            expect(weaponFitsSlot(fittingSize, size)).toBe(accepted.includes(size));
          }
        });
      });
    });
  }
});

/**
 * Mount types core p.32 does NOT print stay absent — a genuine RAW claim (the page
 * prints exactly the five mount types in `ROWS` above and no others), not a readback
 * of whatever the table currently
 * contains. `"Superheavy"` appears on p.32 only inside the Heavy row's weapon-size
 * clause (see that row's `accepts` above), never as a mount type of its own;
 * `"Integrated"` mounts are described in prose (frame-built-in, weapons fixed, no
 * size-fit rule) with nothing to hand-transcribe. `"Bogus-Homebrew-Mount"` is not a
 * real string anywhere in this codebase — included to prove the assertion is about
 * "any unrecognized mount type", not specifically these two retired keys.
 *
 * This is what makes a FUTURE re-addition of `Superheavy`/`Integrated` as live
 * `MOUNT_SLOT_SIZES`/`SLOT_FITTINGS` keys (e.g. to model `cb_superheavy_mounting`
 * or a homebrew Integrated variant, should such content ever enter the compendium)
 * a conscious, visible act — it reddens this test rather than silently reviving
 * entries no frame's data can reach.
 */
describe("mounts RAW pin — non-RAW mount types stay absent (D6, Phase 3)", () => {
  const NON_RAW_MOUNT_TYPES = ["Superheavy", "Integrated", "Bogus-Homebrew-Mount"] as const;

  for (const mountType of NON_RAW_MOUNT_TYPES) {
    test(`"${mountType}" is not a printed core p.32 mount type — slotSizesForMount resolves undefined`, () => {
      expect(slotSizesForMount(mountType)).toBeUndefined();
    });

    test(`"${mountType}" admits no weapon size as a slot fitting (weaponFitsSlot rejects every printed size)`, () => {
      for (const size of ALL_WEAPON_SIZES) {
        expect(weaponFitsSlot(mountType, size)).toBe(false);
      }
    });
  }
});
