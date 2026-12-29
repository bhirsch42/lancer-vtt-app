# `codex/` — the campaign codex source

The repo-versioned source for the **campaign codex**: the people, places, factions and ships the table discovers over a campaign, each authored as a stack of facts. `codex/scripts/stage-into-world.sh` copies one of these files into a world folder as `<world>/codex.json`, where the server reads and validates it at boot.

```
codex/session-one.codex.json   the authored source (tracked)
        ↓ scripts/stage-into-world.sh
<world>/codex.json             what the server reads (per-world, untracked)
```

## The two-file split: the served file and the holding file

Alongside every `<name>.codex.json` there is now a companion `<name>.gm.json` — the same repo, the same review process, but never staged and never served:

```
codex/session-one.codex.json   PLAYER-SAFE — the only file that ever reaches <world>/codex.json
codex/session-one.gm.json      HOLDING — content withheld from the table, staged nowhere
```

**Only the served file is ever staged.** `scripts/stage-into-world.sh` copies exactly one source file to `<world>/codex.json`, and the server reads `<world>/codex.json` by that **exact filename** (`backend/src/world/fsStore.ts`'s `codexPath()` is a plain `join(this.dir, "codex.json")` — no glob, no directory scan). A `session-one.gm.json` sitting right next to the staged source is never picked up by anything: there is no code path that reads it. It is inert unless a human deliberately moves its content into the served file.

**A record in the holding file is a full, self-contained copy of what an entry or fact looked like when it was withheld.** An entry withheld in full (the entry's *existence* is the secret) is copied verbatim, in the same shape a `codex.json` entry has. A single withheld fact on an otherwise-ordinary entry is held as a thin stub — just `{ id: <owning entry's id>, facts: [<the withheld fact(s)>] }` — because only the fact itself needs to travel, not the entry around it.

**Issuance is a content edit, not a runtime feature.** There is no reveal command, no host key, no per-viewer projection — the codex is served whole, to every client, unconditionally. Getting a withheld entry or fact to the table is: cut the record from `session-one.gm.json`, paste it into `session-one.codex.json` in the right spot (an entry into `entries`; a fact into its owning entry's `facts` array, wherever in that array reads best), fix up any reference that only makes sense once the record is live (a `links` entry, a `location`, a chart `transit`), and re-run `stage-into-world.sh`. The developer does this by hand or with agent assistance — there is no CLI verb for it in V1 (`lvtt codex` keeps only the read verbs, `list`/`show`).

**Issuing a record means editing its tripwire entry too, and that is deliberate.** `packages/domain/src/codex/seedIntegrity.test.ts` hardcodes the four withheld entry ids and the thirteen withheld `(entryId, factId)` pairs, and it also asserts the served file carries **no** `hidden` key anywhere (a leftover key from a stub copied out of the holding file, not a legal field — the schema no longer defines one). So a legitimate issuance goes red on two counts, both of which are the test doing its job: strip any leftover `hidden: true` as you paste the record in, and delete its id (or its pair) from the `WITHHELD_ENTRY_IDS` / `WITHHELD_FACT_PAIRS` lists. **Those lists exist in TWO files and both must be edited:** `packages/domain/src/codex/seedIntegrity.test.ts` (checks the seed on disk, runs in `bun run test`) and `frontend/e2e/codex-window.e2e.ts` (checks the bytes served over HTTP, runs only in the e2e suite). Miss the second and the red surfaces on the next e2e run, far from the edit that caused it. That deletion is the moment you record "the table has seen this now" — an issuance that leaves the list intact is indistinguishable from an accidental reintroduction, which is precisely what the list exists to catch.

**Every string in the holding file is exactly as player-facing as its counterpart in the served file** — the authoring rules below (spoiler-safe text, no bulk-copied vault notes) apply identically to both files. Holding a record back is a timing decision about *when* the table sees it, never license to write it more loosely.

## Why this is a file of its own, and not a pack

The codex is **not** `.lcp`/pack content, by developer ruling — see `decisions/0157`. Packs carry compendium entities the rules engine resolves (frames, weapons, NPC classes) and come with validation, merge-order and licensing machinery the codex needs none of. The codex carries *prose*: player-facing dossier lines with no mechanical meaning at all. Routing it through the pack channel would buy nothing and cost the whole pack apparatus.

It is committed for the same reason `packs/session-one/content/` is (`decisions/0150`): it is the developer's own campaign material, it wants review and history like any other source, and content that exists only on one laptop is one disk failure from a cancelled game night. Nothing here is purchased third-party content.

## The shape

One JSON object with an `entries` array. Every entry:

| field | required | notes |
|---|---|---|
| `id` | yes | stable; other entries and the chart name it by this id |
| `kind` | yes | `person` \| `place` \| `faction` \| `ship` \| `org` — a **`faction`** is a *power* (a polity with territory, a citizenry and recognized standing: Union, the Long Rim, KTB); an **`org`** is a *body* acting inside or between them with no claim to being one (a bureau, a company, a crew, an unregistered hostile force). The test: could it have a member state (`faction`), or does it have a sponsor (`org`)? |
| `name` | yes | the card headline / chart label |
| `facts` | yes | ordered `{ id, text }`; **the order is the card's order** |
| `aliases` | no | other names |
| `role` | no | one-line role under the name in the registry list; header metadata, shown in full — anything that should read as an accreting record goes in `facts` instead |
| `affiliation` | no | the registry chip (`Union`, `KTB`, `Long Rim`, `Civilian`, …; upper-cased at render); absent renders `???`, itself a legible state |
| `location` | no | LAST KNOWN LOCATION — an entry **id** that should resolve to a `place` in this file. A `location` naming no entry, or naming one that hasn't loaded (yet), **degrades rather than blocking the boot**: the reference is dropped and a warning is logged (see "Dangling references degrade" below) — but naming an entry that isn't a `place` stays a hard fail-to-boot, since that's an authoring mistake, not a stale cross-reference |
| `pilot` | no | `person` only: the roster pilot id this entry is the file of, which files it under CODEX's LANCERS section (`decisions/0205`). At most one entry per pilot. An id naming no pilot on the world's roster is dropped with a warning at boot, like a dangling `location`; `lvtt roster ls --json` lists the ids |
| `links` | no | cross-links by entry id. Same degrade-not-block posture as `location` — a dangling link is dropped with a warning, not a boot failure |
| `art` | no | portrait/art reference |
| `chart` | no | the CHART.app node — position, designation ladder and transit legs; authored for `place` entries (see below) |

Fact ids are unique **within their entry**, not globally — two entries may both have a `role` fact.

### Dangling references degrade — they don't block the boot

You will, on occasion, remove or rename an entry something else still points at. At load, an unresolvable `links` entry or `location` is **dropped, not fatal**: the world boots, one loud warning line is logged per drop, and the card in question simply shows one fewer chip. A world that refused to boot over one stale cross-link would be the worst failure this system can have at the table.

The repo-versioned seed itself is held to a stricter bar — `packages/domain/src/codex/seedIntegrity.test.ts` validates it with `{ strict: true }`, which turns every dangling `links`/`location` reference back into a hard rejection, so the shipped seed can never dangle. Structural mistakes (a missing `id`, an unknown `kind`, a `location` naming something that isn't a `place`) are always fatal, in both postures — only *reference resolution* softens.

### The `chart` node

A `place` entry earns a node on CHART.app by carrying a `chart` object:

| field | required | notes |
|---|---|---|
| `x`, `y` | yes | chart-space position. **Chart space is a fixed box, not a normalized one** — stay inside `CHART_DOMAIN` (`frontend/src/routes/home/chart/chartView.ts`); an out-of-box coordinate clamps onto the frame. Fixed on purpose: issuing a new node must only *add* it, never re-lay-out the ones already on every player's screen mid-session |
| `node` | no | `world` \| `station`. Absent ⇒ `world` |
| `designation` | no | the **formal** designation, the chart's primary label (`C-621c · CHARTER AC-2`). Absent ⇒ the node is labelled with `name` alone and shows no ladder, which is right for a station whose formal name is what everyone calls it |
| `ratified` | no | whether the colloquial name (`name`) has been ratified. **Three states** — absent is "no claim recorded", not `false`; only stamp a name whose ratification is live enough to matter |
| `transits` | no | transit legs out of this node: `{ to, subjective, realtime }`. `to` must resolve to an entry that itself carries a `chart` (hard fail-to-boot otherwise). Both costs are **authored strings** (`"6 wk"`, `"~14 mo"`) — nothing does arithmetic on them, and a number-plus-unit would cost every `~` an author wants to write |

An edge is **undirected**: author each leg once, at whichever end reads better. Authoring it on both ends is legal but the first in file order wins, so two ends quoting different costs is a content bug nothing can catch for you.

**A leg is player-facing content like any other.** Every positioned entry and every transit leg between two positioned entries draws, unconditionally — there is no reveal gate left to hold one back. A transit's far end must itself carry a `chart` position (hard fail-to-boot otherwise), so you can't half-author a leg into a node that isn't on the chart yet. See `frontend/src/routes/home/chart/chartView.ts`'s header for the full rule set.

The authoritative schema and every rejection message live in `packages/domain/src/codex/validate.ts`, and its test file is the readable specification.

## Authoring rules

- **Every string here is player-facing.** A fact's text is exactly what appears on screen the moment it's in the served file — there's no rendering pass between the JSON and the player's browser. Author spoiler-safe: write what the table should read once it's issued, never the developer's private truth behind it.
- **Author fresh; never bulk-copy campaign notes.** The developer's vault is the mystery itself. Transcribe the revealed surface, don't paste the source.
- **"Long Rim" is ambiguous** — the in-fiction rim civilization (a codex faction) is not the published Massif supplement (`@massif/long-rim-data`). Don't cross-link a codex faction to compendium content.
- Text drafted by an agent is **owed a developer review** before it reaches the table.

## Staging

```sh
codex/scripts/stage-into-world.sh                 # → <repo-root>/world/codex.json (the default dev world)
codex/scripts/stage-into-world.sh /path/to/world  # → that world
codex/scripts/stage-into-world.sh /path/to/world codex/other.codex.json
```

Re-running is safe and is the normal way to pick up an edit. The script validates the file **before** it copies, so a broken source fails at staging time rather than at the next server boot — which matters, because a present-but-broken `<world>/codex.json` is a hard fail-to-boot by design (see `decisions/0157`).

The server never writes `<world>/codex.json`. Reveal *state* is game state, lives in `session.json`, and is only ever changed by commands.
