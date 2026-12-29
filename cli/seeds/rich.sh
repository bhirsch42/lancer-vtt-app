#!/usr/bin/env bash
#
# rich.sh — the FULL "ready to play" world seed.
#
# Produces a world that drops you straight into a live game:
#   - one GM, and TWO player slots: Alice and Bob;
#   - each player owns a CONFIGURED pilot + mech — levelled, HASE-allocated, an Everest
#     frame selected, and a weapon equipped (Alice's pilot is owned by `alice`, Bob's by
#     `bob`, so each player controls their own mech);
#   - an encounter, "Skirmish", with BOTH player mechs AND two real NPCs (an Assault and
#     an Ace, spawned from the GM's purchased pack) already deployed AND placed on the map
#     (PCs along the south edge, NPCs along the north — a board you can fight on); and
#   - combat already underway — the fight is ACTIVATED, with Alice's mech mid-turn.
#
# Pilot ownership is the load-bearing bit: a combatant's `controllerSlotId` is frozen at
# spawn from its source pilot's `owner` (`packages/rules/src/encounter/spawn.ts`), so
# making each pilot owned by its player slot is what makes each player control their own
# mech. The CLI authenticates as the GM, who may create a pilot owned by anyone.
#
# "Already activated" constructs the CURRENT activation shape — a fresh fight opens on the
# PC side (RAW R5), and `activate-unit` starts a two-phase turn, binding the A5 budget into
# the `turn` discriminated union (`{ phase: "acting"; actor; budget }`). We drive it through
# the normal `lvtt encounter activate-unit` path, so the union is built correctly by the
# authority — no hand-rolled state.
#
# Run it:  cli/seeds/rich.sh                 # seeds <repo-root>/world (dev default)
#          cli/seeds/rich.sh /path/to/world  # …or a named world dir
#
# It boots a throwaway seeding server, builds the world, and stops the server on exit —
# the WORLD FOLDER SURVIVES (that's the deliverable).
set -euo pipefail

# Stage the GM's NPC pack into <world>/packs/ BEFORE boot, so the server serves it to
# clients on join AND the `--npc` spawn path can resolve the classes. (The harness runs
# this with $SEED_WORLD in scope, pre-boot — packs are validated once at boot.)
# Path is relative to cli/ (the harness cd's there), matching the cli/scripts/ smoke scripts.
# The core-rulebook sidecar overlay is staged beside it (as `deployables.sh` does): without it
# every overlay-driven behavior in the seeded world silently never fires.
NPC_PACK="../packages/compendium/test/fixtures/lancer-npc-data-v3.lcp"
CORE_SIDECAR="../packs/core-rulebook/sidecar"
seed_content_hook() {
  local world="$1"
  mkdir -p "$world/packs" "$world/sidecars"
  cp "$NPC_PACK" "$world/packs/"
  cp -R "$CORE_SIDECAR" "$world/sidecars/core-rulebook"
}

source "$(dirname "$0")/_seed-harness.sh"
seed_up "${1:-}"
echo

PACKS="$SEED_WORLD/packs"     # where the harness staged the GM's NPC .lcp
ENC="skirmish"

echo "### the GM slot the harness bootstrapped:"
lvtt game ls
echo

echo "### 1. define two player slots: Alice and Bob"
lvtt game define-slot --name "Alice" --slot-id alice
lvtt game define-slot --name "Bob"   --slot-id bob
echo

echo "### 2. Alice's configured pilot + mech (owned by 'alice')"
A_PILOT=$(lvtt roster create-pilot --callsign "Reaper" --name "Jane Doe" --owner alice --json | jget pilotId)
lvtt roster set-level --pilot "$A_PILOT" --level 2 >/dev/null
lvtt roster set-skill --pilot "$A_PILOT" --skill hull --value 2 >/dev/null
lvtt roster set-skill --pilot "$A_PILOT" --skill agi  --value 1 >/dev/null
A_MECH_JSON=$(lvtt roster create-mech --pilot "$A_PILOT" --name "Big Steve" --json)
A_MECH=$(echo "$A_MECH_JSON" | jget mechId)
A_LOADOUT=$(echo "$A_MECH_JSON" | jget loadoutId)
lvtt roster select-frame --pilot "$A_PILOT" --mech "$A_MECH" --frame mf_standard_pattern_i_everest >/dev/null
lvtt roster equip --pilot "$A_PILOT" --mech "$A_MECH" --loadout "$A_LOADOUT" --mount 0 --slot 0 --weapon mw_pistol >/dev/null
echo "Alice's pilot $A_PILOT ready (Everest + pistol)"
echo

echo "### 3. Bob's configured pilot + mech (owned by 'bob')"
B_PILOT=$(lvtt roster create-pilot --callsign "Hammer" --name "John Roe" --owner bob --json | jget pilotId)
lvtt roster set-level --pilot "$B_PILOT" --level 2 >/dev/null
lvtt roster set-skill --pilot "$B_PILOT" --skill hull --value 1 >/dev/null
lvtt roster set-skill --pilot "$B_PILOT" --skill sys  --value 2 >/dev/null
B_MECH_JSON=$(lvtt roster create-mech --pilot "$B_PILOT" --name "Old Faithful" --json)
B_MECH=$(echo "$B_MECH_JSON" | jget mechId)
B_LOADOUT=$(echo "$B_MECH_JSON" | jget loadoutId)
lvtt roster select-frame --pilot "$B_PILOT" --mech "$B_MECH" --frame mf_standard_pattern_i_everest >/dev/null
lvtt roster equip --pilot "$B_PILOT" --mech "$B_MECH" --loadout "$B_LOADOUT" --mount 2 --slot 0 --weapon mw_heavy_machine_gun >/dev/null
echo "Bob's pilot $B_PILOT ready (Everest + heavy machine gun)"
echo

echo "### 4. deploy the encounter '$ENC' — both player mechs + two real NPCs"
# Player mechs (controllerSlotId derives from each pilot's owner → alice / bob → PC side).
lvtt encounter add --pilot "$A_PILOT" --mech 0 --name "Reaper"    --combatant-id alice-mech --encounter "$ENC"
lvtt encounter add --pilot "$B_PILOT" --mech 0 --name "Hammer"    --combatant-id bob-mech   --encounter "$ENC"
# NPCs from the GM's pack (NPC side). They arrive ARMED — base_features froze at spawn.
lvtt encounter add --npc assault --tier 1 --packs "$PACKS" --name "Assault Trooper" --combatant-id npc-assault --encounter "$ENC"
lvtt encounter add --npc ace     --tier 1 --packs "$PACKS" --name "Ace"             --combatant-id npc-ace     --encounter "$ENC"
echo

echo "### 5. set the board — place every unit on the map (GM authoring, force-apply)."
# A fresh encounter is a 17×17 2d-square grid (the 2·mapRadius+1 default, coords 0–16).
# `place` is the GM force-apply relocation (decisions/0028): footprint-aware but exempt
# from the Speed/turn budget `move` enforces — exactly right for pre-combat setup. PCs
# line the south edge, NPCs the north, four cells apart so size-2 footprints never clash.
lvtt encounter place --combatant alice-mech  --to 6,11 --encounter "$ENC"
lvtt encounter place --combatant bob-mech    --to 10,11 --encounter "$ENC"
lvtt encounter place --combatant npc-assault --to 6,5  --encounter "$ENC"
lvtt encounter place --combatant npc-ace     --to 10,5 --encounter "$ENC"
echo

echo "### 6. start the fight — a fresh encounter opens on the PC side (RAW R5);"
echo "###    activate Alice's mech so the world loads with combat already underway."
lvtt encounter activate-unit alice-mech --encounter "$ENC"
echo

echo "### the seeded encounter (read back over ws — Alice's mech mid-turn):"
lvtt encounter show --encounter "$ENC"
echo

echo "### done. Rich world seeded at: $SEED_WORLD"
echo "### GM + Alice + Bob; each player owns a configured Everest. Encounter '$ENC' has"
echo "### both mechs + an Assault + an Ace deployed AND placed on the map, combat"
echo "### activated (Alice mid-turn)."
echo "### Boot it with:  bun run dev   (LVTT_WORLD unset uses the <repo-root>/world default)"
