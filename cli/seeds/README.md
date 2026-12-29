# World seeds

Scripts that build a **durable, ready-to-play world folder**, driving the real `lvtt` CLI over the ws. There are two families, for two different situations:

- **Harness seeds** (`minimal.sh`, `rich.sh`) scaffold **from an empty filesystem**: they `rm -rf` the target world dir, boot their OWN throwaway seeding server against it, build the world up, stop that server, and leave the world on disk for `bun run dev` to boot fresh. Use these when there's no server running yet, or you want a completely clean slate.
- **The live seed** (`rich-live.sh`) rebuilds the SAME rich world **against a server that is ALREADY RUNNING** — no `rm -rf`, no server restart. It issues `lvtt game reset-world` (the wipe-in-place verb, live-world-reset Phase 2/3) against the live server as the GM, then re-runs the same build steps `rich.sh` uses. Use this when a dev server (and possibly a connected browser) is already up and you want to reset+reseed it in place — e.g. iterating on a browser flow without losing your login session or having to restart `bun run dev`. A connected browser live-updates through the wipe and rebuild (`/ws/roster`'s `roster_change`, `/ws/game`'s `game_change`) with no manual refresh; see `frontend/e2e/live-world-reset.e2e.ts` for the proof.

The dev server's default world is `<repo-root>/world` (`backend/src/boot.ts`, when `LVTT_WORLD` is unset), so seeding that dir re-scaffolds the world `bun run dev` picks up. Every seed also takes an optional path arg to target a named world dir instead.

| seed | shape | what it builds |
|---|---|---|
| `minimal.sh` | harness (from-empty) | The empty table: one GM + one unconfigured player, **Alice**. No pilots, mechs, or encounters — a clean world for exercising from-scratch onboarding (FORGE.app). |
| `rich.sh` | harness (from-empty) | A live game: GM + **Alice** + **Bob**, each owning a configured Everest (levelled, HASE, a weapon), plus an encounter **Skirmish** with both player mechs and two NPCs (an Assault + an Ace, armed) already deployed and combat **activated** (Alice's mech mid-turn). |
| `rich-live.sh` | live (reset-in-place) | The SAME rich world as `rich.sh`, rebuilt against an already-running server via `reset_world` + rebuild — no filesystem reset, no restart. |

```sh
bun run seed                      # re-scaffold <repo-root>/world with the RICH seed (the dev default)
bun run seed:minimal              # …or the minimal seed (GM + unconfigured Alice)
cli/seeds/rich.sh /tmp/world      # run a harness seed directly against a named world dir (takes a path arg)

# against an ALREADY-RUNNING dev server (default ws://localhost:3001), no restart:
cli/seeds/rich-live.sh                          # packs resolved from <repo-root>/world/packs
cli/seeds/rich-live.sh /path/to/world           # …packs resolved from <that dir>/packs instead
LVTT_SERVER=ws://localhost:4000 cli/seeds/rich-live.sh   # target a different running server
```

`bun run seed` (root `package.json`) runs the rich seed — the ready-to-play world that re-scaffolds main. `bun run seed:minimal` runs the empty-table seed. Either takes no world arg, so both target the `<repo-root>/world` dev default; invoke a script directly (`cli/seeds/<name>.sh <path>`) to seed a different folder.

`_seed-harness.sh` is the shared boot/seed/stop discipline for the **harness** seeds (the durable sibling of `cli/scripts/_world-harness.sh`). It bootstraps the GM slot into `session.json` pre-boot (the host-key login needs a GM slot to authenticate — `game define-slot` can't mint the first one over ws), boots the seeding server against the target world, and stops it on exit while keeping the world.

`rich-live.sh` has no harness of its own — it never touches the filesystem or spawns a server. It just points the CLI at `LVTT_SERVER` (default `ws://localhost:3001`, the `bun run dev` backend port) as the GM (`LVTT_HOST_KEY`, default `"gm"`) and drives `lvtt game reset-world` + the same build commands `rich.sh` uses. `reset_world` preserves the GM slot(s), the game name/password, and loaded packs — so `rich-live.sh` expects the target server was ALREADY booted from a world that has the GM's NPC pack staged at `<world>/packs/` (e.g. a prior `rich.sh` / `bun run seed` run); it fails loudly at the NPC-spawn step if that pack is missing rather than silently skipping content, since a live reset never re-stages it.

**When to use which:** reach for a harness seed (`rich.sh`/`minimal.sh`) when there's no server running, or you genuinely want a from-scratch world on disk. Reach for `rich-live.sh` when a server (and maybe a connected browser or player) is already up and you want to reset+reseed it in place without a restart — the harness seeds are unusable for that (they always wipe the filesystem and boot their own throwaway server, which would kill whatever's already running on that world dir / port).
