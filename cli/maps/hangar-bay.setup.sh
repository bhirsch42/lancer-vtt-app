#!/usr/bin/env bash
#
# hangar-bay.setup.sh — **the one definition of the HANGAR BAY 3 encounter**, sourced by both
# the staging script (`cli/maps/stage-hangar-bay.sh`, which leaves a world folder to play in)
# and the proof (`cli/proofs/hangar-bay.test.ts`, which drives it against a throwaway server and
# checks every claim below). Same discipline as `landing-zone.setup.sh`: one definition, two
# consumers, because a proof that passes against a *different* board than the one the
# developer sits down to is not a proof of anything.
#
# **THIS ENCOUNTER IS BUILT FOR FOUR PLAYERS AT LL0** — fresh pilots in GMS-SP1 Everests with
# starting gear. Every number below is sized against that, and the arithmetic is spelled out
# rather than asserted. If the party is not LL0, redo the sum in "THE BALANCE ARITHMETIC"
# before running it; nothing here scales by feel.
#
# ── THE FICTION ──
#
# Six hours out from the new planet, aboard the colony transport that carries the party and
# their gear. In No.3 hangar the two GRADER-pattern terraforming rigs — Rig Alpha and Rig
# Bravo, the same pair the LANDING ZONE encounter fields — sit deck-clamped in their launch
# cradles, reactors cold, waiting for the drop.
#
# A House Yond cutter has come alongside and blown the outer bay door. A Baronic boarding
# party is on the deck, and their e-war officer is already inside the ship's net. They are not
# here for the crew. They are here to wreck the graders: without them the expedition cannot
# flatten a landing site (which is exactly what LANDING ZONE is about), the claim on the
# planet lapses, and House Yond's own survey ship gets there first.
#
# This is the party's FIRST fight — LL0, the mission they level out of. Hold the cradle deck
# for six rounds; then the bridge vents Bay 3 and the boarders go out with the atmosphere.
#
# ── THE SITREP: HOLDOUT (Core p.272), ROUND LIMIT 6 ──
#
# RAW, and the engine implements it literally (`packages/rules/src/encounter/sitrep/
# predicates/holdout.ts`): the PCs start at **4 points** and lose **1 per enemy inside the
# Control Zone at the end of round 6**. PCs win iff the resulting score is >= 1 — i.e. **the
# players win by keeping at most THREE boarders on the cradle deck**, and lose at four.
#
# Holdout is the right shape for a LL0 party specifically because **it is a survival
# condition, not an attrition one**. Four Everests cannot reliably clear a board; they can
# hold a line for six rounds. Nothing here asks them to win a kill race.
#
# Three RAW details that are load-bearing, and are asserted in the proof rather than assumed:
#
#   * **The CZ must be `sitrep.zones[0]`.** `holdoutStatus` destructures `const [zone] =
#     sitrep.zones` — it reads the FIRST zone, not "the zone whose kind is control". The
#     `--zone` list below therefore leads with the cradle, and the proof re-reads the authored
#     sitrep to pin that ordering.
#   * **"a point for every enemy inside the Control Zone" is literal — dead ones included.**
#     RAW's own wording (`reference/lancer-data/lib/sitreps.json`, `sitrep_holdout`) says
#     *"the PCs lose a point for every enemy inside the Control Zone"*, with no liveness
#     qualifier, and the engine matches it: `unitsInZone` applies no HP filter and
#     `holdoutStatus` adds only `isCharacter` + NPC-side. So a boarder that dies *on* the
#     cradle is still a boarder on the cradle. This is the engine agreeing with the rulebook,
#     not a bug — but it is surprising enough that a GM should be told before round 6 rather
#     than at it, so the proof demonstrates it directly. It also shapes the whole fight:
#     **kill them before they cross the line, not after.** A table that dislikes the reading
#     can simply remove wrecks from the deck; the engine then counts what is left.
#   * **RAW's typical CZ is 10x5 and "should be fortified with Size 1-2 hard cover."** Ours is
#     12x8 = 96 cells, roughly double, because it has to physically contain two **Size-4**
#     rigs (32 cells of it) and still leave lanes to fight in — RAW's own "or positioned as
#     needed" covers that. The Size-1/2 hard cover RAW asks for is the five cargo containers
#     below, which is exactly what they are.
#     RAW also has **the PCs deploy first, into the Allied Deployment Zone *or the Control
#     Zone itself*.** That matters a lot at Speed 4: tell the players they may start on the
#     cradle deck. The `spine-lock` zone is where they come in from, not a cage.
#
# ── WHAT WE DID WITH THE TWO TERRAFORMING RIGS, AND WHY ──
#
# They are **stowed cargo, not bulldozers**: deck-clamped in their cradles, PC-side (handed to
# the players' slot exactly as LANDING ZONE does), and starting the fight **Shut Down**.
#
# `Shut Down` is not a label here — it is the engine's own composite status, and it is
# hard-enforced: a Shut Down rig cannot move and cannot act (`voluntaryMoveBar`, RAW p.78; the
# proof drives a real `move` and asserts the rejection). The one action it may still take is
# **Boot Up**, a FULL action (Core p.72) — so waking a rig costs that rig its entire turn's
# action budget, though it keeps its 5 movement for the same turn (also proven).
#
# That gives the table a real decision instead of a prop:
#
#   * Asleep, each rig is a 4x4 block of forty-ton hull sitting in the middle of the CZ — 32
#     cells the boarders have to go around, which is what turns a 12x8 room into three narrow
#     lanes (see the board section). For a Speed-4 party that geometry IS the defence.
#   * Awake, a rig is a Speed-5 mobile wall and **nothing more**, because the class is
#     literally `Unarmed` (`npcf_unarmed_plant`): waking one is never a damage play, only a
#     cover play, and it costs a turn to do.
#   * The rigs are also what the boarders came to destroy, so leaving them asleep and
#     unattended is its own kind of losing.
#
# **They are NOT linked as `sitrep.objectiveId`.** Same call LANDING ZONE's header makes, for
# the same reason: `objectiveId` names ONE combatant and its loss is an instant decision. With
# two rigs that is the wrong shape — and Holdout's predicate does not read an objective at
# all, so there is nothing to link. Losing a rig hurts the *campaign* (the next encounter is
# harder), not this fight's scoreboard, which is exactly the weight it should carry.
#
# **Tier 1** — the same tier LANDING ZONE fields them at, and the same tier as everything else
# in this fight. 40 HP / Armor 1 / 2 Structure: enough that a T1 boarding party cannot delete
# one in a round, little enough that ignoring them for six rounds is a real risk.
#
# ── THE BOARDING PARTY, AND THE KARRAKIN QUESTION ──
#
# **There is no Karrakin Trade Baronies NPC content in any pack this world can load, and none
# in `reference/lancer-data`.** That was checked, not assumed: no `npcc_*`/`npct_*` in
# `lancer-npc-data-v3`, `lancer-core-npcs-v2` or `session-one` carries a KTB faction, and the
# only Karrakin strings anywhere in the NPC data are two lines of *flavor prose*. KTB
# mechanical content lives in the separate Karrakin Trade Baronies supplement, which this
# workspace does not have. So nothing here is a KTB stat block, and nothing was invented.
#
# What we did instead is the move the Core Book itself prescribes (p.283, "BUILDING NPCS"):
# *"[rules text omitted]
# , your NPCs might be called Royal Guards."* The party is fielded from real, unmodified
# core classes, reflavored as a House Yond boarding party — with the two classes the rulebook
# itself ties to Karrak picked deliberately:
#
#   * **Aegis** — Core p.287 gives it Karrakin provenance in print: *"[rules text omitted]
# ."*
#     The closest thing to canonical KTB content that exists in the packs we have.
#   * **Cataphract** — a cataphract is armored shock cavalry, and the Baronies' martial
#     identity in Core p.20226 is *"the ancient Karrakin Cavalry"*. The class's own flavor is
#     squadrons that punch through a static line, which is what a boarding lance does.
#   * **House Yond** is a real minor house named in Core p.22178 (Yond-Aleph Karrakis, Baron
#     of House Yond), and the **Centimane** — "the Hundred Hands" — is the Baronic secret
#     intelligence outfit named in the Ungrateful talent text. The names are sourced, not made
#     up; only the mechanical content had to be substituted.
#
# ── THE HACKER, AND WHY A LL0 PARTY CAN ANSWER IT ──
#
# The hacker is the **Witch** (`npcc_witch`), the core NPC e-war controller, at **Tier 1**:
# 12 HP, 0 Armor, Evasion 10, E-Defense 13, Speed 6, Sensors 15, Systems +3. Three Tech
# features — Tear Down (heat now, more at the start of its next turn), Blind (line of sight to
# adjacent spaces only), Predatory Logic (turn a PC's own weapon on an ally).
#
# A Witch is genuinely dangerous to rookies and that is the point, but "dangerous" and "no
# counterplay" are different things, so here is the arithmetic in both directions.
#
# **What it does to a fresh Everest.** An Everest at LL0 has E-Defense 8 and a heat cap of 6.
# The Witch attacks that at Systems +3, so it needs a 5 or better on a d20 — it lands roughly
# **80%** of its tech attacks. Tear Down at T1 is 1 heat immediately and 4 more at the start
# of the Witch's next turn: **5 of a 6-point cap from one hit.** That is a mech one point of
# heat away from Exposed, every round, and Blind can take a rookie out of a round outright.
#
# **What a LL0 party does back.** Three things, and they are all structural, not GM mercy:
#
#   1. **It is reachable.** A LL0 pilot has GRIT 0, so an Everest attacks at +0 against the
#      Witch's Evasion 10 — a 10 or better on a d20, **55%** — for 1d6 (avg 3.5) with a GMS
#      Assault Rifle. Two mechs Barraging two Mains each is 4 attacks, about **7.7 damage a
#      round**, against 12 HP and no Armor: the hacker dies to roughly a round and a half of
#      focused fire. Killing it is a plan four rookies can actually execute.
#   2. **It cannot outrange them off this board.** The Witch's Sensors 15 beat an Everest's
#      Range 10, which on a big map would mean it plinks from somewhere the party can never
#      answer. So the map is small on purpose: **every cell of the enemy deployment zone is at
#      most 7 spaces from the nearest cradle cell** — comfortably inside an Assault Rifle's
#      Range 10. There is nowhere on this board for the Witch to hide and still be useful, and
#      the proof asserts that bound rather than trusting it.
#   3. **Heat is clearable.** Stabilize is a full action that clears all heat and Exposed. The
#      Witch's own rulebook tactics note says as much — most of its heat lands on its *next*
#      turn, so there is a window. A GM should let the players find that window rather than
#      chaining Tear Down onto the same target every round.
#
# **It is deliberately NOT a Grunt.** A 1-HP Witch would hack just as hard (Grunt changes HP
# and Structure/Stress, not tech bonuses) and evaporate to the first stray shot, which turns
# the encounter's centrepiece into a coin flip. 12 HP is the number that makes "go kill the
# hacker" a two-round plan the party commits to, which is the tactical lesson a first fight
# should teach.
#
# ── THE BALANCE ARITHMETIC — 4 PLAYERS AT LL0 ──
#
# **Tier.** Core p.281: **T1 = LL0-4**, T2 = LL5-8, T3 = LL9-12. LL0 is the *bottom* of the T1
# band, so every hostile here is Tier 1 — and see the "lower half" note below for what that
# position within the band costs.
#
# **Budget.** Core p.283, "BALANCING COMBAT" — a battle of standard difficulty is any
# combination of:
#     * one or two NPCs without templates **per player**
#     * three to four Grunts **per player**
#     * one Elite **per one to two players**
#     * one Ultra **per four players**
#
# That table is the book's ONLY encounter-size formula, and it is stated per *player*, not per
# license level — the only LL-sensitive instruction alongside it is *"These enemies should be
# of an appropriate tier for the PCs."* So the honest method for LL0 is: use the same table,
# at Tier 1, and place the roster deliberately within the band rather than inventing a
# multiplier the book does not have.
#
# Read as a per-unit cost in "player-shares" (a standard fight for N players = N shares):
#     plain NPC   1 player buys 1-2 of them   =>  0.50 - 1.00 shares each
#     Grunt       1 player buys 3-4 of them   =>  0.25 - 0.33 shares each
#     Elite       one per 1-2 players         =>  1.00 - 2.00 shares each
#     Ultra       one per 4 players           =>  4.00        shares each
#
# Four players => a standard fight is **4.00 shares**. Fielded:
#
#     1x Witch     (Yond Centimane)      plain  0.50 - 1.00
#     1x Cataphract(Yond Lance-Captain)  plain  0.50 - 1.00
#     1x Aegis     (Yond House Guard)    plain  0.50 - 1.00
#     3x Assault   (Yond Marines)        Grunt  0.75 - 1.00   (3 x 0.25-0.33)
#                                               -----------
#                                        TOTAL  2.25 - 4.00   (midpoint 3.13)
#
# **So the roster sits in the LOWER half of the standard band — ~3.1 against a nominal 4.0 —
# and never exceeds it at any point in the range.** That placement is the LL0 adjustment, and
# it is deliberate:
#
#   1. **LL0 is the floor of T1's own LL0-4 span.** A Tier-1 encounter is calibrated across
#      four license levels; LL0 pilots are the weakest occupants of that band by a distance —
#      GRIT 0, no license gear, three rank-I talents, a stock Everest. A roster that would be
#      "standard" for LL3 is not standard for LL0.
#   2. **The party is out-ranged and out-paced, which the flat table does not price.** An
#      Everest moves 4 and shoots 10. The Cataphract moves 8; the Witch sees 15. Every one of
#      those gaps is against the players and none of them appears in a per-player headcount.
#   3. **No Elite, no Ultra, and only three Grunts.** Elites act twice a round and carry extra
#      Structure — against 10-HP Everests with GRIT 0 that is a beating with no lesson in it.
#      This roster's single hardest unit is a plain Cataphract.
#
# Two things push the other way and are why the sum is ~3.1 rather than ~2.0: the players get
# **two rigs**, which are 32 cells of obstruction, a pair of extra PC-side activations, and a
# repositionable wall once woken — none of which the budget formula has a line for; and
# **Holdout is survival, not attrition**, so a roster too thin makes the victory condition
# trivial rather than merely easy.
#
# The book says it plainly on the same page — *"There are no rigid guidelines here… [rules text omitted]
# "* — so the honest
# claim is: **a standard-difficulty first fight for 4x LL0, placed at ~3.1 of a nominal 4.0
# shares, with the discount justified by LL0's position at the floor of the tier.**
# To make it easier: cut a Grunt Marine (-0.25 to -0.33), or drop the Witch to Tier 1 Grunt so
# the hacker dies to one hit. To make it harder as the party levels: add Grunts first, then a
# fourth plain NPC (the Sentinel is the natural pick), and only add an Elite past LL4. All are
# one-line edits to `hb_boarding_party` below.
#
# ── THE BOARD, AND THE NUMBERS THAT SHAPE IT ──
#
#     board                    28 x 20
#     cradle deck (the CZ)     x  9..20, y  6..13   <- rect 9,6,12,8  (96 cells)
#     spine lock (PC deploy)   x  1..5,  y  6..13
#     blown bay door (enemy)   x 24..27, y  5..14
#     Rig Alpha  anchor (11,8)   footprint x 11..14, y 8..11
#     Rig Bravo  anchor (16,8)   footprint x 16..19, y 8..11
#
# **The board is small on purpose, and the purpose is Speed 4.** An Everest at LL0 moves 4
# spaces (8 with a Boost, which costs its Quick action). On a big board a LL0 fight is two
# rounds of walking followed by four rounds of fighting, and the Witch spends all six of them
# somewhere nobody can shoot back. So:
#
#   * **Both approaches are four cells.** The spine lock's near edge (x=5) is 4 cells from the
#     cradle's west edge (x=9); the bay door's near edge (x=24) is 4 cells from the cradle's
#     east edge (x=20). One Everest move exactly, from either side — the fight starts on round
#     1 and neither side owns the deck at the start.
#   * **Nothing is out of reach.** The furthest enemy deployment cell is 7 spaces from the
#     nearest cradle cell, inside an Assault Rifle's Range 10. Asserted in the proof.
#
# **One breach, not two.** An earlier draft had a second, flanking deployment zone through the
# starboard racking. On a 28x20 board that lands hostiles two cells from the CZ, and a
# Speed-4 party pinched from two sides at LL0 is not a hard fight, it is an unreadable one.
# Four rookies get **one axis to hold**. (The GM who wants a pincer for a later, higher-level
# run has the whole starboard racking to spawn into.)
#
# **The two rigs turn one room into three lanes.** Parked side by side at x 11..14 and
# x 16..19 across rows 8..11, they leave exactly three ways through the cradle: the north lane
# (y 6..7), the south lane (y 12..13), and the one-cell maintenance gangway between them
# (x=15). That is the defensive geometry the party is being handed, and it is why the rigs
# being *asleep* is still worth something.
#
# **The cradle carries no impassable and no difficult terrain** (`solid: 0`, `difficult: 0` in
# the mapgen config's `cradle` region), for the same two reasons LANDING ZONE's strip does: a
# 4x4 footprint must be placeable anywhere in it, and a defended zone whose movement costs
# depend on where the noise happened to land is a zone nobody can plan around — which matters
# double when the defenders only have 4 movement to spend. The rough going lives in the
# port/starboard cargo racking instead, where it does its job: taxing anyone going around.
#
# ── THE CARGO CONTAINERS ──
#
# Five authored `--object` containers (hard cover, sight-blocking, movement-blocking, Armor 1,
# 10 HP per size point) — RAW's *"the area around the Control Zone should be fortified with
# Size 1-2 hard cover"*, taken literally. They are destructible on purpose: blowing one open
# is how either side buys a new lane, and it costs real actions to do.
#
#     cargo-n1 / cargo-s1   the east mouth's shoulders — the boarders funnel between them
#     cargo-n2 / cargo-s2   the west mouth — the players' fallback cover
#     cargo-mid             plugs the maintenance gangway between the two rigs at x=15
#
# Every one of these cells was checked open against this map's seed. **A different seed wants
# them re-checked** — the proof fails loudly rather than quietly leaving a container unplaced.

# The mapgen config that defines the terrain. Resolved against this file so a caller can source
# it from anywhere.
HB_MAP_CONFIG="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/hangar-bay.mapgen.json"

# The board and its zones, in one place. Every other number in this file is derived from these.
HB_MAP_W=28
HB_MAP_H=20
# The cradle deck — Holdout's single Control Zone.
HB_CZ_X=9
HB_CZ_Y=6
HB_CZ_W=12
HB_CZ_H=8
# The spine lock: the players come in through the ship's own corridor, west. RAW lets them
# deploy into the CZ itself as well — tell them so.
HB_PC_X=1
HB_PC_Y=6
HB_PC_W=5
HB_PC_H=8
# The blown outer bay door, east — the one breach.
HB_BAY_X=24
HB_BAY_Y=5
HB_BAY_W=4
HB_BAY_H=10

# RAW Holdout (Core p.272): 6 rounds, PCs start at 4 points, -1 per enemy in the CZ at the end.
HB_ROUND_LIMIT=6
HB_HOLDOUT_START=4
# The most enemies that may stand on the cradle at the end of round 6 and still leave the PCs
# on a winning score (4 - 3 = 1 >= 1). Derived, never typed twice.
HB_MAX_ENEMIES_HELD=$((HB_HOLDOUT_START - 1))

# Everything in this fight is Tier 1 — LL0 sits at the FLOOR of T1's LL0-4 band (Core p.281).
HB_TIER=1

# What a LL0 pilot brings, used by the proof to check the board against the party rather than
# against a vibe: a GMS Assault Rifle reaches 10 spaces, and a stock Everest moves 4.
HB_LL0_WEAPON_RANGE=10
HB_LL0_SPEED=4

# The rigs: the same class, ids, names and tier LANDING ZONE fields.
HB_RIG_CLASS="npcc_terraforming_rig"
HB_RIG_A_X=11
HB_RIG_A_Y=8
HB_RIG_B_X=16
HB_RIG_B_Y=8

# The four-cell approach both sides walk (see the header). Derived from the zone rects so a
# board edit can't leave the claim behind.
HB_BAY_TO_CZ=$((HB_BAY_X - (HB_CZ_X + HB_CZ_W - 1)))
HB_PC_TO_CZ=$((HB_CZ_X - (HB_PC_X + HB_PC_W - 1)))

# Build the terrain, author the Holdout sitrep, park the two rigs (Shut Down, PC-side, handed
# to slot `$2`) and drop the cargo containers. Requires `lvtt` on PATH, the session-one pack
# staged into the world, and the encounter room reachable (the harnesses handle all three).
#
# `stage_hangar_bay <encounter-id> <player-slot-id>`
stage_hangar_bay() {
  local enc="$1" slot="$2"

  echo "### terrain: generate the hangar deck from cli/maps/hangar-bay.mapgen.json"
  echo "###   one batch (resize_grid + apply_terrain_map) => the whole board is ONE undo step."
  lvtt encounter terrain generate --config "$HB_MAP_CONFIG" --encounter "$enc"

  echo
  echo "### objective: HOLDOUT (Core p.272, 6 rounds). The cradle deck is authored EXPLICITLY"
  echo "###   and listed FIRST — \`holdoutStatus\` reads \`sitrep.zones[0]\`, not 'the control-kind"
  echo "###   zone', so the ordering here is load-bearing, not cosmetic."
  lvtt encounter sitrep set holdout \
    --round-limit "$HB_ROUND_LIMIT" \
    --map-w "$HB_MAP_W" --map-h "$HB_MAP_H" \
    --zone "cradle:${HB_CZ_X},${HB_CZ_Y},${HB_CZ_W},${HB_CZ_H}:control" \
    --zone "spine-lock:${HB_PC_X},${HB_PC_Y},${HB_PC_W},${HB_PC_H}:deploy_pc" \
    --zone "bay-door:${HB_BAY_X},${HB_BAY_Y},${HB_BAY_W},${HB_BAY_H}:deploy_enemy" \
    --encounter "$enc" >/dev/null

  echo
  echo "### the two rigs, deck-clamped side by side at Tier $HB_TIER — they are what turns a 12x8"
  echo "###   room into a north lane, a south lane and a one-cell gangway."
  lvtt encounter add --npc "$HB_RIG_CLASS" --tier "$HB_TIER" --name "Rig Alpha" --combatant-id rig-a --encounter "$enc" >/dev/null
  lvtt encounter add --npc "$HB_RIG_CLASS" --tier "$HB_TIER" --name "Rig Bravo" --combatant-id rig-b --encounter "$enc" >/dev/null
  lvtt encounter place --combatant rig-a --to "${HB_RIG_A_X},${HB_RIG_A_Y}" --encounter "$enc" >/dev/null
  lvtt encounter place --combatant rig-b --to "${HB_RIG_B_X},${HB_RIG_B_Y}" --encounter "$enc" >/dev/null

  echo
  echo "### hand both rigs to the players (\`$slot\`). REQUIRED, not a flourish: \`spawnNpc\` stamps"
  echo "###   allegiance \"npc\" on every NPC spawn, so a rig comes out of the box GM-owned and"
  echo "###   HOSTILE. They are the party's cargo — control and side move together here."
  lvtt encounter set-controller rig-a --slot "$slot" --side pc --encounter "$enc" >/dev/null
  lvtt encounter set-controller rig-b --slot "$slot" --side pc --encounter "$enc" >/dev/null

  echo
  echo "### reactors cold. \`Shut Down\` is the engine's own composite status and it is HARD-"
  echo "###   enforced: a Shut Down rig can neither move nor act (RAW p.78). Booting one is a"
  echo "###   FULL action (Core p.72) — the only action it may still take."
  lvtt encounter shutdown rig-a --encounter "$enc" >/dev/null
  lvtt encounter shutdown rig-b --encounter "$enc" >/dev/null

  echo
  echo "### the cargo containers — RAW's \"fortified with Size 1-2 hard cover\" around the CZ,"
  echo "###   taken literally. Hard cover, sight-blocking, destructible."
  hb_container cargo-n1  2 21  6 "$enc"
  hb_container cargo-s1  2 21 12 "$enc"
  hb_container cargo-n2  2  7  6 "$enc"
  hb_container cargo-s2  2  7 12 "$enc"
  hb_container cargo-mid 1 15 10 "$enc"
}

# One cargo container: a destructible hard-cover, sight- and movement-blocking object.
# `hb_container <id> <size> <x> <y> <enc>`
hb_container() {
  local id="$1" size="$2" x="$3" y="$4" enc="$5"
  lvtt encounter add --object "Cargo Container" --size "$size" --armor 1 \
    --blocks-movement --blocks-sight --cover hard \
    --combatant-id "$id" --encounter "$enc" >/dev/null
  lvtt encounter place --combatant "$id" --to "${x},${y}" --encounter "$enc" >/dev/null
}

# The classes the boarding party needs. They come from the GM's own NPC packs in the world
# folder, NOT from anything in this repo, which is why the callers check they resolve before
# spawning anything instead of failing halfway through a staged encounter.
HB_PARTY_CLASSES="npcc_cataphract npcc_witch npcc_aegis npcc_assault"
HB_PARTY_TEMPLATES="npct_grunt"

# Whether every class and template the boarding party needs resolves in the world this CLI is
# pointed at. Answers 0/1 rather than exiting, so the caller decides whether a missing pack is
# fatal. (`npc-info` resolves classes; a template ref is checked by listing it as applicable.)
hb_party_available() {
  local class
  for class in $HB_PARTY_CLASSES; do
    lvtt encounter npc-info "$class" >/dev/null 2>&1 || return 1
  done
  local tpl
  for tpl in $HB_PARTY_TEMPLATES; do
    lvtt encounter npc-info npcc_assault 2>/dev/null | grep -q "$tpl" || return 1
  done
  return 0
}

# Spawn and place the House Yond boarding party — the balanced roster the header's arithmetic
# is about, at Tier 1. **Unlike LANDING ZONE's `lz_opening_wave` this is not an opening wave to
# be topped up round after round: it is the whole fight's opposition, and adding to it changes
# the balance sum.** The dials to turn are documented in the header.
#
# `hb_boarding_party <encounter-id>`
hb_boarding_party() {
  local enc="$1"

  # The lance-captain: plain Cataphract (deliberately NOT an Elite — see the header). Speed 8,
  # 15 HP, Ram Cannon, Trample. The one boarder that reaches the cradle on round 1, and the
  # hardest single thing on the board.
  hb_boarder yond-lance  npcc_cataphract "Yond Lance-Captain" 24  9 "$enc"
  # The hacker. Named "Yond Centimane" and not "Centimane Cutout" for a boring but real
  # reason: the map renderer draws a token's initials, and the deck already carries five
  # "Cargo Container"s — a GM should never have to squint to find the Witch.
  hb_boarder centimane   npcc_witch      "Yond Centimane"     26  9 "$enc"
  # The Karrakin-canonical class (Core p.287). Speed 3 and Armor 2 — it deploys forward, holds
  # the mouth it arrives at, and never catches anybody.
  hb_boarder yond-guard  npcc_aegis      "Yond House Guard"   24  6 "$enc"
  # Three House Marines: Grunt Assaults, 1 HP each (Chaff). They die to any hit that lands,
  # which is what makes a horde safe to point at rookies.
  hb_boarder yond-marine-1 npcc_assault  "Yond Marine I"      25  6 "$enc" --template npct_grunt
  hb_boarder yond-marine-2 npcc_assault  "Yond Marine II"     25 12 "$enc" --template npct_grunt
  hb_boarder yond-marine-3 npcc_assault  "Yond Marine III"    24 12 "$enc" --template npct_grunt
}

# One boarder: spawn at this encounter's tier and place it on its deploy cell. Trailing args are
# passed through to `add` (this is how the `--template` refs get in).
# `hb_boarder <id> <class> <name> <x> <y> <enc> [extra add args...]`
hb_boarder() {
  local id="$1" class="$2" name="$3" x="$4" y="$5" enc="$6"
  shift 6
  lvtt encounter add --npc "$class" --tier "$HB_TIER" --name "$name" --combatant-id "$id" \
    "$@" --encounter "$enc" >/dev/null
  lvtt encounter place --combatant "$id" --to "${x},${y}" --encounter "$enc" >/dev/null
}
