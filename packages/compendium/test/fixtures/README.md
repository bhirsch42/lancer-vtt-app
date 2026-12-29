# NPC pack fixtures

Some tests, `cli/seeds/rich.sh` and a few e2e flows spawn NPCs from Massif Press's core NPC pack. It is paid content that comes with the [Lancer core book](https://massif-press.itch.io/corebook-pdf), so it isn't in this repo and `*.lcp` is git-ignored.

If you own the book, download "Core NPC Data for COMP/CON" from your itch.io library and save both versions here:

- `lancer-npc-data-v3.lcp` (the v3+ file)
- `lancer-core-npcs-v2.lcp` (the older file)

Without them, `bun run test` skips the test files listed in `scripts/npc-pack-tests.txt`. Everything player-facing works without the pack.
