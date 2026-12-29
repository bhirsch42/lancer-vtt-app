#!/usr/bin/env bash
#
# landing-zone.setup.sh — **the one definition of the LANDING ZONE encounter**, sourced by
# both the durable stager (`cli/maps/stage-landing-zone.sh`, which leaves a world folder to play
# in) and the proof (`cli/proofs/landing-zone.test.ts`, which drives it against a throwaway
# server and checks the three-round claim). Sourcing one definition is the point: a proof
# that passes against a *different* board than the one the developer will sit down to is
# not a proof of anything.
#
# ── THE ENCOUNTER, AND THE ARITHMETIC THAT SIZES IT ──
#
# Two Size-4 terraforming rigs grade a dropship landing strip flat while hostiles pour in.
# The strip is **34x8** cells; each rig owns a 4-row lane and starts anchored at the strip's
# western edge:
#
#     rig-a  anchor (5, 9)   footprint x 5..8,  y 9..12    (lane north)
#     rig-b  anchor (5,13)   footprint x 5..8,  y 13..16   (lane south)
#     LZ     x 5..38, y 9..16
#
# A rig is Speed 5, and Boost is a Quick action worth another 5, so **an optimally-driven
# rig advances exactly 10 cells per round** and its 4-wide blade clears the band it travels.
# Three rounds of that carries an anchor from x=5 to x=35, whose footprint's trailing edge
# is x=38 — the strip's last column, exactly. Two rigs, two lanes, no overlap, no slack:
#
#     round 1:  anchor  5 -> 15   sweeps x  5..18
#     round 2:  anchor 15 -> 25   sweeps x 15..28
#     round 3:  anchor 25 -> 35   sweeps x 25..38   <- the strip's far edge
#
# **Why three rounds is a floor and not an estimate.** The strip's far column is 30 anchor-
# steps from the staging line and a rig cannot travel more than 10 steps in a round, so no
# rig's blade can reach it before round 3 — by distance alone, independent of what route
# anyone drives. And it is a floor with *no* slack: every one of those 30 steps has to go
# into forward progress, which means both rigs must Boost every single round. A Boost is
# the Quick action, so **a grading rig cannot shoot** — the players' whole problem is that
# their bulldozers are defenceless for three straight rounds, and any movement spent
# dodging is a movement that costs them a fourth.
#
# ── TWO DELIBERATE ABSENCES INSIDE THE STRIP, AND WHY ──
#
# The `lz` region in `landing-zone.mapgen.json` sets `solid: 0` and `difficult: 0`. Both are
# load-bearing, and neither is squeamishness about clutter — the strip is ~90% covered
# ground, which is plenty to clear:
#
#   * **No impassable terrain.** A rig passes *through* solid terrain but may not STOP on
#     it, and the gate is `footprintEndpointFits` over the whole 4x4 destination. One
#     boulder anywhere in the strip would make a 16-cell block of destinations illegal, and
#     the round it spoiled would depend on the seed.
#   * **No difficult terrain.** Movement cost is charged on the *anchor* cell only
#     (`footprintEnterCost` -> `moveCost(to)`), and a Terraforming rig is explicitly NOT
#     exempt from it. Difficult ground in the strip would therefore mean the rigs' reach
#     depends on which cells the noise happened to drop on two specific rows — and worse,
#     that stepping one row off the lane to dodge it is *cheaper* than plowing through,
#     which turns a bulldozer into a pathfinding puzzle and leaves gaps in the swept band.
#     The rough going lives in the north/south approach regions instead, where it does what
#     it should: slow the hostiles down.
#
# ── THE OBSTACLES ARE PLACED IN THE GAPS BETWEEN STOPPING POINTS ──
#
# An optimally-driven rig's footprint occupies x 10..13, 15..18, 20..23, 25..28, 30..33 and
# 35..38 at some point as a *stopping* position, and it may not stop on an occupied cell.
# The wrecks below sit at x=14, 24 and 34 — columns the rigs drive straight through and
# never stop in. That is a real constraint, not a decoration: a wreck parked at x=16 would
# quietly cost a round by forcing a shorter first move.
#
# ── WHAT THIS DELIBERATELY DOES NOT SHIP ──
#
# **No sitrep objective link.** `SitrepConfig.objectiveId` names one combatant, and losing
# it is an instant NPC win (`clearStatus`). With two rigs that is the wrong shape: losing
# one should slip the clock, not end the fight, and singling out either rig as the fragile
# one would be arbitrary. So the loss arm stays unarmed — losing both rigs makes the strip
# unclearable, which the GM will see without the engine announcing it.
#
# **No wave MACHINERY.** Ruling 6 of `projects/terraformer-encounter.md`: waves are endless
# until the ground is flat, and the GM spawns them by hand — nothing here automates that.
# `lz_opening_wave` below places the FIRST four hostiles so the map is playable out of the
# box; every wave after it is the GM's dial, and the `deploy_enemy` zones mark where they
# come in from.

# The mapgen config that defines the terrain. Resolved against this file so a caller can
# source it from anywhere.
LZ_MAP_CONFIG="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/landing-zone.mapgen.json"

# The board and the strip, in one place. Every other number in this file is derived.
LZ_MAP_W=44
LZ_MAP_H=26
LZ_X=5
LZ_Y=9
LZ_W=34
LZ_H=8
# A rig's per-round reach: Speed 5, plus 5 more from a Boost.
LZ_RIG_SPEED=5
LZ_RIG_REACH=10

# The two lanes' anchor rows, and the anchor x after each round of optimal driving.
LZ_LANE_N=$LZ_Y                      # 9
LZ_LANE_S=$((LZ_Y + 4))              # 13
LZ_STOP_1=$((LZ_X + LZ_RIG_REACH))   # 15
LZ_STOP_2=$((LZ_X + LZ_RIG_REACH * 2))
LZ_STOP_3=$((LZ_X + LZ_RIG_REACH * 3))

# The rig NPC class from `packs/session-one`.
LZ_RIG_CLASS="npcc_terraforming_rig"

# Build the terrain, author the zones, place the rigs and wrecks, and hand the rigs to the
# player slot `$2`. Requires `lvtt` on PATH, the session-one pack staged into the world, and
# the encounter room reachable (the harnesses handle all three).
#
# `stage_landing_zone <encounter-id> <player-slot-id>`
stage_landing_zone() {
  local enc="$1" slot="$2"

  echo "### terrain: generate the board from cli/maps/landing-zone.mapgen.json"
  echo "###   one batch (resize_grid + apply_terrain_map) => the whole board is ONE undo step."
  lvtt encounter terrain generate --config "$LZ_MAP_CONFIG" --encounter "$enc"

  echo
  echo "### objective: the 'clear' sitrep, with the landing strip authored EXPLICITLY."
  echo "###   \`seedSitrep\` would centre a map/3-sized zone here; the strip's extent IS the"
  echo "###   design, so it is stated rather than defaulted."
  lvtt encounter sitrep set clear \
    --map-w "$LZ_MAP_W" --map-h "$LZ_MAP_H" \
    --zone "lz:${LZ_X},${LZ_Y},${LZ_W},${LZ_H}" \
    --zone "deploy-pc:0,${LZ_Y},${LZ_X},${LZ_H}:deploy_pc" \
    --zone "wave-north:0,0,${LZ_MAP_W},3:deploy_enemy" \
    --zone "wave-south:0,$((LZ_MAP_H - 3)),${LZ_MAP_W},3:deploy_enemy" \
    --encounter "$enc" >/dev/null

  echo
  echo "### the two rigs, staged on the strip's western edge in stacked 4-row lanes"
  lvtt encounter add --npc "$LZ_RIG_CLASS" --tier 1 --name "Rig Alpha" --combatant-id rig-a --encounter "$enc" >/dev/null
  lvtt encounter add --npc "$LZ_RIG_CLASS" --tier 1 --name "Rig Bravo" --combatant-id rig-b --encounter "$enc" >/dev/null
  lvtt encounter place --combatant rig-a --to "${LZ_X},${LZ_LANE_N}" --encounter "$enc" >/dev/null
  lvtt encounter place --combatant rig-b --to "${LZ_X},${LZ_LANE_S}" --encounter "$enc" >/dev/null

  echo
  echo "### hand both rigs to the players (\`$slot\`). This is a REQUIRED setup step, not a"
  echo "###   flourish: \`spawnNpc\` stamps allegiance \"npc\" on every NPC spawn, so a rig comes"
  echo "###   out of the box GM-owned and HOSTILE. The encounter's whole premise is that the"
  echo "###   players drive the bulldozers, so control and side move together here."
  lvtt encounter set-controller rig-a --slot "$slot" --side pc --encounter "$enc" >/dev/null
  lvtt encounter set-controller rig-b --slot "$slot" --side pc --encounter "$enc" >/dev/null

  echo
  echo "### three wrecked haulers in the strip — at x=14/24/34, the columns the rigs drive"
  echo "###   THROUGH but never stop in (see this file's header). The sweep runs them over."
  lvtt encounter add --object "Hauler Wreck" --size 1 --combatant-id wreck-1 --encounter "$enc" >/dev/null
  lvtt encounter add --object "Hauler Wreck" --size 1 --combatant-id wreck-2 --encounter "$enc" >/dev/null
  lvtt encounter add --object "Hauler Wreck" --size 1 --combatant-id wreck-3 --encounter "$enc" >/dev/null
  lvtt encounter set-hp --combatant wreck-1 --hp 5 --encounter "$enc" >/dev/null
  lvtt encounter set-hp --combatant wreck-2 --hp 5 --encounter "$enc" >/dev/null
  lvtt encounter set-hp --combatant wreck-3 --hp 5 --encounter "$enc" >/dev/null
  lvtt encounter place --combatant wreck-1 --to "14,$((LZ_LANE_N + 1))" --encounter "$enc" >/dev/null
  lvtt encounter place --combatant wreck-2 --to "24,$((LZ_LANE_S + 1))" --encounter "$enc" >/dev/null
  lvtt encounter place --combatant wreck-3 --to "34,$((LZ_LANE_N + 2))" --encounter "$enc" >/dev/null
}

# The four NPC classes the opening wave spawns — the same cast the developer's existing
# `terraformer-lz` encounter fields, so the two encounters are balanced against each other
# rather than against two different guesses. They come from a GM-supplied NPC pack in the
# world folder, NOT from anything in this repo, which is why `lz_opening_wave` checks they
# resolve before spawning anything instead of failing halfway through a staged encounter.
LZ_WAVE_CLASSES="npcc_assault npcc_sniper npcc_berserker"

# Whether the opening wave's NPC classes resolve in the world this CLI is pointed at.
# Answers 0/1 rather than exiting, so the caller decides whether a missing pack is fatal.
lz_wave_available() {
  local class
  for class in $LZ_WAVE_CLASSES; do
    lvtt encounter npc-info "$class" >/dev/null 2>&1 || return 1
  done
  return 0
}

# Place the opening wave into `$1`: two Assaults, a Sniper and a Berserker, split across the
# north and south `deploy_enemy` bands so neither rig lane is the safe one. Their cells are
# checked open on this map's seed; a different seed wants them re-checked.
#
# The Sniper goes north with sight down the length of the strip and the Berserker south-east,
# where the rigs' round-2 and round-3 positions are — the two rounds when both blades are
# committed and neither has a Quick action left to answer with.
lz_opening_wave() {
  local enc="$1"
  lvtt encounter add --npc npcc_assault   --tier 1 --name "Assault Alpha" --combatant-id wave-assault-a --encounter "$enc" >/dev/null
  lvtt encounter add --npc npcc_sniper    --tier 1 --name "Sniper"        --combatant-id wave-sniper    --encounter "$enc" >/dev/null
  lvtt encounter add --npc npcc_assault   --tier 1 --name "Assault Bravo" --combatant-id wave-assault-b --encounter "$enc" >/dev/null
  lvtt encounter add --npc npcc_berserker --tier 1 --name "Berserker"     --combatant-id wave-berserker --encounter "$enc" >/dev/null
  lvtt encounter place --combatant wave-assault-a --to "14,1"  --encounter "$enc" >/dev/null
  lvtt encounter place --combatant wave-sniper    --to "30,1"  --encounter "$enc" >/dev/null
  lvtt encounter place --combatant wave-assault-b --to "18,24" --encounter "$enc" >/dev/null
  lvtt encounter place --combatant wave-berserker --to "34,24" --encounter "$enc" >/dev/null
}

# Drive one rig through one optimal round: the full Speed-5 move, a Boost, then a second
# Speed-5 move — 10 cells of forward grading, which is the whole per-round budget.
# `lz_optimal_round <enc> <rig-id> <lane-row> <target-x>`
lz_optimal_round() {
  local enc="$1" rig="$2" row="$3" target="$4"
  local midpoint=$((target - LZ_RIG_SPEED))
  lvtt encounter activate-unit "$rig" --encounter "$enc" >/dev/null
  lvtt encounter move --combatant "$rig" --to "${midpoint},${row}" --encounter "$enc" >/dev/null
  lvtt encounter boost "$rig" --encounter "$enc" >/dev/null
  lvtt encounter move --combatant "$rig" --to "${target},${row}" --encounter "$enc" >/dev/null
  lvtt encounter end-turn --combatant "$rig" --encounter "$enc" >/dev/null
}
