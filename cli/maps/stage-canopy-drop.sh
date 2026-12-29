#!/usr/bin/env bash
#
# stage-canopy-drop.sh — put the CANOPY DROP encounter into a world you are already using.
#
#   cli/maps/stage-canopy-drop.sh [--world <dir>] [--encounter <id>] [--slot <id>]
#                                 [--tier 1|2|3] [--mutation <slot>=<featureId>]... [--no-pack]
#                                 [--no-rig] [--force]
#
# **Built for four players at LL0.** The board is scaled to a stock Everest (Speed 4) and the
# roster is Tier 1. Read `canopy-drop.setup.sh`'s header before running it at any other license
# level — the arithmetic is there and it does not scale by feel.
#
# Defaults: `--world <repo-root>/world` (the dev-server default), `--encounter canopy-drop`,
# `--slot pilots`, `--tier 1`.
#
# ── THIS IS THE SCRIPT THAT FIELDS THE MONSTROSITY ──
#
# Until this existed, no `cli/maps/*.setup.sh` spawned `npcc_monstrosity`, so the twelve
# authored Monstrosity mutations in `packs/core-rulebook/sidecar` could be validated and
# entry-tested but never met in a seeded encounter. This stages a world where six of them are
# on the board and firing. **If you are here to review those entries by eye**, run this, boot
# the world, and watch the clauses run instead of reading them.
#
# ── WHY THIS IS NOT IN cli/seeds/ ──
#
# Same reason `stage-hangar-bay.sh` and `stage-landing-zone.sh` aren't: `cli/seeds/
# _seed-harness.sh`'s `seed_up` opens by **deleting the target world folder**, which is correct
# for a scaffold-from-scratch seed and catastrophic for a tool whose whole job is to add ONE
# encounter to a world that already has a roster, other encounters and purchased packs in it.
# This script uses `stage_up` instead: same boot, same CLI env, **no `rm` anywhere in the
# path**. It also refuses rather than overwrites an existing encounter of the same id (unless
# `--force`), because a staging tool that silently replaces things is just the destructive
# version with extra steps.
#
# ── STOP THE DEV SERVER FIRST ──
#
# This boots its own backend against the world folder. Two servers writing one world will
# interleave their writes. If `bun run dev` is up, stop it before running this.
#
# ── WHAT IT ADDS ──
#
#   * `packs/session-one` (built + staged into <world>/packs + <world>/sidecars, idempotent) —
#     Rocket's terraforming-rig class.
#   * `packages/compendium/test/fixtures/lancer-npc-data-v3.lcp` → `<world>/packs/` — the NPC
#     pack `npcc_monstrosity` and all fourteen of its features live in, i.e. the bytes a GM
#     downloads, not a synthetic.
#   * `packs/core-rulebook/sidecar` → `<world>/sidecars/core-rulebook/` — the engine-logic
#     overlay the twelve Monstrosity entries live in. **Staged explicitly, not left to
#     auto-sync:** `backend/src/world/sidecarAutoSync.ts` refreshes this pack on boot ONLY when
#     `LVTT_WORLD` is unset (i.e. the default `<repo-root>/world`), so a world staged anywhere
#     else would boot with no Monstrosity overlay at all and the mutations would be inert with
#     nothing saying so.
#
#     Both of those are staged by ONE call to `world_seed_core_rulebook_sidecar`
#     (`cli/scripts/_world-harness.sh`) — the bash twin of the proofs' `stageCoreRulebookSidecar` (`cli/proofs/harness.ts`), and the only
#     sanctioned route (`cli/src/proofSidecarStaging.pin.test.ts`). The pack and the sidecar are
#     one unit: the overlay's `npcf_*` entries key on ids that live only in that `.lcp`, and a
#     sidecar staged without it loads with those entries unresolvable.
#   * the encounter: the 40x26 forest, the RAW Gauntlet objective, four Size-3 great trunks,
#     three Size-2 buttress roots, and Rocket at 27/40 HP handed to the players. See
#     `canopy-drop.setup.sh` for what every number is and why.
#   * the pack — 6 Tier-1 Monstrosities, each carrying exactly one optional mutation — unless
#     `--no-pack`.
#
# It does NOT add the players' own mechs — those are per-table roster entries. Add them with
# `lvtt encounter add --pilot <id> --mech 0 --encounter <id>` once the encounter exists, and
# place them in the `drop-site` zone.
#
# ── --mutation ──
#
# `--mutation <slot>=<featureId>` swaps one creature's optional mutation. Slots: `hunter`,
# `stalker`, `old`, `runner1`, `runner2`, `runner3`. The twelve legal feature ids are the
# `npcf_*_monstrosity` optional mutations on Core p.325 — an id the class does not offer
# hard-fails at spawn, so a typo costs nothing. Example:
#
#   cli/maps/stage-canopy-drop.sh --mutation old=npcf_tempered_hide_monstrosity
#
set -euo pipefail

WORLD_ARG=""
ENC="canopy-drop"
SLOT="pilots"
WITH_PACK=1
WITH_RIG=1
FORCE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --world)     WORLD_ARG="$2"; shift 2 ;;
    --encounter) ENC="$2"; shift 2 ;;
    --slot)      SLOT="$2"; shift 2 ;;
    --tier)      export CD_TIER="$2"; shift 2 ;;
    --no-pack)   WITH_PACK=0; shift ;;
    --no-rig)    WITH_RIG=0; shift ;;
    --force)     FORCE=1; shift ;;
    --mutation)
      case "${2%%=*}" in
        hunter)  export CD_MUT_HUNTER="${2#*=}" ;;
        stalker) export CD_MUT_STALKER="${2#*=}" ;;
        old)     export CD_MUT_OLD="${2#*=}" ;;
        runner1) export CD_MUT_RUNNER_1="${2#*=}" ;;
        runner2) export CD_MUT_RUNNER_2="${2#*=}" ;;
        runner3) export CD_MUT_RUNNER_3="${2#*=}" ;;
        *) echo "!!! --mutation: unknown slot \"${2%%=*}\" (hunter|stalker|old|runner1|runner2|runner3)" >&2; exit 2 ;;
      esac
      shift 2 ;;
    -h|--help)   sed -n '2,78p' "$0"; exit 0 ;;
    *) echo "!!! unknown argument: $1" >&2; exit 2 ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
SESSION_ONE="$REPO_ROOT/packs/session-one"
NPC_LCP="$REPO_ROOT/packages/compendium/test/fixtures/lancer-npc-data-v3.lcp"
WORLD_HARNESS="$REPO_ROOT/cli/scripts/_world-harness.sh"

[ -f "$NPC_LCP" ] || { echo "!!! missing NPC pack fixture: $NPC_LCP" >&2; exit 1; }

# Stage `packs/core-rulebook/sidecar` AND the NPC `.lcp` its `npcf_*` entries resolve against,
# through the one sanctioned helper. This script never `cp`s the sidecar itself: a hand-rolled
# copy can stage the overlay without the pack and nothing shouts (see the helper's header, and
# `cli/src/proofSidecarStaging.pin.test.ts`, which fails the build on any such copy).
#
# It runs in a SUBSHELL instead of sourcing `_world-harness.sh` into this script, and that is
# load-bearing, not tidiness. That harness arms `trap world_down EXIT`, and `world_down` is
# `rm -rf "$LVTT_WORLD"` — which by the time this script exits is the developer's DURABLE world
# folder (`stage_up` exports it). Sourcing it here would leave that `rm -rf` one trap-ordering
# mistake away, inside the one script whose entire premise is that there is no `rm` anywhere in
# its path. In the child the harness's own `LVTT_WORLD=""` initialiser makes its trap a no-op,
# and nothing it defines, exports or `cd`s into reaches this shell.
stage_core_sidecar() {
  bash -c 'source "$1"; world_seed_core_rulebook_sidecar "$2"' _ "$WORLD_HARNESS" "$1"
}

if [ "$WITH_RIG" -eq 1 ]; then
  echo "### build packs/session-one (Rocket's terraforming-rig class)"
  bun run "$SESSION_ONE/scripts/build-lcp.ts"
fi

# Pre-boot, additive, idempotent — packs and sidecars are read once, at boot.
stage_content_hook() {
  local world="$1"
  if [ "$WITH_RIG" -eq 1 ]; then
    "$SESSION_ONE/scripts/stage-into-world.sh" "$world" | sed 's/^/###   /'
  fi
  stage_core_sidecar "$world"
  echo "###   staged $world/packs/$(basename "$NPC_LCP")"
  echo "###   staged $world/sidecars/core-rulebook/ ($(find "$world/sidecars/core-rulebook/overlay" -name '*.json' | wc -l | tr -d ' ') overlay file(s))"
}

source "$SCRIPT_DIR/../seeds/_seed-harness.sh"
source "$SCRIPT_DIR/canopy-drop.setup.sh"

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
  echo "### reusing existing slot \"$SLOT\" for the drop crew"
else
  echo "### defining slot \"$SLOT\" for the drop crew"
  lvtt game define-slot --name "Pilots" --slot-id "$SLOT"
fi
echo

# Check the content BEFORE staging anything, so a world whose packs didn't load fails clean
# instead of leaving a forest with nothing in it.
if ! cd_pack_available; then
  echo "!!! $CD_MONSTROSITY_CLASS or the $CD_GRUNT_TEMPLATE template did not resolve in" >&2
  echo "!!! $WORLD_PATH/packs after staging $(basename "$NPC_LCP"). That means the pack did not" >&2
  echo "!!! load at boot — check /tmp/lvtt-seed-backend.log." >&2
  exit 1
fi

echo "### sidecar entries this world actually loaded (the Monstrosity overlay lives here):"
lvtt world sidecars
echo

stage_canopy_drop "$ENC" "$SLOT"

if [ "$WITH_PACK" -eq 1 ]; then
  echo
  echo "### the pack — 6 Monstrosities at Tier $CD_TIER, one optional mutation each (Core p.324's"
  echo "###   DEADLIEST GAME: optionalClassMin/Max is 1, so one apiece is the RAW count)"
  cd_pack "$ENC"
else
  echo
  echo "### --no-pack: the forest is staged empty. Spawn hostiles into the den zone."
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
echo "### Built for FOUR PLAYERS AT LL0 — Tier-$CD_TIER opposition on a board scaled to a stock Everest."
echo "###"
echo "### At the table: GAUNTLET, $CD_ROUND_LIMIT rounds (Core p.271). At the end of round $CD_ROUND_LIMIT the PCs win"
echo "### iff there are more of them inside the shelf than the WEIGHTED enemy count there"
echo "### (grunts are 1/4 each). With everything alive and on the shelf that is 5 vs 3.75 — so"
echo "### the players are paid for ARRIVING, not for clearing the board, and a Monstrosity they"
echo "### pull back down the trail is worth nothing at the bell."
echo "###"
echo "### The crossing is $CD_CROSSING cells. An Everest walks $CD_LL0_SPEED, $CD_LL0_BOOSTED boosted; Rocket walks 5, 10 boosted."
echo "###"
echo "### THE MUTATIONS, AND THE HALVES THAT ARE YOURS (full detail in canopy-drop.setup.sh):"
echo "###   canopy-hunter  $CD_MUT_HUNTER"
echo "###   root-stalker   $CD_MUT_STALKER"
echo "###   old-growth     $CD_MUT_OLD"
echo "###   outrunner-1    $CD_MUT_RUNNER_1"
echo "###   outrunner-2    $CD_MUT_RUNNER_2"
echo "###   outrunner-3    $CD_MUT_RUNNER_3"
echo "###"
echo "### * WINGED is automatic at turn start and airborne for the WHOLE turn (RAW is an"
echo "###   election; this is not). Land it by hand with the BARE id, not a composite:"
echo "###     lvtt encounter activate canopy-hunter npcf_winged_monstrosity --encounter $ENC"
echo "### * NATURAL CAMOUFLAGE is a GM TOGGLE — the engine cannot see terrain adjacency. Fire"
echo "###   the bare id to turn it on, and again on a LATER turn to turn it off (once/turn):"
echo "###     lvtt encounter activate root-stalker npcf_natural_camouflage_monstrosity --encounter $ENC"
echo "###   Its soft-cover-as-hard-cover half is ALWAYS ON and is not gated by that toggle."
echo "### * REGENERATOR heals +1/4 max HP at its turn end AND ITS RAW SUPPRESSION IS MISSING:"
echo "###   energy damage this round should cancel the heal, nothing checks, and the advisory"
echo "###   that would say so is dark. Undo it by hand."
echo "### * SPINED ripostes automatically before mitigation — an absorbed melee hit still costs."
echo "### * SWIFT is fully automatic (free Boost 1/round) even though its bar row says otherwise."
echo "### * GRASPING CLAWS' \"Boost and take reactions while grappling\" half is yours by hand."
echo "###"
echo "### Add your players' mechs:  lvtt encounter add --pilot <id> --mech 0 --encounter $ENC"
echo "### RAW Gauntlet has the GM deploy FIRST — the pack is already in the den, so the players"
echo "### pick their drop cells knowing what is out there. Drop site is"
echo "### x ${CD_PC_X}..$((CD_PC_X + CD_PC_W - 1)), y ${CD_PC_Y}..$((CD_PC_Y + CD_PC_H - 1)); the shelf is x ${CD_CZ_X}..$((CD_CZ_X + CD_CZ_W - 1)), y ${CD_CZ_Y}..$((CD_CZ_Y + CD_CZ_H - 1))."
echo "### Preview: $PREVIEW"
echo "### Boot it with:  bun run dev"
