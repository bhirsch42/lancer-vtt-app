/**
 * Guard: pins the `Combatant.kind` reader surface against drift. This is the enumerated sanctioned
 * list the code-repo `CLAUDE.md`/`ARCHITECTURE.md` "Composable entities" bullets point at — the
 * doctrine says "some kind-reads are genuinely kind-semantic," and this file is where that set is
 * made concrete and CI-checked.
 *
 * **Mechanism**: build one TypeScript program over every non-test `.ts` file under
 * `packages/domain/src` and `packages/rules/src`, and count, per file, the reads that the checker
 * resolves to the `kind` property declared on `Combatant` (`encounter/model/combatant.ts`): a
 * property access (`c.kind`, `x?.kind`, `${c.kind}`) or an object-destructuring binding
 * (`const { kind } = c`). A receiver typed as a union that includes `Combatant` counts too. Diff
 * against the hardcoded per-file {@link BASELINE} below. A file whose count changes, or a new
 * file that starts reading, fails the test — forcing a human to look and make an explicit
 * keep-or-repoint call, rather than letting a new kind-branch slip in silently. COUNT-based, not
 * line-number-based: refactoring within a sanctioned file that keeps its reads stays green. A
 * count DECREASE from a dedup is legitimate, not drift.
 *
 * Only `Combatant.kind` reads count. Comments, strings, and every other discriminant named `kind`
 * (`ResolvedStep`, `StatusExpiry`, `WeaponRange`, `EffectEntry`, `AffordanceSource`, …) are
 * invisible to this pin, so editing them never needs a baseline bump. It replaced a regex line
 * count (`rg '\.kind' | wc -l`) that could not tell those apart and froze all of them
 * (`kind-audit-typed-receivers`). Reads through `any` or through a copy typed as the bare
 * `CombatantKind` union are not seen; the doctrine is enforced at the read off the combatant.
 *
 * ## Signal — the enumerated sanctioned `Combatant.kind` reads
 *
 * Every genuine `Combatant.kind` read in `packages/domain/src` + `packages/rules/src` (non-test),
 * classified. None is a capability proxy; each is the enumerated exception the doctrine describes.
 *
 * **A — capability-predicate definitions** (the canonical kind→capability translation layer;
 * they read `kind` so nothing else in the rules layer has to):
 * - `model/capabilities.ts` `isActor` — mech/npc/pilot are actors; object/deployable/drone are not (a drone is a non-actor character).
 * - `model/capabilities.ts` `isCharacter` — mech/npc/pilot/drone are characters; object/deployable are not.
 *
 * **B — the deliberately decoupled movement lane** (NOT unified with the canonical predicates, on
 * purpose):
 * - `movement.ts` `isObjectKind`/`isCharacterKind`'s own local kind checks (`classifyOccupant`,
 *   `engagersAt`) — RAW obstruction (Core p.62) + the pilot-directionality carve-out.
 * - `spatialRecompute.ts` — "an unmounted pilot never causes Engaged" — mirrors `movement.ts`'s
 *   own local copy of the same directionality rule.
 *
 * **C — pilot↔mech identity actions** (the RAW verb IS about which kind is which, not a
 * capability either kind happens to have):
 * - `jockey.ts` — Jockey is a pilot-vs-mech action by definition; `checkRideLegality`/
 *   `checkRideDismountLegality` add the SAME pilot/mech kind-read at their own legality seams,
 *   tagged in-code as migrating alongside Jockey's if an identity-capability sweep ever lands.
 * - `pilotBridge.ts` (Dismount/Eject/Mount legality, the ejection-candidate filter) — a mech must
 *   be a mech, a pilot must be a pilot.
 * - `commit.ts` — printed-mech writeback is mech-only by definition of "a printed mech", and pilot
 *   HP writeback is pilot-only by definition of "a roster pilot on foot" (the extractor's gate,
 *   `planCommit`'s candidate filter, and its pilot branch).
 *
 * **D — single-kind RAW mechanics** (kind IS the rule; not a proxy for any of `hasHeatTrack`/
 * `hasStructureTrack`/`hasStressTrack`/`contributesToTerrain`/`isActor`/`isCharacter`/`sideOf`):
 * - `reload.ts` — an on-foot pilot Reloads; a mech Stabilizes instead (RAW distinguishes by kind).
 * - `recharge.ts` — Recharge (`tg_recharge`) is an NPC-only RAW mechanic (Core p.281); no
 *   capability predicate models "carries a Recharge weapon," and PC-side content never authors
 *   the tag.
 * - `economy/cost.ts` (Fight action-point cost) — Fight (RAW p.75) is specifically an on-foot
 *   pilot's weapon attack, Full unless Sidearm.
 * - `economy/actionId.ts` (`actionIdForAttackLike`'s `attackerKind` feed) — the same Fight-vs-
 *   Skirmish narrowing, read where the action id is derived.
 * - `economy/selfActions.ts` (Overcharge legality) — Overcharge is mech-only; NPCs categorically
 *   cannot (RAW), independent of any track a future NPC might gain.
 * - `economy/selfActions.ts` (`checkFullTechContinuation`) — an NPC's Full Tech is two *different*
 *   Quick Techs (RAW Core p.280) where a mech may repeat one (p.71); kind IS the rule, and NOT
 *   `allegiance`, since a GM-run mech keeps the mech rule.
 * - `economy/carriedActions.ts` (`carriedBuiltinActivateIds`) — an NPC's base-statblock quick tech
 *   is Invade/Lock-On only (RAW Core p.280); kind IS the rule. The read feeds
 *   `legalQuickTechOptions`' `npcActor` seam, the same narrowing `CombatWindows.tsx`'s choosers
 *   derive client-side.
 * - `economy/actionId.ts` (`matchesEarmarkedVerb`'s attack arm) — deciding whether an in-flight
 *   attack IS the RAW verb an earmark named needs the identical Fight-vs-Skirmish narrowing.
 * - `reactionRegistry.ts` (Brace eligibility) — Brace is offered to a mech target only; NPCs
 *   cannot Brace (RAW explicit, `npcActions.ts`/`mechActions.ts` doc comments confirm).
 * - `resolve/weapons.ts` (`selectWeapon`'s NPC melee-action tier scaling) — an NPC-only mechanic
 *   (class tier), not a capability.
 * - `resolve/weapons.ts` (`techAttackBonus`'s pre-5569e318 mech fallback) — a mech's frozen
 *   `systems` is raw pilot SYSTEMS, not a tech-attack bonus. It is backward-compat scaffolding
 *   (`rv-tech-attack-prefreeze`), deleted once no pre-freeze mechs remain.
 * - `effects/interpret.ts` (`interpretExtraDamage`'s crit-doubling gate) — Core p.281 excludes
 *   NPCs from p.64's crit-doubling mechanic ("If an NPC performs a critical hit, it usually adds
 *   damage or has a different effect, instead of rolling damage twice and choosing the higher"),
 *   so a rider's dice double for every attacker kind EXCEPT `npc`. Deliberately NOT
 *   `base.noCrits` — that flag is `undefined` for exactly the Veteran/Ultra templates that make
 *   an NPC crit reachable at all, so a gate built on it inverts on the only configuration that
 *   matters — and deliberately NOT `allegiance`, since a GM-run mech is `allegiance: "npc"` and
 *   crits normally. No capability predicate models "is subject to the NPC crit substitution";
 *   kind IS the rule. `effects/atoms.ts`'s `ExtraDamageAtom.bonusDamage` doc records that this
 *   crit gate deliberately does NOT read that flag (p.64's "including bonus damage" parenthetical
 *   adds to the doubled set, it does not restrict it). `decisions/0172`.
 * - `resolve/attackFacts.ts` (`deriveAttackFacts`'s `attackVerb`) — one more call site of the
 *   SAME `actionIdForAttackLike` Fight-vs-Skirmish distinction the `economy/` entries above
 *   read. It used to be TWO sites, both in `resolve/attack.ts` (the pre-roll `attackScope`
 *   fold's `attackVerb` and `fireAttackDeclared`'s `declaredVerb`), each deriving the verb in
 *   its own function scope. `resolve-single-target-decomposition` Phase 1 collapsed them: the
 *   S2 extraction moved the derivation here, and the `fireAttackDeclared` rewire (D5.2) made
 *   that function read this one instead of repeating it. One read, two callers.
 *
 * **E — the wreck-eligibility seam** (test-pinned):
 * - `wreckConversion.ts`'s `c.kind !== "mech" && c.kind !== "npc"` gate — deliberately NOT
 *   derived from `hasStructureTrack` (`wreckConversion.test.ts` pins an NPC eligible even with a
 *   synthetically absent structure track).
 *
 * **F — diagnostic text only** (kind named in a human-readable error/warning; the actual GATE
 * already dispatches on a capability predicate, so there is nothing to repoint):
 * - `encounter/handlers/tracked.ts` `set_heat`'s error — gated on `maxHeat === undefined`, kind
 *   only in the message.
 * - `encounter/handlers/turns.ts` `activate_unit`'s error — gated on `isActor(c)`, kind only in
 *   the message.
 * - `interpret.ts` `force_save`'s warning — gated on `isCharacter(actor)`, kind only in the text.
 * - `resolve/attack.ts`'s tech-attack error — gated on `isCharacter(target)`, kind only in the text.
 *
 * **G — a schema-migration fold whose SCOPE is a set of kinds** — **empty now.** It held
 *   `migrate.ts`'s v13→v15 `migrateSaveTarget` and v15→v16 `migrateSaveBonus` kind tests; both
 *   folds were deleted behind the v18 wall (`encounter-migrator-unwired` Phase 3,
 *   `decisions/0176`), because no blob old enough to need them loads any more.
 *
 * **H — identity/display carry-through, not a dispatch**:
 * - `projection.ts` `projectCombatantFor`'s `"class"`/`"loadout"` masked-tier builder copies
 *   `combatant.kind` verbatim onto the masked variant (a player's client needs to know it's
 *   looking at an npc/mech icon even when the stat block is redacted). No branch reads `kind` to
 *   decide anything here — it's forwarded, not switched on.
 *
 * **There is NO non-sanctioned kind branch left.** `actionRegistry.ts`'s old `npc`/`pilot`/else
 * core-action-set switch was deleted: the registry reads the combatant's own frozen
 * `base.coreActionIds` (provenance-namespaced composites assembled at spawn) against a global
 * catalog, with zero combatant-`kind` reads. The project thesis — "a new acting-kind costs only
 * its spawn adapter" — holds.
 *
 * ## Updating this baseline
 *
 * **Re-derive the totals; never take one side of a merge.** Two lanes editing this file each
 * carry their own running arithmetic, and neither side's post-merge number is correct on its own.
 * Recompute from {@link BASELINE} itself. **Update the test NAME as well as the assertion** — the
 * name embeds the counts and drifts apart from the asserted value silently.
 */

import { describe, expect, test } from "bun:test";
import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

/** Repo-relative path → number of `Combatant.kind` reads the checker finds in it. */
const BASELINE: Record<string, number> = {
  // `set_heat`'s no-heat-track reject and `activate`'s not-an-actor reject: kind named in the
  // message only (class F).
  "packages/domain/src/encounter/handlers/tracked.ts": 1,
  "packages/domain/src/encounter/handlers/turns.ts": 1,
  // `isCharacter`/`isActor`'s own predicate definitions (class A), 4 + 3 reads.
  "packages/domain/src/encounter/model/capabilities.ts": 7,
  "packages/domain/src/encounter/movement.ts": 6,
  "packages/domain/src/encounter/projection.ts": 1,
  // The extractor's committable gate and `planCommit`'s candidate filter (class C).
  "packages/rules/src/encounter/commit.ts": 3,
  // `actionIdForAttackLike`'s `attackerKind` feed (two arms) and `matchesEarmarkedVerb`'s attack arm.
  "packages/rules/src/encounter/economy/actionId.ts": 2,
  "packages/rules/src/encounter/economy/carriedActions.ts": 1,
  "packages/rules/src/encounter/economy/cost.ts": 1,
  "packages/rules/src/encounter/economy/selfActions.ts": 3,
  // The crit-doubling gate (class D) and `force_save`'s warning text (class F).
  "packages/rules/src/encounter/effects/interpret.ts": 2,
  "packages/rules/src/encounter/jockey.ts": 6,
  "packages/rules/src/encounter/pilotBridge.ts": 5,
  "packages/rules/src/encounter/reactionRegistry.ts": 1,
  "packages/rules/src/encounter/recharge.ts": 1,
  "packages/rules/src/encounter/reload.ts": 1,
  // The tech-attack error text (class F).
  "packages/rules/src/encounter/resolve/attack.ts": 1,
  "packages/rules/src/encounter/resolve/attackFacts.ts": 1,
  "packages/rules/src/encounter/resolve/weapons.ts": 2,
  "packages/rules/src/encounter/spatialRecompute.ts": 2,
  "packages/rules/src/encounter/wreckConversion.ts": 2,
};

const REPO_ROOT = join(import.meta.dir, "../../../..");
const SCAN_ROOTS = [join(REPO_ROOT, "packages/domain/src"), join(REPO_ROOT, "packages/rules/src")];
const COMBATANT_FILE = join(REPO_ROOT, "packages/domain/src/encounter/model/combatant.ts");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

function compilerOptions(): ts.CompilerOptions {
  const configPath = join(REPO_ROOT, "packages/rules/tsconfig.json");
  const read = ts.readConfigFile(configPath, ts.sys.readFile);
  if (read.error) throw new Error(ts.flattenDiagnosticMessageText(read.error.messageText, "\n"));
  return ts.parseJsonConfigFileContent(read.config, ts.sys, join(REPO_ROOT, "packages/rules")).options;
}

/** The `kind: CombatantKind` member of `type Combatant = { … }`. */
function combatantKindDecl(program: ts.Program): ts.Declaration | undefined {
  const source = program.getSourceFile(COMBATANT_FILE);
  let found: ts.Declaration | undefined;
  source?.forEachChild((n) => {
    if (!ts.isTypeAliasDeclaration(n) || n.name.text !== "Combatant" || !ts.isTypeLiteralNode(n.type)) return;
    found = n.type.members.find((m) => m.name !== undefined && ts.isIdentifier(m.name) && m.name.text === "kind");
  });
  return found;
}

/** Repo-relative path → count of reads resolving to `Combatant.kind`, for files with any. */
function scanCombatantKindReads(): { reads: Record<string, number>; declFound: boolean } {
  const files = SCAN_ROOTS.flatMap((root) => walk(root));
  const program = ts.createProgram(files, compilerOptions());
  const checker = program.getTypeChecker();
  const kindDecl = combatantKindDecl(program);
  const isCombatantKind = (symbol: ts.Symbol | undefined): boolean =>
    kindDecl !== undefined && (symbol?.declarations ?? []).includes(kindDecl);

  const reads: Record<string, number> = {};
  for (const file of files) {
    const source = program.getSourceFile(file);
    if (source === undefined) continue;
    let n = 0;
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAccessExpression(node) && node.name.text === "kind") {
        if (isCombatantKind(checker.getSymbolAtLocation(node.name))) n += 1;
      } else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
        const key = node.propertyName ?? node.name;
        if (ts.isIdentifier(key) && key.text === "kind") {
          if (isCombatantKind(checker.getTypeAtLocation(node.parent).getProperty("kind"))) n += 1;
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    if (n > 0) reads[relative(REPO_ROOT, file).replaceAll("\\", "/")] = n;
  }
  return { reads, declFound: kindDecl !== undefined };
}

describe("Combatant.kind reader surface stays pinned (capabilities-over-kinds Phase 3)", () => {
  const { reads: actual, declFound } = scanCombatantKindReads();

  test("sanity: the checker finds `Combatant.kind` and reads of it (the scan isn't silently broken)", () => {
    expect(declFound).toBe(true);
    expect(actual["packages/domain/src/encounter/model/capabilities.ts"]).toBeGreaterThan(0);
  });

  test("today's baseline: 21 files, 50 total Combatant.kind reads (see the file header for the sanctioned classes)", () => {
    const total = Object.values(BASELINE).reduce((a, b) => a + b, 0);
    expect(Object.keys(BASELINE).length).toBe(21);
    expect(total).toBe(50);
  });

  test("no new Combatant.kind read, no removed one, no count change — the exact file set + per-file counts match the documented baseline", () => {
    expect(actual).toEqual(BASELINE);
  });
});
