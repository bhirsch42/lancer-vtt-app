#!/usr/bin/env bash
#
# stage-hangar-bay.sh — put the HANGAR BAY 3 encounter into a world you are already using.
#
#   cli/maps/stage-hangar-bay.sh [--world <dir>] [--encounter <id>] [--slot <id>] [--no-party] [--force]
#
# **Built for four players at LL0.** The board is scaled to a stock Everest (Speed 4, Range 10)
# and the roster is Tier 1. Read `hangar-bay.setup.sh`'s header before running it at any other
# license level — the arithmetic is there and it does not scale by feel.
#
# Defaults: `--world <repo-root>/world` (the dev-server default), `--encounter hangar-bay`,
# `--slot pilots`.
#
# ── WHY THIS IS NOT IN cli/seeds/ ──
#
# Same reason `stage-landing-zone.sh` isn't: `cli/seeds/_seed-harness.sh`'s `seed_up` opens by
# **deleting the target world folder**, which is correct for a scaffold-from-scratch seed and
# catastrophic for a tool whose whole job is to add ONE encounter to a world that already has
# a roster, other encounters and purchased NPC packs in it. This script uses `stage_up`
# instead: same boot, same CLI env, **no `rm` anywhere in the path**. It also refuses rather
# than overwrites — an existing encounter of the same id (unless `--force`), and a world whose
# packs don't provide the boarding party — because a staging tool that silently replaces
# things is just the destructive version with extra steps.
#
# ── STOP THE DEV SERVER FIRST ──
#
# This boots its own backend against the world folder. Two servers writing one world will
# interleave their writes. If `bun run dev` is up, stop it before running this.
#
# ── WHAT IT ADDS ──
#
#   * `packs/session-one` (built + staged into <world>/packs + <world>/sidecars, idempotent) —
#     the terraforming rig's class.
#   * the encounter: the 28x20 hangar deck, the RAW Holdout objective, both rigs parked
#     Shut Down and handed to the players, five destructible cargo containers. See
#     `hangar-bay.setup.sh` for what every number is and why.
#   * the House Yond boarding party — 6 Tier-1 hostiles — unless `--no-party`. These come from
#     a GM-supplied NPC pack already in the world (`npcc_cataphract`/`npcc_witch`/
#     `npcc_aegis`/`npcc_assault` plus the `npct_grunt` template); this repo ships no such
#     content, so the script CHECKS they resolve before it spawns anything and stops with a
#     named error if they don't, rather than leaving a half-populated encounter behind.
#
# It does NOT add the players' own mechs — those are per-table roster entries. Add them with
# `lvtt encounter add --pilot <id> --mech 0 --encounter <id>` once the encounter exists, and
# place them in the `spine-lock` zone (x 1..6, y 9..18).
set -euo pipefail

WORLD_ARG=""
ENC="hangar-bay"
SLOT="pilots"
WITH_PARTY=1
FORCE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --world)     WORLD_ARG="$2"; shift 2 ;;
    --encounter) ENC="$2"; shift 2 ;;
    --slot)      SLOT="$2"; shift 2 ;;
    --no-party)  WITH_PARTY=0; shift ;;
    --force)     FORCE=1; shift ;;
    -h|--help)   sed -n '2,45p' "$0"; exit 0 ;;
    *) echo "!!! unknown argument: $1" >&2; exit 2 ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PACK_DIR="$(cd "$SCRIPT_DIR/../../packs/session-one" && pwd)"

echo "### build packs/session-one (the terraforming rig's class)"
bun run "$PACK_DIR/scripts/build-lcp.ts"
# Pre-boot, additive, idempotent — packs and sidecars are read once, at boot.
stage_content_hook() {
  "$PACK_DIR/scripts/stage-into-world.sh" "$1" | sed 's/^/###   /'
}

source "$SCRIPT_DIR/../seeds/_seed-harness.sh"
source "$SCRIPT_DIR/hangar-bay.setup.sh"

# Refuse to clobber an existing encounter — checked on the FILE, before booting anything, so a
# mistyped --encounter costs nothing. `--force` is the escape hatch, and it is loud.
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
# Only define the slot if it isn't there — this world's existing slots are not ours to redefine.
if lvtt game ls --json | grep -q "\"id\":\"$SLOT\""; then
  echo "### reusing existing slot \"$SLOT\" for the rig crews"
else
  echo "### defining slot \"$SLOT\" for the rig crews"
  lvtt game define-slot --name "Pilots" --slot-id "$SLOT"
fi
echo

# Check the boarding party's content BEFORE staging anything, so a world without an NPC pack
# fails clean instead of leaving a defended-but-unopposed hangar behind.
if [ "$WITH_PARTY" -eq 1 ] && ! hb_party_available; then
  echo "!!! the boarding party needs an NPC pack providing the classes: $HB_PARTY_CLASSES" >&2
  echo "!!! and the templates: $HB_PARTY_TEMPLATES" >&2
  echo "!!! None resolved in $WORLD_PATH/packs. This repo ships no NPC content — drop your" >&2
  echo "!!! NPC .lcp in there, or re-run with --no-party to stage the hangar unopposed." >&2
  exit 1
fi

stage_hangar_bay "$ENC" "$SLOT"

if [ "$WITH_PARTY" -eq 1 ]; then
  echo
  echo "### the House Yond boarding party — 6 hostiles at Tier $HB_TIER, all through the one breach"
  hb_boarding_party "$ENC"
else
  echo
  echo "### --no-party: the hangar is staged unopposed. Spawn hostiles into the bay-door zone."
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
echo "### Built for FOUR PLAYERS AT LL0 — Tier-1 opposition on a board scaled to a stock Everest."
echo "###"
echo "### At the table: HOLDOUT, $HB_ROUND_LIMIT rounds (Core p.272). The players start on 4 points and"
echo "### lose one per boarder standing on the cradle deck when the round limit hits — so they"
echo "### win by keeping at most $HB_MAX_ENEMIES_HELD of them on the deck, not by clearing the board. A boarder"
echo "### killed ON the cradle still counts; keep them off the line or push them back over it."
echo "###"
echo "### The two rigs are stowed cargo: PC-side, deck-clamped, reactors cold. Shut Down is"
echo "### hard-enforced (no moving, no acting). Booting one is a FULL action and buys a Speed-5"
echo "### mobile wall with no weapons at all — a cover play, never a damage play."
echo "###"
echo "### Add your players' mechs:  lvtt encounter add --pilot <id> --mech 0 --encounter $ENC"
echo "### RAW has the PCs deploy FIRST, into the allied zone OR THE CONTROL ZONE ITSELF — tell"
echo "### them so; at Speed 4 that choice is most of their opening move. Spine lock is"
echo "### x ${HB_PC_X}..$((HB_PC_X + HB_PC_W - 1)), y ${HB_PC_Y}..$((HB_PC_Y + HB_PC_H - 1)); the cradle deck is x ${HB_CZ_X}..$((HB_CZ_X + HB_CZ_W - 1)), y ${HB_CZ_Y}..$((HB_CZ_Y + HB_CZ_H - 1))."
echo "### Preview: $PREVIEW"
echo "### Boot it with:  bun run dev"
