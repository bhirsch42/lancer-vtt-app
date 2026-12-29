#!/usr/bin/env bash
#
# minimal.sh — the BARE-MINIMUM world seed.
#
# Produces the smallest world anyone can log into: one GM and one player, "Alice",
# with NOTHING configured — no pilots, no mechs, no encounter. It's the empty table:
# the GM is in, Alice has a slot to join on, and every surface is blank, ready to be
# built up by hand (in the app or via `lvtt`). Use this when you want to exercise the
# from-scratch onboarding (＋ New pilot, guided by FORGE) against a clean world.
#
# The GM slot is bootstrapped pre-boot by the harness; Alice's player slot is defined
# over the ws against the running server (the normal `lvtt game define-slot` path).
#
# Run it:  cli/seeds/minimal.sh                 # seeds <repo-root>/world (dev default)
#          cli/seeds/minimal.sh /path/to/world  # …or a named world dir
#
# It boots a throwaway seeding server, builds the world, and stops the server on exit —
# the WORLD FOLDER SURVIVES (that's the deliverable).
set -euo pipefail

source "$(dirname "$0")/_seed-harness.sh"
seed_up "${1:-}"
echo

echo "### the GM slot the harness bootstrapped:"
lvtt game ls
echo

echo "### define one player slot, 'Alice' (role player, no configuration)"
lvtt game define-slot --name "Alice" --slot-id alice
echo

echo "### the seeded table (read back over ws from the server):"
lvtt game show
echo

echo "### done. Minimal world seeded at: $SEED_WORLD"
echo "### One GM + one unconfigured player (Alice). No pilots, mechs, or encounters."
echo "### Boot it with:  bun run dev   (LVTT_WORLD unset uses the <repo-root>/world default)"
