#!/usr/bin/env bash
#
# rich-live.sh — the LIVE-SERVER sibling of rich.sh (live-world-reset Phase 3).
#
# Where `rich.sh` scaffolds a fresh world from an EMPTY filesystem (via
# `_seed-harness.sh`: `rm -rf` the world dir, boot a throwaway seeding server,
# build, stop the server), this script rebuilds the SAME rich world against a
# server that is ALREADY RUNNING — no `rm -rf`, no server restart. It issues
# `lvtt game reset-world` (the wipe-in-place verb, live-world-reset Phase 2)
# against the live server as the GM, then re-runs the same build steps `rich.sh`
# uses. Use it to re-scaffold `bun run dev`'s world WHILE a browser is connected
# and watching — the whole point is that connected clients live-update through
# the wipe and rebuild without a manual refresh (see cli/seeds/README.md).
#
# `reset_world` preserves the GM slot(s), the game name/password, and loaded
# packs (`decisions/0073`, live-world-reset tracker) — so this script does NOT
# stage a pack: it expects the target server was ALREADY booted from a world
# that has the GM's NPC pack at `<world>/packs/` (e.g. a prior `rich.sh` /
# `bun run seed` run, or any world that already loaded one). If the pack is
# missing this script fails loudly at the NPC-spawn step rather than silently
# skipping content — run `bun run seed` (or `rich.sh`) once first to stage it,
# or `bun run dev` against a world dir that already has `packs/`.
#
# Run it:
#   cli/seeds/rich-live.sh                                  # targets ws://localhost:3001, packs at <repo-root>/world/packs
#   cli/seeds/rich-live.sh /path/to/world                   # …packs resolved from <that dir>/packs instead
#   LVTT_SERVER=ws://localhost:4000 cli/seeds/rich-live.sh   # target a different running server
set -euo pipefail

# Capture the caller's cwd BEFORE cd'ing into cli/, so a relative world-dir arg
# (only used to LOCATE the already-staged packs/ dir — never written to) resolves
# against where the developer ran the script from, matching `_seed-harness.sh`.
_INVOKE_CWD="$PWD"

cd "$(dirname "$0")/.."   # cli/seeds/ -> cli/

lvtt() { bun run src/index.ts "$@"; }
# Tiny top-level JSON field extractor (avoids a jq dependency).
jget() { bun -e 'const o=JSON.parse(await Bun.stdin.text()); process.stdout.write(String(o[process.argv[1]] ?? ""))' "$1"; }

export LVTT_SERVER="${LVTT_SERVER:-ws://localhost:3001}"
export LVTT_URL="${LVTT_URL:-${LVTT_SERVER}/ws/encounter}"
export LVTT_HOST_KEY="${LVTT_HOST_KEY:-gm}"

case "${1:-}" in
  "") WORLD="$(cd .. && pwd)/world" ;;          # no arg -> <repo-root>/world (the dev default)
  /*) WORLD="$1" ;;                              # absolute -> as-is
  *)  WORLD="$_INVOKE_CWD/$1" ;;                 # relative -> caller's cwd, not cli/
esac
PACKS="$WORLD/packs"
ENC="skirmish"

echo "### live-seeding against a RUNNING server: $LVTT_SERVER  (packs expected at $PACKS)"
if [ ! -d "$PACKS" ] || [ -z "$(ls -A "$PACKS" 2>/dev/null || true)" ]; then
  echo "!!! $PACKS is missing or empty — a live reset never re-stages packs (it preserves" >&2
  echo "!!! whatever is already loaded). Boot the target server from a world that already" >&2
  echo "!!! has the GM's NPC pack (e.g. run 'bun run seed' / rich.sh once first)." >&2
  exit 1
fi
echo

echo "### 0. wipe the live world in place — reset_world (undoable with: lvtt game undo)"
lvtt game reset-world
echo

echo "### the GM slot (preserved through the reset):"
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
lvtt encounter add --pilot "$A_PILOT" --mech 0 --name "Reaper"    --combatant-id alice-mech --encounter "$ENC"
lvtt encounter add --pilot "$B_PILOT" --mech 0 --name "Hammer"    --combatant-id bob-mech   --encounter "$ENC"
lvtt encounter add --npc assault --tier 1 --packs "$PACKS" --name "Assault Trooper" --combatant-id npc-assault --encounter "$ENC"
lvtt encounter add --npc ace     --tier 1 --packs "$PACKS" --name "Ace"             --combatant-id npc-ace     --encounter "$ENC"
echo

echo "### 5. set the board — place every unit on the map (GM authoring, force-apply)."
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

echo "### done. Live world reset + rebuilt against $LVTT_SERVER — the server was never"
echo "### restarted, and any connected browser should have live-updated through the wipe"
echo "### (roster_change/game_change) and the rebuild (each command's own broadcast)."
