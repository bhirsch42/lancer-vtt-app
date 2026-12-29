#!/usr/bin/env bash
#
# deployables.sh — a world seeded to exercise the LL0 GMS **deployables** end to end,
# in the browser, by hand.
#
# The load-bearing difference from `rich.sh`: this seed stages the repo's
# `packs/core-rulebook/sidecar/` into `<world>/sidecars/core-rulebook/` BEFORE boot. The
# four deployables' authored bodies (Jericho deploy/recall, Smoke/HEX throw, turret deploy)
# live ONLY in that sidecar overlay — without it BOTH halves degrade: the server has no
# body to resolve, and the browser derives a granted row's `resolvable` against a bare
# `SEED_OVERLAY`, so every deploy/throw row renders as the advisory "GM adjudicates" static
# row instead of a real fire button (`ll0-deployables-wire-up`, `decisions/0115`; the
# browser reads the same sidecars back over `GET /api/world/sidecars`).
#
# Two loadouts, split by SP (an Everest carries 6, each of these systems is 2):
#   - Alice "Reaper"  — Pattern-A Jericho Deployable Cover + Pattern-A Smoke Charges (4 SP),
#     a pistol on Main and a heavy melee weapon on Heavy (so a deployed cover section can be
#     smashed back down through the ordinary Skirmish path).
#   - Bob "Hammer"    — Pattern-B HEX Charges + Turret Drones (4 SP), a heavy machine gun.
#     Bob's pilot also carries a **Thermite Charge** (pilot gear) — the gear-derived mine
#     deploy, whose profile freezes server-side off the compendium item.
#
# The board geometry is chosen to suit two constraints that are NOT up to the player:
#   - Jericho's two cover sections are PLAYER-DIRECTED (`RequestActivate.sites`,
#     `jericho-directed-placement` D8 — the old auto-placer, `findDeployChain`, is deleted).
#     This seed deploys Alice's Jericho cover itself via `--site` at the (+1,0)/(+1,+1) pair
#     relative to her mech, due EAST of her — the SAME two cells the retired auto-placer used
#     to pick, so section 1 still lands squarely on the center-to-center line to her NPC (a
#     deployed section `blocksSight`, so the line cuts). Each PC's NPC sits due EAST of it for
#     exactly that reason. **The browser gesture for arming/clicking a directed deploy is still
#     Phase 2's task 2.5** — the row classifies `targeting: "sites"` and renders non-fireable in
#     the browser until then (`jericho-directed-placement` 1.7), so a human testing THIS seed
#     by hand deploys the turret/Jericho from the CLI (as this script does for Jericho) and
#     exercises Smoke/HEX (still `"cell"` targeting, live in the browser today) by hand.
#   - Smoke/HEX are Range 5 to the thrown cell, inclusive — 6 rejects. Each NPC sits at
#     exactly 5, the boundary, so a throw onto its own cell is legal and its Blast 2 covers it.
#
# Run it:  cli/seeds/deployables.sh                 # seeds <repo-root>/world (dev default)
#          cli/seeds/deployables.sh /path/to/world  # …or a named world dir
#
# It boots a throwaway seeding server, builds the world, and stops the server on exit —
# the WORLD FOLDER SURVIVES (that's the deliverable). Then: `bun run dev`.
set -euo pipefail

NPC_PACK="../packages/compendium/test/fixtures/lancer-npc-data-v3.lcp"
CORE_SIDECAR="../packs/core-rulebook/sidecar"

# Pre-boot world content. Packs AND sidecars are read once at boot, so both must be on
# disk before the seeding server starts.
seed_content_hook() {
  local world="$1"
  mkdir -p "$world/packs" "$world/sidecars"
  cp "$NPC_PACK" "$world/packs/"
  # <world>/sidecars/<name>/{manifest.json,overlay/*.json} — the layout fsStore.readSidecars reads.
  cp -R "$CORE_SIDECAR" "$world/sidecars/core-rulebook"
}

source "$(dirname "$0")/_seed-harness.sh"
seed_up "${1:-}"
echo

PACKS="$SEED_WORLD/packs"
ENC="deployables"

JERICHO="ms_pattern_a_jericho_deployable_cover"
SMOKE="ms_pattern_a_smoke_charges"
HEX="ms_pattern_b_hex_charges"
TURRETS="ms_turret_drones"

echo "### 1. two player slots: Alice and Bob"
lvtt game define-slot --name "Alice" --slot-id alice
lvtt game define-slot --name "Bob"   --slot-id bob
echo

echo "### 2. Alice's mech — Jericho cover + Smoke Charges (4 of 6 SP), pistol + heavy melee"
A_PILOT=$(lvtt roster create-pilot --callsign "Reaper" --name "Jane Doe" --owner alice --json | jget pilotId)
lvtt roster set-level --pilot "$A_PILOT" --level 2 >/dev/null
lvtt roster set-skill --pilot "$A_PILOT" --skill hull --value 2 >/dev/null
lvtt roster set-skill --pilot "$A_PILOT" --skill sys  --value 2 >/dev/null
A_MECH_JSON=$(lvtt roster create-mech --pilot "$A_PILOT" --name "Bulwark" --json)
A_MECH=$(echo "$A_MECH_JSON" | jget mechId)
A_LOADOUT=$(echo "$A_MECH_JSON" | jget loadoutId)
lvtt roster select-frame --pilot "$A_PILOT" --mech "$A_MECH" --frame mf_standard_pattern_i_everest >/dev/null
lvtt roster equip --pilot "$A_PILOT" --mech "$A_MECH" --loadout "$A_LOADOUT" --mount 0 --slot 0 --weapon mw_pistol >/dev/null
lvtt roster equip --pilot "$A_PILOT" --mech "$A_MECH" --loadout "$A_LOADOUT" --mount 2 --slot 0 --weapon mw_heavy_melee_weapon >/dev/null
lvtt roster equip-system --pilot "$A_PILOT" --mech "$A_MECH" --loadout "$A_LOADOUT" --system "$JERICHO" >/dev/null
lvtt roster equip-system --pilot "$A_PILOT" --mech "$A_MECH" --loadout "$A_LOADOUT" --system "$SMOKE"   >/dev/null
echo "Alice's pilot $A_PILOT ready (Everest + Jericho + Smoke Charges)"
echo

echo "### 3. Bob's mech — HEX Charges + Turret Drones (4 of 6 SP), heavy machine gun;"
echo "###    his PILOT carries a Thermite Charge (the gear-derived mine deploy)"
B_PILOT=$(lvtt roster create-pilot --callsign "Hammer" --name "John Roe" --owner bob --json | jget pilotId)
lvtt roster set-level --pilot "$B_PILOT" --level 2 >/dev/null
lvtt roster set-skill --pilot "$B_PILOT" --skill hull --value 1 >/dev/null
lvtt roster set-skill --pilot "$B_PILOT" --skill sys  --value 2 >/dev/null
B_MECH_JSON=$(lvtt roster create-mech --pilot "$B_PILOT" --name "Minelayer" --json)
B_MECH=$(echo "$B_MECH_JSON" | jget mechId)
B_LOADOUT=$(echo "$B_MECH_JSON" | jget loadoutId)
lvtt roster select-frame --pilot "$B_PILOT" --mech "$B_MECH" --frame mf_standard_pattern_i_everest >/dev/null
lvtt roster equip --pilot "$B_PILOT" --mech "$B_MECH" --loadout "$B_LOADOUT" --mount 2 --slot 0 --weapon mw_heavy_machine_gun >/dev/null
lvtt roster equip-system --pilot "$B_PILOT" --mech "$B_MECH" --loadout "$B_LOADOUT" --system "$HEX"     >/dev/null
lvtt roster equip-system --pilot "$B_PILOT" --mech "$B_MECH" --loadout "$B_LOADOUT" --system "$TURRETS" >/dev/null
lvtt roster add-gear --pilot "$B_PILOT" --gear pg_thermite_charge >/dev/null
echo "Bob's pilot $B_PILOT ready (Everest + HEX Charges + Turret Drones + Thermite Charge)"
echo

echo "### 4. deploy the encounter '$ENC' — both player mechs + two NPCs to aim at"
lvtt encounter add --pilot "$A_PILOT" --mech 0 --name "Reaper" --combatant-id alice-mech --encounter "$ENC"
lvtt encounter add --pilot "$B_PILOT" --mech 0 --name "Hammer" --combatant-id bob-mech   --encounter "$ENC"
lvtt encounter add --npc assault --tier 1 --packs "$PACKS" --name "Assault Trooper" --combatant-id npc-assault --encounter "$ENC"
lvtt encounter add --npc ace     --tier 1 --packs "$PACKS" --name "Ace"             --combatant-id npc-ace     --encounter "$ENC"
echo

echo "### 5. set the board (17x17, coords 0-16): each PC on the west side with its NPC"
echo "###    exactly 5 due EAST — Alice's directed Jericho section (deployed below) lands"
echo "###    between them, and 5 is the inclusive Range-5 boundary for a Smoke/HEX throw"
echo "###    onto the NPC's cell."
lvtt encounter place --combatant alice-mech  --to 4,7   --encounter "$ENC"
lvtt encounter place --combatant npc-assault --to 9,7   --encounter "$ENC"
lvtt encounter place --combatant bob-mech    --to 4,12  --encounter "$ENC"
lvtt encounter place --combatant npc-ace     --to 9,12  --encounter "$ENC"
echo

echo "### 6. start the fight, Alice mid-turn (a fresh encounter opens PC-side, RAW R5)"
lvtt encounter activate-unit alice-mech --encounter "$ENC"
echo

echo "### 7. Alice deploys her Jericho cover — player-directed via --site (jericho-directed-"
echo "###    placement D8): (5,7) and (5,8), the (+1,0)/(+1,+1) pair relative to her mech at"
echo "###    (4,7), so section 1 lands on the center-to-center line to the assault trooper."
lvtt encounter activate alice-mech "$JERICHO" --site 5,7 --site 5,8 --encounter "$ENC"
echo

echo "### the seeded encounter (read back over ws):"
lvtt encounter show --encounter "$ENC"
echo

echo "### done. Deployables world seeded at: $SEED_WORLD (Alice's Jericho cover already deployed)"
echo "### Boot it with:  bun run dev    (then open COMBAT.app -> encounter '$ENC')"
echo "### Smoke/HEX (\"cell\" targeting) are fireable from the browser today; the turret drone"
echo "### (\"sites\" targeting, D8) is CLI-only until Phase 2's task 2.5 — see turret-attack.test.ts."
