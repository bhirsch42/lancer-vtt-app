# Entry tests

Each authored entry has an ordinary `bun test` behavior test beside its module: `entries/<type>/<name>.test.ts` (`<name>.<rank>.test.ts` for a talent rank). It spawns a real carrier, drives the real `resolve()`/`resolveActivate()`, and asserts the end state.

## What an entry test reads

`sidecar/` is generated: `lvtt pack build packs/core-rulebook` compiles `pack.ts` and the entry modules it imports into it (`bun run cli/src/index.ts pack build packs/core-rulebook` from the repo root). The freshness pin (`cli/src/packBuild.pin.test.ts`) fails the suite when the committed sidecar differs from a fresh build, so built == committed.

An entry test reads the entry from the built sidecar through the one loader, `loadEntry(id)` in `entries/_helpers/test-helpers.ts`. It takes the entry id (`"t_ace:1"`, `"Power Up"`), resolves the filename the way the build names it, schema-gates the entry, and checks the file holds that id. Don't hand-roll a loader and don't read `sidecar/overlay/*.json` directly.

## The shape

- **Imports.** The engine only by package name (`@lancer-vtt/rules`, `@lancer-vtt/domain`, `@lancer-vtt/shared`), never a relative path out of the pack. Own-pack files by relative path are fine: `../_helpers/test-helpers` <!-- ptrcheck:ignore import specifier relative to a category dir, not to this file --> from a test.
- **Setup, scripted dice, fixed intent, end-state assertion.** Build a fixture encounter with `combatant(id, opts?)` and `arena(...cs)`, fire with `scriptedDiceSource`, and assert on the resolved steps. `resolvedOrThrow` and `toHitStepOf` wrap the common reads. End-state assertions come first.
- **Put the carrier in its REAL vector.** `equippedSystems` for a system, `pilotEffectIds` for a talent, and so on. `verifyEntryCarrier` (`@lancer-vtt/rules`) checks the vector; assert it ACCEPTS the real one and REJECTS a `pilotEffectIds` injection for a non-talent, so the fixture can't drift back to a fake vector. `entries/systems/ferrous-lash.test.ts` is the worked example.
- **Run a control.** Show the effect comes from the entry: the same fixture on the seed overlay without the entry records the baseline.

`entries/tags/inaccurate.test.ts` is a short reference.

## Running them

They run in the flat `bun run test`. `bun run entry-tests` (`scripts/entry-tests.ts`) runs each entry test as its own `bun test` process in parallel and prints a per-entry PASS/FAIL roll-up last:

```sh
bun run entry-tests                            # every entry test
bun run entry-tests inaccurate walking-armory.1  # a subset, by test name
bun run entry-tests statuses/argonaut-shield     # with its category, when the name is ambiguous
```
