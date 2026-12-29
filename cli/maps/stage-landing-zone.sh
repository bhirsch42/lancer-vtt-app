#!/usr/bin/env bash
#
# stage-landing-zone.sh — put the LANDING ZONE encounter into a world you are already using.
#
#   cli/maps/stage-landing-zone.sh [--world <dir>] [--encounter <id>] [--slot <id>] [--no-wave] [--force]
#
# Defaults: `--world <repo-root>/world` (the dev-server default), `--encounter landing-zone`,
# `--slot pilots`.
#
# ── WHY THIS IS NOT IN cli/seeds/ ──
#
# It was, briefly, and that was a bug worth naming. `cli/seeds/_seed-harness.sh`'s `seed_up`
# opens by **deleting the target world folder** — correct for `rich.sh`/`minimal.sh`, whose
# job is to scaffold a world from scratch, and catastrophic here. A developer with a live dev
# world (other encounters, a roster, purchased NPC packs staged in `<world>/packs/`) who ran
# a "seed" that only meant to add ONE encounter would have lost all of it, with no prompt.
#
# So this script uses `stage_up` instead: same boot, same CLI env, **no `rm` anywhere in the
# path**. It also refuses rather than overwrites in two places — an existing encounter of the
# same id (unless `--force`) and a world with no GM slot — because a staging tool that
# silently replaces things is just the destructive version with extra steps.
#
# ── STOP THE DEV SERVER FIRST ──
#
# This boots its own backend against the world folder. Two servers writing one world will
# interleave their writes. If `bun run dev` is up, stop it before running this.
#
# ── WHAT IT ADDS ──
#
#   * `packs/session-one` (built + staged into <world>/packs + <world>/sidecars, idempotent) —
#     the rig's class and the turn-start clause that arms its blade.
#   * the encounter itself: terrain, the `clear` objective, both rigs handed to the players,
#     three hauler wrecks. See `landing-zone.setup.sh` for what all of that is and why.
#   * an opening wave of four hostiles, unless `--no-wave`. These come from a GM-supplied NPC
#     pack already in the world (`npcc_assault`/`npcc_sniper`/`npcc_berserker`) — this repo
#     ships no such content, so the script CHECKS they resolve before it spawns anything and
#     stops with a named error if they don't, rather than leaving a half-populated encounter.
#
# It does NOT add the players' own mechs — those are per-table roster entries. Add them with
# `lvtt encounter add --pilot <id> --mech 0 --encounter <id>` once the encounter exists.
set -euo pipefail

WORLD_ARG=""
ENC="landing-zone"
SLOT="pilots"
WITH_WAVE=1
FORCE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --world)     WORLD_ARG="$2"; shift 2 ;;
    --encounter) ENC="$2"; shift 2 ;;
    --slot)      SLOT="$2"; shift 2 ;;
    --no-wave)   WITH_WAVE=0; shift ;;
    --force)     FORCE=1; shift ;;
    -h|--help)   sed -n '2,40p' "$0"; exit 0 ;;
    *) echo "!!! unknown argument: $1" >&2; exit 2 ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PACK_DIR="$(cd "$SCRIPT_DIR/../../packs/session-one" && pwd)"

echo "### build packs/session-one (the rig's class + the sidecar clause that arms its blade)"
bun run "$PACK_DIR/scripts/build-lcp.ts"
# Pre-boot, additive, idempotent — packs and sidecars are read once, at boot.
stage_content_hook() {
  "$PACK_DIR/scripts/stage-into-world.sh" "$1" | sed 's/^/###   /'
}

source "$SCRIPT_DIR/../seeds/_seed-harness.sh"
source "$SCRIPT_DIR/landing-zone.setup.sh"

# Refuse to clobber an existing encounter — checked on the FILE, before booting anything, so
# a mistyped --encounter costs nothing. `--force` is the escape hatch, and it is loud.
WORLD_PATH="$(_resolve_world "$WORLD_ARG")"
if [ -f "$WORLD_PATH/encounters/$ENC.json" ] && [ "$FORCE" -eq 0 ]; then
  echo "!!! $WORLD_PATH/encounters/$ENC.json already exists." >&2
  echo "!!! Staging into it would layer a second board onto the first. Pick another id with" >&2
  echo "!!! --encounter <id>, or pass --force to stage on top of it anyway." >&2
  exit 1
fi

stage_up "$WORLD_ARG"
echo

echo "### the slots this world already has:"
lvtt game ls
# Only define the rig-crew slot if it isn't there — this world's existing slots are not ours
# to redefine.
if lvtt game ls --json | grep -q "\"id\":\"$SLOT\""; then
  echo "### reusing existing slot \"$SLOT\" for the rig crews"
else
  echo "### defining slot \"$SLOT\" for the rig crews"
  lvtt game define-slot --name "Rig Crews" --slot-id "$SLOT"
fi
echo

# Check the wave's classes BEFORE staging anything, so a world without an NPC pack fails
# clean instead of leaving a rigged-but-unopposed encounter behind.
if [ "$WITH_WAVE" -eq 1 ] && ! lz_wave_available; then
  echo "!!! the opening wave needs an NPC pack providing: $LZ_WAVE_CLASSES" >&2
  echo "!!! None resolved in $WORLD_PATH/packs. This repo ships no NPC content — drop your" >&2
  echo "!!! NPC .lcp in there, or re-run with --no-wave to stage the board unopposed." >&2
  exit 1
fi

stage_landing_zone "$ENC" "$SLOT"

if [ "$WITH_WAVE" -eq 1 ]; then
  echo
  echo "### the opening wave — two Assaults, a Sniper and a Berserker, split north/south"
  lz_opening_wave "$ENC"
else
  echo
  echo "### --no-wave: the board is staged unopposed. Spawn hostiles into wave-north/wave-south."
fi
echo

echo "### the staged encounter:"
lvtt encounter sitrep status --encounter "$ENC"
lvtt encounter ls --encounter "$ENC"
PREVIEW="$WORLD_PATH/$ENC.png"
lvtt encounter render --encounter "$ENC" --out "$PREVIEW"
echo

echo "### done — \"$ENC\" staged into $WORLD_PATH. Nothing else in that world was touched."
echo "###"
echo "### At the table: each rig moves 5, Boosts, moves 5 — ten cells of grading a round, and"
echo "### three rounds exactly if nothing goes wrong. Boosting costs the Quick action, so a"
echo "### grading rig never shoots; the crews have to keep both blades pointed east while the"
echo "### wave closes. Keep spawning hostiles into the wave bands until the ground is flat."
echo "###"
echo "### Add your players' mechs:  lvtt encounter add --pilot <id> --mech 0 --encounter $ENC"
echo "### Preview: $PREVIEW"
echo "### Boot it with:  bun run dev"
