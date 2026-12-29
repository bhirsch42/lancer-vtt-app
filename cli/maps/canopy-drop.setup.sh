#!/usr/bin/env bash
#
# canopy-drop.setup.sh — **the one definition of the CANOPY DROP encounter**, sourced by both
# the staging script (`cli/maps/stage-canopy-drop.sh`, which leaves a world folder to play in)
# and the proof (`cli/proofs/canopy-drop.test.ts`, which drives it against a throwaway server and
# checks the claims below). Same discipline as `hangar-bay.setup.sh` and
# `landing-zone.setup.sh`: one definition, two consumers, because a proof that passes against
# a *different* board than the one the developer sits down to is not a proof of anything.
#
# **THIS IS THE FIRST ENCOUNTER IN THE REPO THAT SPAWNS `npcc_monstrosity`.** The twelve
# authored Monstrosity optional mutations (`monstrosity-fielded-features`, folded into
# `packs/core-rulebook/sidecar` 2026-09-17) were unreachable from any seeded encounter until
# this file existed. Six of the twelve are fielded here; the other six are one flag away (see
# "THE MUTATION PICKS" and "SWAPPING A MUTATION").
#
# **BUILT FOR FOUR PLAYERS AT LL0** — the campaign's party, flying stock GMS Everests.
# Verified, not assumed: `reference/campaign/player-character-mapping.md` says "All five
# pilots are **level 0**, hold **GMS rank 3** licenses, and fly an **Everest**", and
# `reference/campaign/sessions/session-02-quick-ref.md`'s party table lists five callsigns
# with **Blue Fox still to be recruited**, so four are at the table for this session. Every
# number below is sized against that, and the arithmetic is spelled out rather than asserted.
# If the party is not LL0, redo the sum in "THE BALANCE ARITHMETIC" first; nothing here
# scales by feel.
#
# ── THE FICTION ──
#
# Verdigris (official C-621c, charter file AC-2) has no landing zone. Every livable band of it
# is thick, high, prehistoric forest, nothing decomposes, and the standing dead are still
# standing — so the party **parachutes in**
# (`reference/campaign/sessions/session-02-quick-ref.md`, "The drop").
#
# They come down in a gap in the canopy with **Rocket** — the surviving terraforming rig, the
# one that was not lost at Three Sisters — and **Foreman Toby Brandt is flying it himself**.
# He would have run it remote. After losing Sans Pareil he is not offering that. *"She stays
# where I can see her."* So the party's problem is a manned, slow, irreplaceable machine with
# an unimpressed civilian in the cockpit who will not retreat on request.
#
# The session's own one-line brief for this fight, verbatim: *"Canopy fight. Verticality is the
# whole map: trunks the width of buildings, no ground sightlines, a hard ceiling of leaves
# overhead. Toby + rig are a slow, loud, precious object in the middle of it."*
#
# What is in the trees is a pack of **Monstrosities** (Core p.324, `npcc_monstrosity`,
# Biological) — "especially large or horrifying natural predators", the book's own words. They
# are not the Principe's; they were here first, like everything else on this planet.
#
# The party has to get off the drop site and onto the **shelf** — the raised old-growth
# clearing to the east that is the only ground on this map a rig can work from, and the
# direction the find in scene 5 lies in. That is the whole fight: cross the forest, with the
# rig, before the pack eats it.
#
# **The creature names below (Canopy Hunter, Root Stalker, Old Growth, and the three
# outrunners) are descriptive placeholders, not campaign canon** — the vault names no
# Monstrosity. Rename them at the table; the ids are what the scripts key on.
#
# ── THE SITREP: GAUNTLET (Core p.271), 8 ROUNDS ──
#
# RAW, quoted from `reference/lancer-data/lib/sitreps.json` (`sitrep_gauntlet`): *"Gauntlet
# missions are usually done under duress or when no other options are available, and they
# usually take place in unfriendly territory. Gauntlet missions require PCs to move through a
# dangerous area to secure a position."* That is the drop, sentence for sentence: no LZ exists
# (duress), the forest is nobody's ground (unfriendly territory), and the objective is a
# position to reach rather than a body count.
#
# **VICTORY, and it is arithmetic the table can do in its head.** RAW: *"At the end of [rules text omitted]
#
#  characters, elites [rules text omitted] is *"[rules text omitted]
# "* — a tie goes to the enemy, there is no
# draw. The engine implements exactly that (`packages/rules/src/encounter/sitrep/predicates/
# gauntlet.ts`), weighting off the spawned `Combatant.templateIds`.
#
# With this roster, everything on the shelf at the bell:
#
#     PC side      4 Everests + Rocket                          =  5
#     enemy        3 plain Monstrosities  x 1                   =  3.00
#                  3 Grunt Monstrosities  x 0.25                =  0.75
#                                                                  ----
#                                                                  3.75
#
# 5 > 3.75 is a PC win. Lose Rocket and it is 4 > 3.75 — still a win, by a quarter point.
# Lose Rocket **and** a mech and it is 3 vs 3.75, an NPC win. Kill one plain Monstrosity and
# the bar drops to 2.75, which a three-mech party clears. **Every one of those numbers is a
# real decision the players can make**, and the last one is the lesson: on a Gauntlet you are
# paid for arriving, not for winning.
#
# Three RAW details that are load-bearing, and are asserted in the proof rather than assumed:
#
#   * **The CZ must be `sitrep.zones[0]`.** `gauntletStatus` destructures `const [zone] =
#     sitrep.zones` — it reads the FIRST zone, not "the zone whose kind is control", exactly
#     as Holdout does. The `--zone` list below therefore leads with the shelf.
#   * **Only characters INSIDE the CZ count, on either side.** A Monstrosity that chases the
#     party back down the trail is worth nothing at the bell, and neither is a mech that
#     stopped to fight in the trees. Pulling the pack off the shelf is a legitimate and
#     probably correct play; so is walking past them.
#   * **RAW has the GM deploy FIRST here** (`"The GM deploys first in the EDZ; the PCs deploy
#     next"`) — the reverse of Holdout and Escort. The players get to see the pack before they
#     choose their drop cells, which is the one concession this fight makes them.
#
# RAW's REINFORCEMENTS clause (*"[rules text omitted]
# reinforcements in any IZ"*) is why the two `ingress` zones exist. **Nothing here automates
# them** — same call `landing-zone.setup.sh` makes about waves. The zones mark where a second
# pack comes out of the trees if the GM wants one; spawning it is the GM's dial, and it is a
# dial that changes the balance sum, so read "THE BALANCE ARITHMETIC" before turning it.
#
# ── ROCKET, AND WHY IT IS NOT THE SITREP OBJECTIVE ──
#
# Rocket is a `npcc_terraforming_rig` from `packs/session-one` at Tier 1 — Size 4, Speed 5,
# 40 HP, Armor 1, and literally `Unarmed` (`npcf_unarmed_plant`). It is handed to the players'
# slot, PC-side, awake (Toby is in it; this is not `hangar-bay`'s deck-clamped cargo).
#
# It starts at **27 of 40 HP**, which is campaign state, not a dial: session 2's quick-ref
# answers the session-1 cliffhanger with *"They lost SANS PAREIL. Rocket survives — and comes
# down hurt, at 27/40 HP, not scratched."* The proof asserts both numbers, so a rig class whose
# Tier-1 HP stops being 40 fails loudly here instead of silently clamping.
#
# **It is NOT linked as `sitrep.objectiveId`.** Same call `hangar-bay` and `landing-zone` both
# make, and for a stronger reason here: Gauntlet's predicate does not read an objective at all,
# so there is nothing to link, and the Escort sitrep that *does* read one wants a Size 1/2–2,
# 10-HP-per-size, self-immobile object that "enemy forces want and will not willingly damage"
# (Core p.269). Rocket is a Size-4 self-propelled combatant being hunted by animals. It is not
# that object, and pretending otherwise would put a wrong rule in front of the table.
#
# What losing Rocket costs is therefore campaign-shaped, not scoreboard-shaped: a quarter point
# at the bell (see the sum above), the expedition's last rig, and Toby — who, if the players do
# protect it, is theirs for the rest of the campaign.
#
# ── THE MUTATION PICKS, AND THE RAW RULE BEHIND THEM ──
#
# **DEADLIEST GAME (Core p.324): "The Monstrosity has at least one optional mutation."** The
# v3 fixture encodes that as `optionalClassMin: 1` / `optionalClassMax: 1` on
# `npcc_monstrosity` — so RAW gives each Monstrosity exactly ONE of the twelve mutations
# printed on Core p.325. Fourteen features exist on the class; the fixture marks exactly two
# `base: true` (`npcf_unique_physiology_monstrosity`, `npcf_claws_monstrosity`), leaving twelve
# optional. **A bare spawn carries the base pair and no mutation at all**, which is why every
# `add --npc` below names its pick explicitly.
#
# **THE MAX IS ADVISORY, NOT ENFORCED — measured, not assumed.** `encounter add --npc` resolves
# `--feature` refs structurally (an unresolved id, or one the class does not offer, hard-fails)
# but routes the budget through `computeNpcDeployAdvisories`, which only WARNS. Measured
# 2026-09-17 against this fixture: two `--feature` picks spawn fine and print
# `! class optional picks (2) outside npcc_monstrosity's budget (min 1, max 1)`; **a BARE spawn
# prints the same warning from the other side** — `class optional picks (0) outside ... (min 1,
# max 1)` — i.e. the engine already tells you a mutation-less Monstrosity is illegal by RAW.
# One pick per creature is therefore a discipline this file keeps, not a wall the CLI holds.
#
# **So six Monstrosities, one mutation each, is how this encounter fields six of the twelve
# without breaking DEADLIEST GAME.** The picks are fiction-led:
#
#   * **Canopy Hunter — WINGED.** The headline pick, and the reason this fight is a canopy
#     fight rather than a forest fight. The session brief's own board note is *"a hard ceiling
#     of leaves overhead"*, and its standing reminder is *"Warbler's mech can fly, which
#     matters a great deal in a canopy fight"* (`session-02-quick-ref.md`; Warbler's sheet
#     carries a Rapid Burst Jump Jet System). A Speed-4 ground party cannot answer a flyer that
#     crosses trunks and solid ground at will. Warbler can, and that turns one player's whole
#     pilot concept into the fight's answer — which is what the session is for.
#   * **Root Stalker — NATURAL CAMOUFLAGE.** The other half of the brief's board note: *"no
#     ground sightlines"*. An ambusher that is Invisible while it is up against a trunk is the
#     mechanical form of that sentence.
#   * **Old Growth — REGENERATOR.** Nothing decomposes on Verdigris. The one in the pack that
#     does not stay hurt, and the one the party has to decide to actually finish.
#   * **Three outrunners (Grunt template) — SWIFT, SPINED, GRASPING CLAWS.** Cheap, fast,
#     1 HP each. Swift is the chase (*"larger maps for the fast boys"*), Spined punishes the
#     party for solving the chase with a knife, and Grasping Claws is the one that pins Rocket.
#
# **SWAPPING A MUTATION.** Every pick is a shell variable, overridable from the environment
# before this file is sourced (`stage-canopy-drop.sh --mutation <slot>=<featureId>` sets them
# for you). The twelve legal values are the `npcf_*_monstrosity` ids on Core p.325:
# `acid_spittle` (the only ranged one — see the balance note), `adhesive_secretions`,
# `burrower`, `corrosive_bite`, `grasping_claws`, `natural_camouflage`, `rampage`,
# `regenerator`, `spined`, `swift`, `tempered_hide`, `winged`. An id the class does not offer
# hard-fails at spawn, so a typo costs nothing.
#
# ── GM-FACING: WHAT EACH FIELDED MUTATION ACTUALLY DOES AT THE TABLE ──
#
# Read this before you run it. None of these entries has had a human review pass
# yet. Several of them are half-automated by design, and
# **the halves that are yours are yours silently** — the engine will not remind you.
#
#   **WINGED** (`npcf_winged_monstrosity`) — mostly automated, and genuinely live.
#     * FLYING lands at the Monstrosity's **turn start**, not at spawn: before it has ever
#       activated it is a ground unit and CAN be knocked Prone. Flight then carries it over
#       occupants, over blocking objects (the great trunks below), over solid terrain and
#       across difficult ground at no cost, and folds immunity to PRONE.
#     * It is still stopped by ENGAGEMENT and it still cannot END a move on an occupied cell.
#     * **DEVIATION, and it is in the party's favour and the GM's way:** RAW is an election —
#       *"may fly whenever it moves"* — and this clause does not model the choice. The
#       Monstrosity is airborne for the whole of its own turn whether it wants to be or not.
#       The hand-back is a **Free LAND action**, fired by the BARE feature id:
#       `lvtt encounter activate canopy-hunter npcf_winged_monstrosity`. **NOT the composite
#       `npcf_winged_monstrosity:1`** — that is rejected ("does not carry"), measured
#       2026-09-17 and asserted in the proof. It re-arms at the next turn start.
#     * **NOT AUTOMATED:** Core p.63's third flight risk — structure or stress damage forces an
#       AGILITY save or the flyer begins falling. Nothing is wired. Call the save yourself and
#       strip FLYING by hand on a failure.
#
#   **NATURAL CAMOUFLAGE** (`npcf_natural_camouflage_monstrosity`) — a GM TOGGLE, and the gate
#   is yours.
#     * RAW gates the Invisibility on *"while adjacent to any terrain or cover"*, and the
#       engine has no combatant-to-terrain or combatant-to-cover adjacency query at all — every
#       adjacency measure it owns is footprint-to-footprint between combatants. An authored gate
#       would read FALSE forever, so it is a toggle instead. **You turn it on when the Root
#       Stalker ends its move against a trunk, and off the moment it steps into the open.
#       Nothing will drop it for you.**
#     * Fire the BARE id — `lvtt encounter activate root-stalker
#       npcf_natural_camouflage_monstrosity` — once to plant the `Natural Camouflage` marker +
#       INVISIBLE, and again **on a later turn** to lift both. **It is once per turn**
#       (measured: a second fire the same turn is rejected "already used this action this
#       turn"), so switching costs a turn, which is itself a real tactical constraint.
#     * INVISIBLE is real, not a label: every attack against it draws a 50% pre-roll miss coin.
#     * **The soft-cover half is a SEPARATE, ALWAYS-ON clause and is NOT gated by the toggle.**
#       It runs whether camouflage is on or off: when the engine settles this Monstrosity's
#       cover at SOFT on a ranged attack, it adds another +1 Difficulty, so the attacker faces
#       -2 — hard cover's number exactly. It reproduces hard cover's ARITHMETIC, not its
#       IDENTITY: the recorded to-hit step still says `cover: "soft"`, so hard cover's flanking
#       exception and its line-of-sight blocking are yours to adjudicate.
#
#   **REGENERATOR** (`npcf_regenerator_monstrosity`) — **THE ONE TO WATCH, because it
#   over-grants in silence.**
#     * The heal is real and automatic: a quarter of max HP, rounded up, at the Monstrosity's
#       own turn end. At Tier 1 that is **+4 HP a turn** (measured: 6 → 10). It is correctly
#       gated on `hp > 0` AND not `Destroyed`, so it does not resurrect a corpse.
#     * **RAW's suppression does not exist.** *"[rules text omitted]
# "* — the damage event carries no damage-type fact, so no
#       clause can see energy. The heal fires unchecked.
#     * **And the advisory that would tell you so is DARK at the production tier**: lifecycle
#       triggers drop their warnings on the way to the referee plan. So if anybody put energy
#       damage into Old Growth this round, **you have to undo the +4 by hand, and nothing on
#       screen will mention it.** An Everest's stock loadout is kinetic, so at LL0 this mostly
#       bites when somebody brings a flamethrower or a tech attack — which is exactly when it
#       is easiest to forget.
#
#   **SPINED** (`npcf_spined_monstrosity`) — automated riposte, wide window.
#     * After it takes damage from a melee weapon it deals {1/2/3} AP kinetic back at the
#       attacker automatically. **1 damage at Tier 1** — but these are 1-HP Grunts, so the
#       riposte is the whole point of them: solving an outrunner with a Combat Knife costs a
#       point of AP damage every time.
#     * The window is Brace's window, which is **after damage dice are drawn and BEFORE
#       mitigation** — so a melee hit that Armor fully absorbs still ripostes. "Melee weapon" is
#       encoded as the complement of ranged, so the built-in Improvised Attack also triggers it.
#       Its disclosure advisory is swallowed by the automatic-damage path; the riposte's damage
#       step is visible, the explanation is not.
#
#   **SWIFT** (`npcf_swift_monstrosity`) — fully automated, and the bar lies about it.
#     * A free BOOST, once per round, planted at turn start: the free-action earmark and the
#       allowance that defeats the once-per-turn wall are both granted. **You do not have to do
#       anything.** A Swift outrunner therefore moves 6 + 6 = 12 on its turn while keeping both
#       actions — which is how a Speed-6 creature runs down a Speed-4 mech.
#     * **The control-surface row for it reads "GM adjudicates", which is wrong** — the effect
#       is already applied. It is the one of the six whose action is declared by the compendium
#       feature itself, so it is also the one addressed by a COMPOSITE id
#       (`npcf_swift_monstrosity:0`) rather than a bare one. You should not need to fire it.
#
#   **GRASPING CLAWS** (`npcf_grasping_claws_monstrosity`) — two thirds automated.
#     * +1 Accuracy on a GRAPPLE, and +1 more when attacking a target it already has grappled.
#       Both fold for real (a Lancer grapple resolves through the attack spine).
#     * **The third printed half is not authorable and is entirely yours**: *"[rules text omitted]
# "* is an exemption from two hard-coded gates,
#       and no authored facet reaches either. If the Snatcher has Rocket by the leg and you want
#       it to Boost, you are overriding the engine by hand.
#     * A Lancer grapple is mutual, so the partner +1 also lands when a **PC** initiated the
#       grapple on the Monstrosity, which RAW's "grappled *by it*" does not grant. Watch for it.
#
# ── THE BALANCE ARITHMETIC — 4 PLAYERS AT LL0 ──
#
# **Tier.** Core p.281: **T1 = LL0-4**. LL0 is the *bottom* of that band, so every hostile here
# is Tier 1 and the roster is placed deliberately in the lower half of the standard budget —
# the same method and the same justification `hangar-bay.setup.sh` spells out at length, which
# is the calibrated precedent in this repo and is not re-derived here.
#
# **Budget.** Core p.283, "BALANCING COMBAT" — a standard-difficulty battle is one or two plain
# NPCs per player, or three to four Grunts per player, or one Elite per one-to-two players, or
# one Ultra per four. Read as player-shares (a standard fight for N players = N shares): a plain
# NPC is 0.50–1.00, a Grunt 0.25–0.33. Four players ⇒ **4.00 shares**. Fielded:
#
#     3x Monstrosity  (plain)   0.50 - 1.00 each  =  1.50 - 3.00
#     3x Monstrosity  (Grunt)   0.25 - 0.33 each  =  0.75 - 1.00
#                                                    -----------
#                                            TOTAL   2.25 - 4.00   (midpoint 3.13)
#
# **That is the same band, and the same midpoint, as HANGAR BAY's boarding party** — also three
# plain NPCs and three Grunts at Tier 1 against the same four LL0 pilots. Deliberate: two first-
# arc fights of the same weight, so the campaign has a calibration line rather than two guesses.
#
# **What is different about a Monstrosity, and it cuts both ways.**
#
#   1. **Every one of them is melee-only.** The Claws are Threat 1 — 6 kinetic at Tier 1, +2 to
#      hit, +1 Accuracy — and nothing else in the base kit reaches past adjacency. There is no
#      hacker, no artillery, no Overwatch-relevant gun. A Monstrosity that spends its turn
#      closing has not hurt anybody yet. **The terrain is therefore the party's actual defence**,
#      which is why the board below is a slalom and not a field.
#   2. **They are faster than everything the party owns.** Speed 6 against an Everest's 4 and
#      Rocket's 5, and Swift makes one of them a 12. The party cannot kite. It can only break
#      line of sight, put a trunk between, and keep walking east.
#   3. **They are frail for their damage.** 14 HP, Armor 1, Evasion 10, Size 1. A LL0 Everest
#      attacks at +0 (GRIT 0) against Evasion 10 — a 10 or better, **55%** — for 1d6 (avg 3.5)
#      less Armor 1. Four mechs Barraging two Mains each is 8 attacks, about **11 damage a
#      round**, so a plain Monstrosity dies to roughly a round and a third of focused fire and
#      an outrunner dies to any hit that lands (Chaff: 1 HP). Clearing the whole pack is
#      genuinely on the table — in about five of the eight rounds, which is four rounds too
#      many if you also have to walk 22 cells. **Shoot or move; the clock will not let you do
#      both.** That tension is the encounter.
#      **On that Size 1, because it is a FALLBACK and not an election.** RAW prints the Monstrosity
#      as Size 1 or 2 (Core p.324) and the v3 fixture carries `npcc_monstrosity.stats.size` as
#      `[[1,2],[1,2],[1,2,3]]` — a per-tier CHOICE, not a number. `readNpcStat`
#      (`packages/rules/src/encounter/spawn/npc.ts`) only accepts a number or a per-tier array OF
#      numbers, so `v[tier-1]` being itself an array falls through to the `size` fallback of 1, and
#      `encounter add --npc` carries no `--size` flag to elect the other face. **So the Size-2
#      Monstrosity is not reachable at spawn today**, and the arithmetic above is written on the 1
#      the engine actually produces. If `readNpcStat` ever learns to resolve that election, this
#      balance note moves with it — `cli/proofs/canopy-drop.test.ts` asserts the spawned Size so the
#      change fails loudly instead of silently re-weighting the fight.
#   4. **No Elite, no Ultra, no templates but Grunt.** An Elite Monstrosity acts twice a round
#      with 6 kinetic melee against 10-HP Everests, and would also switch on UNIQUE PHYSIOLOGY's
#      structure-damage table, which is a hand-rolled sub-system this engine does not carry.
#      Not at LL0.
#
# **To make it easier:** cut an outrunner (-0.25 to -0.33), or drop Old Growth's mutation to
# something passive (`--mutation old=npcf_tempered_hide_monstrosity` is *harder*, not easier —
# prefer `npcf_adhesive_secretions_monstrosity`), or widen the game trail's open rows.
# **To make it harder as the party levels:** add outrunners first, then a fourth plain
# Monstrosity, then reinforcements out of the ingress zones at the end of round 1 (RAW's own
# clause), and only then raise the tier. **Do not** hand the pack `npcf_acid_spittle_monstrosity`
# at LL0 without redoing this sum: it is the only ranged mutation on the class (Energy, Range
# 10, SHREDDED on any hit) and it deletes point 1 above, which most of the difficulty estimate
# rests on.
#
# ── THE BOARD, AND THE NUMBERS THAT SHAPE IT ──
#
#     board                    40 x 26
#     drop site (PC deploy)    x  1..6,  y  9..16   <- rect 1,9,6,8
#     game trail (the lane)    x  7..27, y  9..16   <- terrain region, not a sitrep zone
#     shelf (the CZ)           x 28..36, y  9..16   <- rect 28,9,9,8   (72 cells)
#     den (enemy deploy)       x 33..36, y 10..15   <- rect 33,10,4,6, inside the shelf
#     ingress north            x  7..27, y  0..2
#     ingress south            x  7..27, y 23..25
#     great trunks (Size 3)    anchors (11,10) (16,15) (22,10) (26,15)
#                              footprints x 10..12/y 9..11 · x 15..17/y 14..16
#                                         x 21..23/y 9..11 · x 25..27/y 14..16
#     buttress roots (Size 2)  anchors (29,9) (29,15) (31,12)
#                              footprints x 29..30/y 9..10 · x 29..30/y 15..16 · x 31..32/y 12..13
#     Rocket (Size 4)  anchor  (2,10)          footprint x 2..5, y 10..13
#
# **THE ANCHOR MEANS TWO DIFFERENT THINGS DEPENDING ON PARITY, and it cost this file a
# debugging pass.** `packages/space/src/square.ts`'s `footprint()`: an **odd** size is a
# *centre-clean* block — the anchor is the MIDDLE cell and the block grows out to radius
# (N-1)/2 — while an **even** size is a clean N×N block with the anchor as its MIN-CORNER. So
# a Size-3 trunk at (11,10) covers x 10..12 / y 9..11, but a Size-2 root at (29,9) covers
# x 29..30 / y 9..10 and Rocket (Size 4) at (2,10) covers x 2..5 / y 10..13. An odd-size anchor
# written as if it were a corner pushes the footprint one row off the region it was designed
# for — which is how the first draft's trunks reached up into the understory's impassable
# terrain and were silently refused by `footprintEndpointFits`.
#
# **The board is big on purpose, and the purpose is the campaign's own note**: *"larger maps for
# the fast boys"* (`session-02-quick-ref.md`). 40x26 against `hangar-bay`'s 28x20. A Gauntlet
# whose crossing is short is not a Gauntlet.
#
# **The crossing is 22 cells** — from the drop site's east edge (x=6) to the shelf's west edge
# (x=28). An Everest walks 4 and Boosts to 8, so that is three clean boosted rounds of the
# eight; the rest of the clock is what the forest and the pack take off you. Rocket is Speed 5
# (10 boosted) and does not have to Boost every round the way `landing-zone`'s graders do.
#
# **The game trail is the one open lane, and it is 8 rows tall for a reason.** Rocket's
# footprint is 4x4 and `footprintEndpointFits` gates the whole destination block, so a lane
# narrower than four rows is a lane the rig cannot use — which would quietly make this fight
# unwinnable in a way no single assertion would catch. The trail region therefore carries
# `solid: 0` (no impassable terrain anywhere in it, at any seed) and the **proof asserts that
# directly**. The rough going lives in the north and south understory instead, where it does
# its job: taxing anyone who leaves the trail.
#
# **Four great trunks slalom the lane without ever sealing it.** Each is Size 3 (a 3x3
# footprint — *"trunks the width of buildings"*), sight-blocking, movement-blocking, hard cover,
# and they alternate sides: the trunks anchored at (11,10) and (22,10) sit on the north rows
# y 9..11, the ones at (16,15) and (26,15) on the south rows y 14..16. **No two share a
# column**, so at every x in the corridor
# there are at least five contiguous open rows — enough for the rig, never enough for a clean
# sightline. That alternation is a real constraint, not decoration: two trunks at the same x
# would leave two open rows and strand Rocket at the drop site.
#
# **Three buttress roots fortify the shelf.** Size 2, hard cover, sight- and movement-blocking —
# RAW Gauntlet's *"[rules text omitted] hard cover"*, taken
# literally at the size the book prints. They are what the party fights from once it arrives,
# and what the pack fights from before it does.
#
# **The shelf and the drop site carry no impassable and no difficult terrain** (`solid: 0`,
# `difficult: 0.05`), for the reason `landing-zone`'s strip and `hangar-bay`'s cradle both do: a
# 4x4 footprint has to be placeable anywhere in them, and a scoring zone whose movement costs
# depend on where the noise landed is a zone nobody can plan around.
#
# **Every authored object cell above was checked open against this map's seed**
# (`verdigris-canopy`), and all of them sit inside `solid: 0` regions, so the check is
# seed-independent by construction rather than by luck. A different seed still wants the trunks
# re-checked; the proof fails loudly rather than quietly leaving one unplaced.

# The mapgen config that defines the terrain. Resolved against this file so a caller can source
# it from anywhere.
CD_MAP_CONFIG="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/canopy-drop.mapgen.json"

# The board and its zones, in one place. Every other number in this file is derived from these.
CD_MAP_W=40
CD_MAP_H=26
# The shelf — Gauntlet's single Control Zone, and `sitrep.zones[0]`.
CD_CZ_X=28
CD_CZ_Y=9
CD_CZ_W=9
CD_CZ_H=8
# The drop site: the gap in the canopy the party comes down through, west.
CD_PC_X=1
CD_PC_Y=9
CD_PC_W=6
CD_PC_H=8
# The den, east — inside the shelf, which is RAW Gauntlet's own "EDZ/CZ" shape.
CD_EDZ_X=33
CD_EDZ_Y=10
CD_EDZ_W=4
CD_EDZ_H=6
# The game trail: the one lane wide enough for the rig. A terrain region, not a sitrep zone.
CD_TRAIL_X=7
CD_TRAIL_Y=9
CD_TRAIL_W=21
CD_TRAIL_H=8
# The two ingress bands RAW's REINFORCEMENTS clause deploys into. Nothing automates them.
CD_IZ_H=3

# RAW Gauntlet (Core p.271): 8 rounds, weighted enemy count inside the CZ at the end.
CD_ROUND_LIMIT=8

# Everything in this fight is Tier 1 — LL0 sits at the FLOOR of T1's LL0-4 band (Core p.281).
# Overridable for a levelled party; redo "THE BALANCE ARITHMETIC" first.
CD_TIER="${CD_TIER:-1}"

# What a LL0 pilot brings, used by the proof to check the board against the party rather than
# against a vibe: a stock Everest moves 4 (8 boosted) and has 10 HP / Armor 0 / Evasion 8
# (`reference/lancer-data/lib/frames.json`, `mf_standard_pattern_i_everest`).
CD_LL0_SPEED=4
CD_LL0_BOOSTED=8

# The crossing the Gauntlet clock is about, derived from the zone rects so a board edit cannot
# leave the claim behind.
CD_CROSSING=$((CD_CZ_X - (CD_PC_X + CD_PC_W - 1)))

CD_MONSTROSITY_CLASS="npcc_monstrosity"
CD_GRUNT_TEMPLATE="npct_grunt"

# The rig: the same class and tier LANDING ZONE and HANGAR BAY field, under its campaign name.
CD_RIG_CLASS="npcc_terraforming_rig"
CD_RIG_X=2
CD_RIG_Y=10
# Campaign state, not a dial — session 2's quick-ref: "Rocket survives — and comes down hurt,
# at 27/40 HP, not scratched."
CD_RIG_HP=27
CD_RIG_MAX_HP=40

# ── THE SIX MUTATION PICKS ──
# One per Monstrosity, because `optionalClassMin/Max` is 1 (DEADLIEST GAME, Core p.324).
# Override any of them from the environment before sourcing, or via
# `stage-canopy-drop.sh --mutation <slot>=<featureId>`. See "SWAPPING A MUTATION" above for the
# twelve legal ids.
CD_MUT_HUNTER="${CD_MUT_HUNTER:-npcf_winged_monstrosity}"
CD_MUT_STALKER="${CD_MUT_STALKER:-npcf_natural_camouflage_monstrosity}"
CD_MUT_OLD="${CD_MUT_OLD:-npcf_regenerator_monstrosity}"
CD_MUT_RUNNER_1="${CD_MUT_RUNNER_1:-npcf_swift_monstrosity}"
CD_MUT_RUNNER_2="${CD_MUT_RUNNER_2:-npcf_spined_monstrosity}"
CD_MUT_RUNNER_3="${CD_MUT_RUNNER_3:-npcf_grasping_claws_monstrosity}"

# Build the terrain, author the Gauntlet sitrep, drop the trunks and buttress roots, and park
# Rocket at the drop site handed to slot `$2`. Requires `lvtt` on PATH, the session-one pack
# staged into the world, and the encounter room reachable (the harnesses handle all three).
#
# `stage_canopy_drop <encounter-id> <player-slot-id>`
stage_canopy_drop() {
  local enc="$1" slot="$2"

  echo "### terrain: generate the forest from cli/maps/canopy-drop.mapgen.json"
  echo "###   one batch (resize_grid + apply_terrain_map) => the whole board is ONE undo step."
  lvtt encounter terrain generate --config "$CD_MAP_CONFIG" --encounter "$enc"

  echo
  echo "### objective: GAUNTLET (Core p.271, 8 rounds). The shelf is authored EXPLICITLY and"
  echo "###   listed FIRST — \`gauntletStatus\` reads \`sitrep.zones[0]\`, not 'the control-kind"
  echo "###   zone', so the ordering here is load-bearing, not cosmetic."
  lvtt encounter sitrep set gauntlet \
    --round-limit "$CD_ROUND_LIMIT" \
    --map-w "$CD_MAP_W" --map-h "$CD_MAP_H" \
    --zone "shelf:${CD_CZ_X},${CD_CZ_Y},${CD_CZ_W},${CD_CZ_H}:control" \
    --zone "drop-site:${CD_PC_X},${CD_PC_Y},${CD_PC_W},${CD_PC_H}:deploy_pc" \
    --zone "den:${CD_EDZ_X},${CD_EDZ_Y},${CD_EDZ_W},${CD_EDZ_H}:deploy_enemy" \
    --zone "ingress-north:${CD_TRAIL_X},0,${CD_TRAIL_W},${CD_IZ_H}:ingress" \
    --zone "ingress-south:${CD_TRAIL_X},$((CD_MAP_H - CD_IZ_H)),${CD_TRAIL_W},${CD_IZ_H}:ingress" \
    --encounter "$enc" >/dev/null

  echo
  echo "### four great trunks, slalomed down the game trail — 'trunks the width of buildings'."
  echo "###   No two share a column, so the lane is never narrower than the rig's 4x4 footprint."
  cd_trunk trunk-a 3 11 10 "$enc"
  cd_trunk trunk-b 3 16 15 "$enc"
  cd_trunk trunk-c 3 22 10 "$enc"
  cd_trunk trunk-d 3 26 15 "$enc"

  echo
  echo "### three buttress roots on the shelf — RAW Gauntlet's \"Size 1-2 hard cover\" around"
  echo "###   the CZ, at the size the book prints."
  cd_trunk root-n 2 29  9 "$enc"
  cd_trunk root-s 2 29 15 "$enc"
  cd_trunk root-m 2 31 12 "$enc"

  echo
  echo "### ROCKET — the surviving rig, Toby in the cockpit, at Tier $CD_TIER."
  lvtt encounter add --npc "$CD_RIG_CLASS" --tier "$CD_TIER" --name "Rocket" --combatant-id rocket --encounter "$enc" >/dev/null
  lvtt encounter place --combatant rocket --to "${CD_RIG_X},${CD_RIG_Y}" --encounter "$enc" >/dev/null

  echo
  echo "### hand Rocket to the players (\`$slot\`). REQUIRED, not a flourish: \`spawnNpc\` stamps"
  echo "###   allegiance \"npc\" on every NPC spawn, so the rig comes out of the box GM-owned and"
  echo "###   HOSTILE. Control and side move together here."
  lvtt encounter set-controller rocket --slot "$slot" --side pc --encounter "$enc" >/dev/null

  echo
  echo "### Rocket comes down hurt: $CD_RIG_HP of $CD_RIG_MAX_HP HP (session 2's quick-ref answers"
  echo "###   session 1's cliffhanger with exactly that number). Campaign state, not a dial."
  lvtt encounter set-hp --combatant rocket --hp "$CD_RIG_HP" --encounter "$enc" >/dev/null
}

# One sight- and movement-blocking hard-cover object: a trunk or a buttress root.
# `cd_trunk <id> <size> <x> <y> <enc>`
cd_trunk() {
  local id="$1" size="$2" x="$3" y="$4" enc="$5"
  local name="Great Trunk"
  if [ "$size" -le 2 ]; then name="Buttress Root"; fi
  # Armor 2 is an AUTHORED object stat, not a rules claim — `add --object` takes RAW's flat
  # object defaults (5 Evasion, 10 HP x SIZE) and lets the caller shape the rest. A Size-3
  # trunk is 30 HP behind Armor 2: fellable with real tonnage and a reason, not with a pistol.
  lvtt encounter add --object "$name" --size "$size" --armor 2 \
    --blocks-movement --blocks-sight --cover hard \
    --combatant-id "$id" --encounter "$enc" >/dev/null
  lvtt encounter place --combatant "$id" --to "${x},${y}" --encounter "$enc" >/dev/null
}

# Whether `npcc_monstrosity` and the Grunt template resolve in the world this CLI is pointed at.
# Answers 0/1 rather than exiting, so the caller decides whether missing content is fatal.
# (`npc-info` resolves classes; a template ref is checked by listing it as applicable.)
cd_pack_available() {
  lvtt encounter npc-info "$CD_MONSTROSITY_CLASS" >/dev/null 2>&1 || return 1
  lvtt encounter npc-info "$CD_MONSTROSITY_CLASS" 2>/dev/null | grep -q "$CD_GRUNT_TEMPLATE" || return 1
  return 0
}

# Spawn and place the pack — three plain Monstrosities and three Grunt outrunners, every one
# carrying exactly ONE optional mutation (DEADLIEST GAME, Core p.324). **This is the whole
# fight's opposition, not an opening wave**: adding to it changes the balance sum. The dials
# are documented in the header.
#
# `cd_pack <encounter-id>`
cd_pack() {
  local enc="$1"

  # The thing in the canopy. WINGED by default — the pick this whole encounter is shaped around.
  cd_beast canopy-hunter "Canopy Hunter" "$CD_MUT_HUNTER"   35 10 "$enc"
  # The ambusher. NATURAL CAMOUFLAGE by default — its INVISIBLE is a GM toggle, see the header.
  cd_beast root-stalker  "Root Stalker"  "$CD_MUT_STALKER"  33 14 "$enc"
  # The one that does not stay hurt. REGENERATOR by default — and the one whose RAW suppression
  # half you own, silently.
  cd_beast old-growth    "Old Growth"    "$CD_MUT_OLD"      35 14 "$enc"
  # Three outrunners: Grunt-templated, 1 HP each (Chaff). They die to any hit that lands, which
  # is what makes a fast horde safe to point at rookies.
  cd_beast outrunner-1 "Outrunner I"   "$CD_MUT_RUNNER_1" 33 10 "$enc" --template "$CD_GRUNT_TEMPLATE"
  cd_beast outrunner-2 "Outrunner II"  "$CD_MUT_RUNNER_2" 33 12 "$enc" --template "$CD_GRUNT_TEMPLATE"
  cd_beast outrunner-3 "Outrunner III" "$CD_MUT_RUNNER_3" 35 12 "$enc" --template "$CD_GRUNT_TEMPLATE"
}

# One Monstrosity: spawn at this encounter's tier with exactly one `--feature` mutation, and
# place it on its den cell. Trailing args are passed through to `add` (this is how `--template`
# refs get in).
# `cd_beast <id> <name> <mutation-id> <x> <y> <enc> [extra add args...]`
cd_beast() {
  local id="$1" name="$2" mutation="$3" x="$4" y="$5" enc="$6"
  shift 6
  lvtt encounter add --npc "$CD_MONSTROSITY_CLASS" --tier "$CD_TIER" --feature "$mutation" \
    --name "$name" --combatant-id "$id" "$@" --encounter "$enc" >/dev/null
  lvtt encounter place --combatant "$id" --to "${x},${y}" --encounter "$enc" >/dev/null
}
