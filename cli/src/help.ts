/**
 * Help surface. A coding agent (or human) runs `lvtt --help` or `lvtt <cmd>
 * --help` and gets a stable, readable description of every command, its flags,
 * the selector grammar, and the active-game resolution. Kept as plain strings
 * (not generated) so the wording is reviewable and stable across runs.
 *
 * Every *_HELP is a template literal: a bare backtick in the prose ends the string, and tsc
 * reports a distant TS1005 instead. Use plain quotes in help text.
 */

export const TOP_HELP = `lvtt — the Lancer VTT command-line client

The thinnest driver of a running game: every operation constructs a Command
from the shared protocol, submits it over the websocket, and reports the
authoritative result. The server is authoritative — the CLI sends intents, it
never mutates state locally. Every state change is undoable.

USAGE
  lvtt <command> [options]

COMMANDS (encounter — a running game over the websocket)
  ls            List the participants in the active game.
  status        Show undo/redo availability (and participant count).
  set-name      Rename targeted participant(s). Many targets → one undoable batch.
  undo          Undo the last command on the session.
  redo          Redo the last undone command.
  help          Show this help (alias for --help).

COMMANDS (roster — the ws-client pilot/mech builder)
  roster <verb> Build & edit a pilot + mech against a running SERVER over ws (GM
                auth; --server / LVTT_SERVER required). Run \`lvtt roster --help\`
                for the verb list. The reducer's rules (HASE budget, weapon
                size-fit, slot occupancy, level bounds) are enforced server-side
                exactly as in the webapp — one reducer, every driver.

COMMANDS (game — the durable multiplayer table)
  game <verb>   Define & inspect the durable Game: GM-defined player slots
                (name + role), the room password (stored hashed), and per-slot
                view-state. A ws client of the authoritative server (--server /
                LVTT_SERVER required); run \`lvtt game --help\` for the verb list.

COMMANDS (chat — the game-scoped chat & activity feed)
  chat <verb>   Post to / read the durable, append-only game feed (chat + system
                events, interleaved). \`chat post <message>\` posts a line (author
                server-stamped); \`chat tail\` prints the recent history. A ws client
                of the authoritative server (--server / LVTT_SERVER required).

COMMANDS (codex — the campaign codex)
  codex <verb>  Read-only browser over the campaign codex: the people, places,
                factions and ships the campaign has authored, served whole (one
                payload, no reveal state). \`codex list\`/\`show\` read over REST
                (--server / LVTT_SERVER required); run \`lvtt codex --help\` for
                details. Issuing a new record is an edit to the served file, not
                a CLI verb.

COMMANDS (encounter — the server-authoritative manual combat tracker)
  encounter <verb>
                Build & run a manual combat encounter against a SERVER room over
                the websocket (the server is the authority; every connected
                client stays in sync). Run \`lvtt encounter --help\` for the verb
                list. Spawns combatants from roster mechs; tracks HP/heat/statuses
                and a generic turn order, all undoable.

COMMANDS (overlay — the read-only effects-engine coverage analysis)
  overlay <verb>
                Inspect the effect overlay + the calibrated vocabularies (local,
                read-only — no server, no state change). Run \`lvtt overlay --help\`.
                \`overlay coverage\` prints the two-column gap report (mechanized /
                advisory / manual clause tiers + unmet atoms vs unmet steps).
                \`overlay gaps\` is coverage's mirror image: which compendium content
                has no path to combat at all. Authoring is \`lvtt pack build\`.

COMMANDS (pack — compile a content pack's TypeScript source into its sidecar)
  pack build <packdir>
                Build <packdir>/sidecar from <packdir>/pack.ts (local, no server). Refuses on a duplicate id, a schema rejection, a lint
                error or an inert trigger; otherwise writes the sidecar in canonical
                form. Run \`lvtt pack --help\`.

COMMANDS (errors — browser crash reports collected from players' clients)
  errors ls     Show the client errors players' browsers reported, newest last.
                Stacks are symbolicated server-side at capture time, so frames
                name original source files rather than the minified bundle. Reads
                <world>/client-errors.jsonl over REST; GM host key required.

COMMANDS (world — read-only diagnostics about the world's own content load)
  world sidecars
                What the server's boot actually accepted from the world's sidecar
                packs: per pack, entries accepted, entries skipped as unresolvable
                (no loaded pack provides the id), entries the schema gate rejected,
                and sidecars dropped whole. An unresolvable entry is skipped by
                itself and its siblings still load, so a world missing a purchased
                .lcp boots with that content absent rather than blank — this is how
                you see it. The served manifest.json is NOT this surface: it counts
                what the pack declares, not what loaded. Reads over REST, no host
                key. Exits 0 on any successful read; for a ship/no-ship verdict on a
                pack use \`lvtt overlay validate\`, which is strict by design.

COMMANDS (directive — GM→clients directives, GM-only)
  directive <verb>
                Fire a GM directive at the connected clients over the Game room:
                pin an in-fiction banner (omninet / alert / narration), or fire a
                one-shot FX (glitch / a generic fx: impact, shake). Standing view-state persists
                + re-sends on reconnect; ephemeral FX is fire-and-forget. Authenticates
                as the GM (host key). Run \`lvtt directive --help\` for the verb list.

ACTIVE GAME
  The "active game" is just a websocket URL. Resolution, in order:
    1. --url <ws-url>            explicit flag
    2. LVTT_URL                  environment variable
    3. ws://localhost:3001/ws    the dev backend default
  A URL with no path gets the protocol path appended, so --url ws://host:3001
  works.

GLOBAL OPTIONS
  --url <ws-url>   Override the active-game websocket URL.
  --json           Emit machine-readable JSON to stdout (stable shape; for
                   scripting and agents). Errors go to stderr as JSON too.
  --timeout <ms>   How long one websocket round trip waits for the server
                   before failing. Default 15000; LVTT_TIMEOUT_MS sets it
                   too, and the flag wins. A timed-out command is never
                   retried: it may already have applied, so check the
                   state before re-running it. Works with every family.
  -h, --help       Show help for the CLI or a specific command.

SELECTORS (for commands that target participants)
  --all            Every participant in the session.
  --id <id>        An exact participant id. Repeatable: --id 1 --id 3.
  --name <text>    Case-insensitive substring match on participant name.
  Use exactly one selector. Today selectors resolve to participant ids — the
  honest target set given current state (richer targeting by tag/owner/region
  arrives when that domain state lands).

EXIT CODES
  0  success                          3  connection/transport error
  1  operation failed                 4  needs a decision (halted on an unanswered prompt,
  2  usage error (bad args/selector)     having applied nothing — see 'lvtt encounter --help')

EXAMPLES
  lvtt ls --json
  lvtt set-name --id 3 --name-to "Rainmaker"
  lvtt set-name --all --name-to "Grunt"        # one undoable batch
  lvtt undo
  lvtt status --json
`;

export const COMMAND_HELP: Record<string, string> = {
  ls: `lvtt ls — list participants in the active game

USAGE
  lvtt ls [--url <ws-url>] [--json]

Prints each participant's id and name. With --json, prints
{ "you": <id>, "participants": [ { "id", "name" }, ... ] }.
`,
  status: `lvtt status — show undo/redo availability

USAGE
  lvtt status [--url <ws-url>] [--json]

Reports canUndo/canRedo and the labels of the next undo/redo, plus the
participant count. With --json, prints the undo_state shape plus a count.
`,
  "set-name": `lvtt set-name — rename targeted participant(s)

USAGE
  lvtt set-name <selector> --name-to <new-name> [--url <ws-url>] [--json]

SELECTOR (exactly one)
  --all              every participant
  --id <id>          an exact id (repeatable)
  --name <text>      substring match on current name

OPTIONS
  --name-to <name>   the new name to set on every matched participant

One match → a single set_name command. Many matches → a single batch that
undoes as one unit. Examples:
  lvtt set-name --id 3 --name-to "Rainmaker"
  lvtt set-name --name Pilot --name-to "Grunt"
`,
  undo: `lvtt undo — undo the last command on the session

USAGE
  lvtt undo [--url <ws-url>] [--json]

Sends an undo to the authority. No-op (with a clear message + exit 0) when
there is nothing to undo.
`,
  redo: `lvtt redo — redo the last undone command

USAGE
  lvtt redo [--url <ws-url>] [--json]

Sends a redo to the authority. No-op when there is nothing to redo.
`,
};

export const ROSTER_HELP = `lvtt roster — build & edit a pilot + mech (ws client)

The roster is a SEPARATE state domain from the encounter game: a roster of
pilots, their mechs, frames and weapon loadouts. The CLI is a thin WEBSOCKET
CLIENT of the authoritative server — it authenticates as the GM (host key) over
/ws/game, sends each command over /ws/roster, and awaits the broadcast. The
server applies the SAME pure reducer the webapp runs (\`applyRoster\`), persists to
the world folder, and broadcasts to every connected client. Reference-dependent
verbs (select-frame, equip) resolve the compendium in-process (every participant
loads the same packs, deterministically); it never travels the wire.

The local-authority file mode (\`~/.lvtt-roster.json\` / \`LVTT_ROSTER\`) was retired
— a running server is required.

The reducer is the wall: an illegal command (HASE over budget, an oversized
weapon, an occupied slot, a bad level) is rejected with a clear error and exit 1
— the same guardrails the UI mirrors as affordances. One reducer, every driver.

USAGE
  lvtt roster <verb> [options] --server <ws-url> [--host-key <key>] [--json]

SERVER (required)
  The CLI drives a running, authoritative server. Resolution, in order:
    1. --server <ws-url>        explicit flag
    2. LVTT_SERVER              environment variable
    3. LVTT_URL                 environment variable
  A missing server is a usage error (exit 2).

IDENTITY
  --as <slotId> [--password <pw>]   authenticate as a named player slot
                                    (LVTT_AS / LVTT_PASSWORD). A player may
                                    edit its own pilots at any time; a command
                                    against a pilot it doesn't own is DENIED by
                                    the server (exit 1, category "permission"),
                                    not a CLI-side guess.
  --host-key <key>                  authenticate as the GM (LVTT_HOST_KEY,
                                    default "gm").
  --as and --host-key are mutually exclusive (exit 2 if both are given).
  Resolution: --as > --host-key > LVTT_AS > LVTT_HOST_KEY > "gm".

VERBS
  ls                            List pilots in the roster.
  show     --pilot <ref>        Print a pilot + its mechs' live computed stats. TALENTS +
        [--pack <sidecar>]      GEAR now print too. --pack <sidecar> (opt-in,
                                unmechanized-content-diagnostic) checks each talent
                                rank/system/gear item against that overlay and marks any
                                genuine gap "⚠ fiction-only in this client" (has real RAW
                                content, reaches nothing in this client — never a Take-
                                blocking flag). Omitted: no markers, ever — never a false
                                "everything is fiction" default from the intrinsics-only
                                overlay. e.g. --pack packs/core-rulebook/sidecar.
  packs                         Show the loaded pack set (the reducer ctx).
  create-pilot --callsign <s> [--name <s>] [--pilot-id <id>] [--owner <slotId>]
                                Create a pilot. Prints its minted id. --owner binds it to a player slot.
  delete-pilot --pilot <ref>
  set-pilot-text --pilot <ref> --field callsign|name --value <s>
  pilot-image  --pilot <ref> (--file <path> | --image <url> | --clear)
                                Set or clear the pilot portrait. --file uploads a png/jpg/webp
                                to the world's uploads/pilot-portraits/. Prints the previous
                                image; undoable.
  set-level    --pilot <ref> --level <0-12>
  set-bondmate --pilot <ref> --bondmate <ref> | --clear
                                The pilot's Bondmate (Bonded, Core p.90): another pilot. When
                                both pilots' mechs are deployed, a Bonded one gets the Bondmate
                                status partnered to the other.
  set-pilot-hp --pilot <ref> --hp <n> | --clear
                                The pilot's carried on-foot HP between encounters. END COMBAT's
                                commit writes it; set it by hand for a fight the app didn't see.
                                --clear is full HP. Undoable.
  rest         --pilot <ref>
                                A one-hour Rest (Core p.82): half the pilot's max HP back
                                (rounded up), clearing DOWN AND OUT. Rejected at full HP.
                                Spend Repairs on the mech with repair. Undoable.
  set-skill    --pilot <ref> --skill hull|agi|sys|eng --value <0-6>
                                HASE Σ must stay ≤ 2 + level (reducer-enforced).
  set-trigger  --pilot <ref> --skill <skillId> --value <0-3>
                                Skill-trigger rank (0 removes). Σ ranks ≤ 4 + level.
                                At LL0 every rank is capped at 1 (four distinct triggers).
  set-talent   --pilot <ref> --talent <talentId> --rank <0-N>
                                Talent rank (0 removes), ≤ talent.ranks. Σ ranks ≤ 3 + level.
                                At LL0 every rank is capped at 1 (three distinct talents).
  set-license  --pilot <ref> --license <licenseId> --rank <0-3>
                                Frame-license rank (0 removes), ≤ 3. Σ non-GMS ranks ≤ level
                                (1 rank/level). GMS is seeded + free. e.g. --license blackbeard.
  set-core-bonus --pilot <ref> --bonus <bonusId> [--clear]
                                Take (or --clear) a core bonus. ≤ floor(level/3) total;
                                Big-Four bonuses need 3 manufacturer license ranks each
                                (GMS always available, e.g. --bonus cb_overpower_caliber).
  add-gear     --pilot <ref> --gear <gearId>
                                Add pilot personal gear (on-foot loadout). Per-category
                                limit 2 weapon / 1 armor / 3 gear (reducer-enforced);
                                no LL/license gate. e.g. --gear pg_light_hardsuit.
  gear-damage  --pilot <ref> --gear <gearId> --damage <kinetic|energy|explosive> | --clear
                                A held Signature's damage type (Set Damage Type), used by
                                every attack; --clear goes back to picking per attack.
  remove-gear  --pilot <ref> --gear <gearId>
  create-mech  --pilot <ref> --name <s> [--mech-id <id>] [--loadout-id <id>]
  delete-mech  --pilot <ref> --mech <id>
  rename-mech  --pilot <ref> --mech <id> --name <s>
  set-mech-notes --pilot <ref> --mech <id> --notes <s>
                                Freeform, plain-text mech notes (empty string clears).
  prototype    --pilot <ref> --mech <id> [--type <t>] [--damage <d>] [--revisions a,b] [--uses <n>] | --clear
                                The Engineer's Full Repair settings, replacing the record: weapon
                                type (Melee: Threat 1, else Range 10), damage type (kinetic,
                                energy, explosive), two Revisions from optics, computer,
                                shielding (rank 2+) and the Limited roll.
                                Frozen onto the prototype weapon at the next deploy; Shielding
                                adds firing profiles (--profile <weapon>:shielding_cone3 …).
  mech-image   --pilot <ref> --mech <id> (--file <path> | --image <url> | --clear)
                                Set or clear the mech portrait (also its board token art).
                                --file uploads to uploads/mech-portraits/. Prints the previous
                                image; undo with roster undo --pilot <ref>.
  set-active-mech --pilot <ref> --mech <id>
  select-frame --pilot <ref> --mech <id> --frame <frameId>
                                e.g. --frame mf_standard_pattern_i_everest.
                                Materializes the frame's mount layout.
  equip        --pilot <ref> --mech <id> --loadout <id> --mount <i> --slot <i> --weapon <weaponId>
                                Weapon size must fit the slot (reducer-enforced).
  unequip      --pilot <ref> --mech <id> --loadout <id> --mount <i> --slot <i>
  equip-system --pilot <ref> --mech <id> --loadout <id> --system <systemId>
                                Appends a mech system; rejected if it exceeds SP budget.
  unequip-system --pilot <ref> --mech <id> --loadout <id> --system <systemId>
  attach-mod   --pilot <ref> --mech <id> --loadout <id> --mount <i> --slot <i> --mod <modId>
                                Attach a weapon mod to the slot's weapon. Rejected if
                                the slot is empty, already modded, the mod's allowed_types
                                don't fit the weapon's type, or it exceeds SP budget.
  detach-mod   --pilot <ref> --mech <id> --loadout <id> --mount <i> --slot <i>
  retrofit-mount --pilot <ref> --mech <id> --loadout <id> --mount <i>
                                Mount Retrofitting (cb_mount_retrofitting): replace one
                                NATIVE mount with Main/Aux. Weapons that no longer fit are
                                dropped. Rejected without the bonus, on a bonus-mount index,
                                or on a second retrofit (one per mech).
  repair       --pilot <ref> --mech <id> (--hp | --structure | --stress | --item <key>)
                                Spend Repairs on a printed mech (Core p. 82): --hp restores
                                HP to full (1 Repair); --structure / --stress repair +1 (2
                                Repairs each); --item <key> repairs ONE destroyed weapon/
                                system (1 Repair) named by its instance key (see
                                printedMechs[mechId].destroyedItems, e.g. 0:0, system:1).
                                Drawn from the mech's Repair Cap remaining. Rejected when the
                                Cap can't cover the cost, or --item names a key that isn't
                                currently destroyed.
  full-repair  --pilot <ref> --mech <id>
                                Full Repair: clear the mech's carried wear (back to pristine).
                                Rejected if the record carries a vaporized destroyed marker
                                (only reprint clears that — RAW: wreckage not accessible).
  full-repair-squad [--pilot <ref> ...]
                                GM-only. Full Repair the whole squad in one command (10 hours
                                in a secure location): each pilot's ACTIVE mech back to
                                pristine and its carried HP back to full. A vaporized mech
                                is skipped (reprint it). With no --pilot, the squad is every
                                pilot a player slot owns. Undo with undo --squad-repair.
  restore-wreck --pilot <ref> --mech <id> --contrib <pilot>:<mech>:<repairs> [...]
                                Pooled 4-Repair restore of a destroyed WRECK (Core p. 82):
                                each --contrib pledges Repairs drawn from THAT contributor's
                                own mech's Repair Cap remaining (may repeat, or draw from a
                                different pilot). Contributions must total exactly 4; a
                                per-contributor overdraw is a hard reject. Legal only when
                                the target carries destroyed: "wreck". Clears the marker to
                                RAW-exact 1 Structure / 1 Stress / full HP.
  reprint      --pilot <ref> --mech <id>
                                Unconditionally clear the mech's persisted record — the
                                vaporized exit (Core p. 82). Works on a wreck or ordinary
                                attrition too, but is the ONLY recovery for a vaporized mech.
  npc-wear     set <key> [--hp n] [--structure n] [--stress n] [--destroyed] | clear <key> | list
                                GM-only allied-NPC wear ledger (decisions/0196): what a
                                keyed NPC (deployed with encounter add --persistent <key>)
                                carries between encounters. set REPLACES the key's entry
                                with current values (an unnamed track is full); clear
                                empties it, so the NPC spawns pristine.
  undo         (--pilot <ref> | --mech <id> | --commit <encounter> | --npc-wear <key> | --squad-repair)
                                Undo the CLI actor's last roster command in one undo
                                scope: --mech <id> walks that mech's build edits (frame,
                                equip, mods, rename, set-active-mech); --pilot alone walks
                                the pilot record (text, level, skills, talents, licenses,
                                gear, create/delete-mech). An unknown --pilot is taken as
                                a literal id (to undo a delete-pilot). --commit <encounter>
                                reverts that encounter's whole 'encounter commit'.
                                --npc-wear <key> walks that key's npc-wear set/clear.
                                --squad-repair walks full-repair-squad.
  redo         (--pilot <ref> | --mech <id> | --commit <encounter> | --npc-wear <key> | --squad-repair)
                                Redo the CLI actor's last undone command in that scope.

A --pilot <ref> is a pilot id OR a case-insensitive callsign/name substring.

EXIT CODES
  0  success            2  usage error (bad args / no server)
  1  command rejected (reducer guardrail) or not-found
  3  transport (bad host key / no GM slot / server unreachable)

EXAMPLE (a full build against a running server)
  export LVTT_SERVER=ws://localhost:3001 LVTT_HOST_KEY=gm
  lvtt roster create-pilot --callsign Reaper --name "Jane Doe"
  lvtt roster set-level   --pilot Reaper --level 2
  lvtt roster set-skill   --pilot Reaper --skill hull --value 2
  lvtt roster set-trigger --pilot Reaper --skill sk_act_unseen_or_unheard --value 2
  lvtt roster set-talent  --pilot Reaper --talent t_ace --rank 1
  lvtt roster set-license --pilot Reaper --license blackbeard --rank 2
  lvtt roster set-core-bonus --pilot Reaper --bonus cb_overpower_caliber
  lvtt roster create-mech --pilot Reaper --name "Big Steve"
  lvtt roster select-frame --pilot Reaper --mech <mechId> --frame mf_standard_pattern_i_everest
  lvtt roster equip --pilot Reaper --mech <mechId> --loadout <loadoutId> \\
        --mount 2 --slot 0 --weapon mw_heavy_machine_gun
  lvtt roster show --pilot Reaper
`;

export const GAME_HELP = `lvtt game — define & inspect the durable Game (ws client)

The Game is the durable multiplayer table: one server = one game (the Foundry-
world / Minecraft-server model). It holds the GM-defined player SLOTS (name +
role), the single room PASSWORD (stored hashed, never plaintext), and per-slot
standing VIEW-STATE (the screen/banner the GM pins a client to). The CLI is a
thin WEBSOCKET CLIENT of the authoritative server — it authenticates as the GM
(host key) over /ws/game and drives the durable Game commands on that socket,
awaiting the broadcast. The server applies the SAME pure reducer the webapp runs
(\`applyGame\`), persists to the world folder, and HASHES the room password
server-side (the CLI runs no argon2).

The local-authority file mode (\`~/.lvtt-game.json\` / \`LVTT_GAME\`) was retired —
a running server is required.

The reducer is the wall: a duplicate slot id, an unknown slot, or a bad role is
rejected with a clear error and exit 1. One reducer, every driver.

USAGE
  lvtt game <verb> [options] --server <ws-url> [--host-key <key>] [--json]

SERVER (required)
  The CLI drives a running, authoritative server. Resolution, in order:
    1. --server <ws-url>        explicit flag
    2. LVTT_SERVER              environment variable
    3. LVTT_URL                 environment variable
  A missing server is a usage error (exit 2).

IDENTITY (GM-only — this whole family is GM gestures)
  --host-key <key>                  authenticate as the GM (LVTT_HOST_KEY,
                                    default "gm").
  --as <slotId> [--password <pw>]   also resolves (LVTT_AS / LVTT_PASSWORD),
                                    but a resolved role other than "gm" is
                                    REFUSED before anything is sent (exit 3,
                                    naming the role) — game commands
                                    (define-slot, set-password, reset-world, …)
                                    are GM-only.
  --as and --host-key are mutually exclusive (exit 2 if both are given).
  Resolution: --as > --host-key > LVTT_AS > LVTT_HOST_KEY > "gm".

VERBS
  show                          Print the game: name, password set?, table scene, slots.
  ls                            List the slots (id, role, name, view-state marks).
  define-slot --name <s> [--role gm|player] [--slot-id <id>]
                                Define a player slot. Role defaults to player.
                                Prints the minted slot id.
  set-slot-role --slot <ref> --role gm|player
  remove-slot --slot <ref>      Delete a slot (lossless undo — role + view-state
                                restore verbatim). Rejected (exit 1) if it's the
                                LAST gm-role slot — boot always needs a GM credential.
  set-password --password <s>   Set the single room password (hashed with argon2id
                                in the driver; the plaintext never touches state).
  set-password --clear          Clear the room password (open join).
  check-password --password <s> Verify a plaintext against the stored hash (read-
                                only; --json prints { "valid": true|false }).
  set-slot-view --slot <ref>
                [--banner <text> [--banner-image <url>] [--banner-tone <t>]|--clear-banner]
                                Set the slot's standing view-state (the banner the
                                GM pins to it; tone omninet|alert|narration). The
                                Director drives this from a directive; here it's
                                settable headless.
  show-slot-view --slot <ref>   Print a slot's standing view-state.
  set-table-scene <encounterId> Put that encounter on the table: the stage every
                                client sees, and the live fight players join.
  set-table-scene --narrative   Put the table in the narrative scene (no fight).
                                Both undo with \`lvtt game undo\`.
  show-table-scene              Print the table scene (narrative | encounter <id>).
  backdrop [--set <entry-ref> | --clear]
                                Pin a codex place (id, or part of its name) as the
                                narrative backdrop every stage shows while the table
                                is narrative, or take it down; bare, print it. Undo
                                with \`lvtt game undo\`.
  save-ruling --label <s> [--id <id>] [--status <s>] [--reason <s>]
              [--accuracy <n>] [--dice <NdM>] [--damage <n>] [--verb <s>]
              [--consume-on-attack] [--until-end-of-turn]
                                Save a GM ruling to the library so it can be fired
                                again next session. Passing an --id that already
                                exists OVERWRITES it — that IS the edit; omitting
                                --id mints a new entry and prints the id. Flags map
                                one-for-one onto the fixed ruling vocabulary; there
                                is no free-text expression field. With no mechanical
                                flags the entry is an ADVISORY (a reason, no math).
  delete-ruling --id <ref>      Delete one saved ruling (undoable).
  list-rulings                  List the saved rulings (id, label, mechanics).
  reset-world                   Wipe the WHOLE world back to a fresh table: every
                                pilot/mech, every encounter room, and every non-GM
                                slot — in ONE undoable step (\`lvtt game undo\`
                                restores everything, byte-identical). Preserves the
                                GM slot(s), the game name/password, and loaded packs.
  undo                          Undo the CLI actor's last game command.
  redo                          Redo the CLI actor's last undone command.

A --slot <ref> is a slot id OR a case-insensitive name substring; a saved-ruling
--id <ref> resolves the same way against ids and labels.

EXIT CODES
  0  success            2  usage error (bad args / no server)
  1  command rejected (reducer guardrail) or not-found
  3  transport (bad host key / no GM slot / server unreachable)

EXAMPLE (define a table against a running server)
  export LVTT_SERVER=ws://localhost:3001 LVTT_HOST_KEY=gm
  lvtt game define-slot --name "GM" --role gm --slot-id gm
  lvtt game define-slot --name "Alice" --slot-id alice
  lvtt game define-slot --name "Bob"   --slot-id bob
  lvtt game set-password --password "hunter2"
  lvtt game check-password --password "hunter2" --json     # { "valid": true }
  lvtt game set-slot-view --slot alice --banner "Ambush!" --banner-tone alert
  lvtt game save-ruling --label "Flanking" --accuracy 1 --consume-on-attack \\
                        --reason "you flanked them" --id flank
  lvtt game list-rulings
  lvtt game show
`;

export const CODEX_HELP = `lvtt codex — read-only browser over the campaign codex

The codex is the campaign's people, places, factions and ships, each a stack of
facts. It is plain read-only world content (\`<world>/codex.json\`), authored by
hand and staged with \`codex/scripts/stage-into-world.sh\`, validated once at
boot. The server never writes it and serves it WHOLE — one audience, one
payload, no reveal state, no per-viewer difference. This CLI reads it over REST
(GET /api/world/codex) and formats it for a terminal; it makes no other network
call and mutates nothing.

Issuing a new record to the table is an edit to the served file, made from the
CLI with agent assistance (see \`codex/README.md\`) — not a verb here. \`list\`/
\`show\` are the whole family.

USAGE
  lvtt codex <verb> [options] --server <url> [--json]

SERVER (required)
  Resolution, in order: --server <url> → LVTT_SERVER → LVTT_URL. Accepts either
  a ws:// or an http(s):// URL — only the origin is used. A missing server is a
  usage error (exit 2).

<entry-ref>
  An exact entry id, or a case-insensitive substring of an entry's name or one of
  its aliases. Ambiguity is an error (name one) — the same posture as --slot and
  \`game delete-ruling\`.

VERBS
  list               Every entry: id, kind, name, how many facts it carries, and
                     the pilot id a lancer's file names.
  show <entry-ref>   One entry in full: name + aliases, role, affiliation,
                     location, pilot (a lancer's file), links, chart position,
                     and every fact's id + text.

EXAMPLES
  lvtt codex list --server ws://localhost:3001
  lvtt codex show beltran
`;

export const CHAT_HELP = `lvtt chat — the game-scoped chat & activity feed (ws client)

The feed is a durable, APPEND-ONLY event stream beside the durable Game: typed
chat + system events (joins/leaves; combat resolutions land in a later phase),
interleaved in one log, broadcast to every connected client and persisted to the
world folder (\`feed.jsonl\`). It is NOT a Command — there is no undo here.

The CLI is a thin WEBSOCKET CLIENT of the authoritative server: it authenticates
as the GM (host key) over /ws/game and drives the feed on that socket. The author
of a post is SERVER-STAMPED (the socket-bound slot id) — the CLI never asserts an
author. A running server is required.

USAGE
  lvtt chat <verb> [options] --server <ws-url> [--host-key <key>] [--json]

SERVER (required)
  Resolution, in order: --server <ws-url> → LVTT_SERVER → LVTT_URL.
  A missing server is a usage error (exit 2).

IDENTITY
  --as <slotId> [--password <pw>]   authenticate as a named player slot
                                    (LVTT_AS / LVTT_PASSWORD). Chat is a
                                    player gesture — no GM assertion.
  --host-key <key>                  authenticate as the GM (LVTT_HOST_KEY,
                                    default "gm").
  --as and --host-key are mutually exclusive (exit 2 if both are given).
  Resolution: --as > --host-key > LVTT_AS > LVTT_HOST_KEY > "gm".

VERBS
  post <message>                Post a chat line (author server-stamped). The
                                message may also be passed as --text "...".
                                Awaits the server's broadcast as confirmation.
  tail                          Print the recent feed tail (the same bounded
                                history a joining client loads).

EXAMPLES
  lvtt chat post "moving up to cover" --server ws://localhost:3001
  lvtt chat post --text "rolling initiative"
  lvtt chat tail --json
`;

export const ENCOUNTER_HELP = `lvtt encounter — run a manual combat encounter (server-authoritative)

The encounter is the THIRD state domain. Each \`lvtt encounter\` invocation opens a
short-lived websocket to a server-authoritative encounter ROOM, submits one
command, reads back the authoritative whole state, and reports it. The server
owns the truth; every connected client stays in sync. Like \`lvtt roster\` and
\`lvtt game\`, the CLI is a thin ws client of the authoritative server (local-file
authority was retired across all domains).

The room is resolved from the first message (an \`encounter_join\`), so a room is
just an id — named once, created on first reference. This is the MANUAL tier:
commands are loosely validated (HP/heat clamp to [0, max]; unknown combatant or
non-permutation orders are rejected) — no dice, no to-hit, no rules resolution.

USAGE
  lvtt encounter <verb> [options] [--url <ws-url>] [--encounter <id>] [--json]

ACTIVE ROOM
  --url <ws-url>         explicit encounter-socket override (a path-less URL gets
                        the encounter path appended). Without it the socket is the
                        server base + /ws/encounter, resolved --server → LVTT_SERVER
                        → LVTT_URL (path stripped) → ws://localhost:3001 — the same
                        server the GM login and roster reads use.
  --encounter <id>      which room to join/create (LVTT_ENCOUNTER, default "default").

IDENTITY
  --as <slotId> [--password <pw>]   authenticate as a named player slot
                                    (LVTT_AS / LVTT_PASSWORD) instead of the GM.
                                    ONE identity per invocation drives both the
                                    encounter socket and, for add/edit-base
                                    --persist-to-base/commit, the roster read —
                                    never a mix. A command against a combatant/
                                    pilot the slot doesn't control/own is DENIED
                                    by the server (category "permission").
  --host-key <key>                  authenticate as the GM (LVTT_HOST_KEY,
                                    default "gm").
  --as and --host-key are mutually exclusive (exit 2 if both are given).
  Resolution: --as > --host-key > LVTT_AS > LVTT_HOST_KEY > "gm".

VERBS
  ls                    List the encounter's combatants (turn order).
  show                  Print the whole encounter: round, turn pointer, every
                        combatant's HP/heat/statuses.
  add  --pilot <ref> [--mech <n>] [--name <s>] [--combatant-id <id>]
                        Spawn a combatant from a ROSTER MECH (the mech spawn
                        adapter freezes its computed base) and add it. The pilot is
                        read from the SERVER roster over ws under this invocation's
                        resolved identity (see IDENTITY above) — the same
                        authoritative roster \`lvtt roster\` drives. (NPC spawning
                        via --npc reads the world packs.)
  add  --pilot <ref> --on-foot [--name <s>] [--combatant-id <id>]
                        Spawn a PILOT ON FOOT, direct deploy, no mech (the pilot's
                        own ComputedPilot.combat block — pilot-gear weapons, GRIT
                        everywhere, Biological). --mech is rejected alongside
                        --on-foot (pick one spawn shape).
  add  --npc <ref> [--tier 1|2|3] [--template <ref>]... [--feature <ref>]...
       [--slot <id> | --gm] [--side pc|npc]
       [--persistent <key>]
                        Spawn an NPC from the GM's loaded world packs (id or name
                        substring, like --pilot). --template/--feature are
                        repeatable (id or name substring); an unresolved ref, or a
                        --feature not offered by the class's or an applied
                        template's optional list, hard-fails (typo protection).
                        Optional-feature-budget over/under and prohibitTemplates
                        conflicts print as ADVISORY warnings — the NPC deploys
                        anyway. See \`npc-info\` to discover what a class/template
                        offers before picking ids.
                        BORN OWNED: --slot <id> deploys it owned by that player slot
                        (default --gm, GM-owned); --side pc|npc sets its side
                        (default npc) — set-controller's flags, in one command.
                        --slot needs an explicit --side, same guard as set-controller.
                        KEYED ALLY: --persistent <key> spawns it from the roster's
                        npc-wear ledger (roster npc-wear set <key>: HP/Structure/
                        Stress carried, clamped to this tier's max; refused if
                        destroyed), and encounter commit writes its wear back.
  add  --asset <id> --at <x,y> [--sections <n>] [--axis h|v] [--combatant-id <id>]
                        Spawn and place a MAP ASSET from the catalogue: scale-tree
                        (Great tree), seal-tree (Pillar tree), horsetail-stand,
                        fallen-trunk, hauler-wreck, standing-dead, rockfall,
                        smelter, mech-cradle, ore-cart, reactor, mech-printer,
                        mech-printer-cataphract, mech-printer-everest,
                        mech-printer-small. It is named by its plain
                        label (Tree, Log, Boulder…). One undo removes it. Its stats
                        are copied at spawn (Size, HP, Evasion, Armor, cover,
                        sight, movement). The plants are ROOTED: no knockback,
                        push or pull moves them. A Terraforming rig's move treats
                        any asset as no obstacle, may end on one, and removes every
                        asset its swept band touches (no remains). A hauler wreck has the
                        RAW wreck profile (hard cover, passable, move cost 2).
                        A destroyed asset leaves the board; a tree leaves
                        deadfall on its cells, a hauler wreck loose debris.
                        The terrain under a placed asset is left alone.
                        --sections (fallen-trunk only, 3-6, default 3) lays the
                        sections out along --axis (h: +x, v: +y; default h) from
                        --at. An unknown id or bad --sections is a usage error.
  npc-info <class-ref> [--tier 1|2|3]
                        READ-ONLY, packs-local: print a class's base features,
                        optional features + budget, and every loaded template's
                        own optional-pick budget/features/prohibits. Never
                        authenticates or opens a websocket (no --host-key needed).
  delete-room --encounter <id> [--server <ws-url>] [--host-key <key>]
                        Delete an encounter room — a LIFECYCLE delete (drops the
                        room + its world/encounters/<id> files), NOT a gameplay
                        command inside the room. Undo it with \`lvtt game undo\`
                        (state + forward log restore byte-identical) — a room's own
                        history dies with the room, so its undo lives on the
                        durable Game command bus instead. GM-authenticated over
                        /ws/game ONLY — never opens /ws/encounter.
  remove   --combatant <ref>
  set-hp   --combatant <ref> --hp <n>        Set current HP (clamped to [0, maxHp]).
                        A raw bookkeeping write: NO armor, no cascade, no destruction.
                        For damage you have adjudicated, prefer \`damage\` below.
  set-heat --combatant <ref> --heat <n>      Set current heat (mechs only; clamped).
  set-structure --combatant <ref> --structure <n>
                        GM-only. Set current structure (clamped to [0, maxStructure];
                        rejected on a unit with no structure track). Undo restores the
                        exact prior state.
  set-stress --combatant <ref> --stress <n>
                        GM-only. Set current reactor stress, same shape as set-structure.
  set-burn --combatant <ref> --burn <n>
                        GM-only. Set current burn (floored at 0).
  set-charge --combatant <ref> --key <key> [--uses <n>] [--discharged | --recharged]
                        GM-only. Set one entry of the unit's affordance ledger exactly:
                        consumed uses against the action's cap (scene / Limited / per-
                        turn), and whether it is discharged awaiting Recharge. Flags
                        left out are cleared; with neither --uses nor --discharged the
                        key is cleared. --key is the ledger key (an affordance record's
                        key, as \`show --json\` prints under base.affordances, or a weapon
                        instance key). A Limited system's charges are shared across its
                        affordances, so --uses on one of its keys is written to the
                        item's pool slot (limited.pool) instead.
  set-loaded --combatant <ref> --weapon <ref> [--unloaded]
                        GM-only. Mark a Loading weapon loaded (the reload didn't go
                        through), or unloaded with --unloaded. --weapon is an instance
                        key, compendium id or name. Undo restores the prior state.
  damage <combatant> --amount <n> --type kinetic|energy|explosive|burn|heat [--ap]
                        [--choice p=o ...]
                        GM-adjudicated damage through the engine's REAL damage path
                        (GM-only; there is no attacker). --amount is PRE-mitigation,
                        like a weapon's rolled damage: armor comes off after unless
                        --ap, and burn/heat ignore armor regardless. Runs armor,
                        Resistance, the Overshield drain, the Burn mark, the
                        Heat->Overheating cascade, the Structure cascade, and
                        destruction as a CONSEQUENCE (unplace + wreck + pilot eject),
                        exactly as an attack would. A lethal hit on a multi-Structure
                        target can raise a System Trauma prompt -- answer it with
                        --choice p=o and re-run (an unanswered prompt applies nothing
                        and exits 4).
  status add    --combatant <ref> --status <name> [--expiry <descriptor>] [--stat <axis>]
                        --expiry sets the duration (save_ends | end_of_round |
                        target_next_turn_end | source_next_turn_end | scene |
                        until_removed). Omitted: the status's RAW duration when it
                        has a fixed one (Braced: end of its next turn; Power Up: the
                        scene), else until_removed. A save_ends status re-saves at the
                        carrier's turn start (A6) and clears on a pass. --stat names the
                        HASE axis that re-save rolls against (hull | agility | systems |
                        engineering) -- only meaningful with --expiry save_ends; omitted
                        rolls a bare, axis-less save_ends at +0.
  status remove --combatant <ref> --status <name>
  grant-move    --combatant <ref> --cells <n>
                        GM-only: grant the ACTING unit <n> cells of extra movement
                        (Boost's arithmetic, none of Boost's action cost, once-per-turn
                        ledger, or Slowed/Grappled gates). Hard-rejected when <ref> is
                        not the acting unit — the move budget only exists mid-turn.
  grant-action  --combatant <ref>
                        GM-only: grant the ACTING unit one extra Quick action for this
                        activation (inverse restore_budget). Rejected when <ref> is not
                        the unit currently taking a turn — the budget written is always
                        the acting unit's, so a mis-aimed grant would help the wrong one.
  ruling        --combatant <ref> --status <name> --reason <text>
                        [--accuracy <n>] [--damage-dice NdM] [--damage <n>]
                        [--verb <raw-verb>] [--consume-on-attack]
                        [--expiry <descriptor>] [--stack]
                        GM-only: mint an ad-hoc ruling — a mechanically real boon or
                        bane carried by a status, with your stated reason shown to the
                        player. --accuracy is signed (+n accuracy, -n difficulty) and
                        folds into the attack roll like any other status. --verb scopes
                        it to one RAW verb (skirmish | ram | grapple | ...) — the accuracy,
                        the bonus damage, AND the consumption are all scoped together.
                        --damage-dice/--damage add bonus damage on a hit (a miss adds
                        nothing); there is no negative form, so a damage PENALTY has no
                        primitive and lands as an advisory chip instead.
                        --consume-on-attack burns it on the carrier's next attack
                        ATTEMPT, hit or miss. A reserved status name (an engine or
                        authored one) is rejected, as is a facet the engine cannot yet
                        reach — never silently ignored. A same-named ruling is replaced;
                        --stack raises its count instead ("Rattled 2" = 2x the accuracy
                        and bonus damage, burned whole by --consume-on-attack).
  resource set   --combatant <ref> --key <k> --value <n>
  resource delta --combatant <ref> --key <k> --delta <n>
                        Drive a grounded resource step (effects-engine) straight
                        through the authority; \`set\` reads the prior value so its
                        inverse restores it exactly.
  overshield <ref> --value <n>
                        Grant OVERSHIELD (RAW p.105) via the keep-highest rule —
                        the shield becomes max(current, n), never stacking. Damage
                        drains it before HP; burn absorbs, heat does not.
  set-name --combatant <ref> --name-to <name>
  set-controller <combatant> --slot <id> | --gm [--side pc|npc]
                        [--add-controller <slot>] [--remove-controller <slot>]
                        [--keep-controllers | --clear-controllers]
                        GM-only: reassign a combatant's controller (unit-control-
                        assignment). Exactly one of --slot <id> (hand it to that
                        player slot) or --gm (hand it back to the GM) is required;
                        --side pc|npc optionally flips the combatant's side in the
                        same command.
                        SHARED CONTROL: --add-controller/--remove-controller (both
                        repeatable) grant/revoke CO-DRIVERS alongside the owner of
                        record, so several players can drive one unit; --clear-
                        controllers drops them all. A GM-owned unit with co-drivers
                        is legal and useful — that is RAW's player-nominated allied
                        NPC. Reassigning the owner of a unit that HAS co-drivers
                        needs --keep-controllers or --clear-controllers, since they
                        do not come off automatically.
  grant  <combatant> --slot <id> [--control-only | --view-only]
  revoke <combatant> --slot <id> [--control-only | --view-only]
                        GM-only: hand a slot an ARBITRARY control and/or visibility
                        grant on any unit, and take it back (decisions/0179,
                        unit-control-assignment Phase G). Unlike set-controller these
                        NEVER touch the owner of record or the side — the unit keeps
                        its allegiance, its activation bucket, its turn order and its
                        token colour, so granting a player a hostile NPC leaves it
                        hostile. Grants are many-to-many (any slots on any units) and
                        last until revoked.
                        Two independent axes, both granted by default: CTRL (the slot
                        may drive the unit) and EYES (the slot sees its full sheet).
                        --control-only / --view-only narrow to one; they contradict
                        each other. Visibility is NOT derived from control, so CTRL
                        with no EYES is legal and means exactly what it says: the slot
                        can activate and end the unit's turn but cannot fire a weapon
                        it cannot see. \`show\` prints both lists per unit as
                        \`ctrl[…] eyes[…]\`.
  disclosure --combatant <ref> --level class|loadout|full
                        GM manual disclosure control (combatant-information-disclosure,
                        decisions/0081): sets what a player's client is allowed to see
                        of this combatant's stat block, independent of the fog-of-war
                        \`concealed\` flag (that omits the whole unit; this redacts fields
                        of a visible one). GM-only. Phase 1: inert — no projection masks
                        on it yet.
  token-image --combatant <ref> (--image <url> | --file <path> | --clear)
                        GM-only: set or clear the image a unit's board token shows
                        (projects/token-art.md). --file uploads a png/jpg/webp to the
                        world's uploads/token-images/ and uses its URL; --image takes one
                        as is. It wins over the unit's roster and chassis art, except
                        that a player seeing a hostile through a disclosure mask still
                        gets the bare silhouette. --clear falls back to that art. Undoable.
  hp-disclosure --show|--hide
                        Per-encounter live-HP policy (combatant-information-disclosure,
                        decisions/0082): whether a fully-disclosed hostile's current HP
                        streams live to players. Encounter-level (no --combatant).
                        GM-only. Phase 1: inert — no projection reads it yet.
  move     --combatant <ref> --to <q,r> [--no-boost]
                        Move (or first-place) a token to anchor cell q,r. The
                        server validates footprint fit, occupancy (terrain-solid OR
                        another token), on-map, and the Speed budget (difficult
                        terrain costs extra); first placement is exempt from budget.
                        --via x,y[;x,y…]: take the route through those cells in
                        order, charged at its own cost (a Trampler's route never
                        crosses anyone unless --via sends it through them).
                        A rejected first placement names off-map or solid terrain;
                        an occupied cell stays generic (fog of war) — use \`place\` (--nearest).
                        When only a Boost reaches q,r, Boosts first (one undo
                        step, as the browser drag does); refused with why when
                        the unit cannot Boost. --no-boost: reject such a move.
                        --choice optIn:<name>=true answers the folded Boost's opt-in
                        riders (Rapid Burst Jump Jets' Fly).
                        A reaction offer halts the move (exit 4); answer with
                        --choice <promptId>=<option>. Covering Fire's offer also
                        lists at:x,y for each cell on the path: the move walks to
                        that cell and halts again for the shot, and re-running the
                        move with the shot prompt answered finishes it (Core p.97).
  forecast-move --combatant <ref> --to <q,r> [--via x,y[;x,y…]]
                        READ-ONLY: what the move would cause if you moved now —
                        the moves left after it, whether it needs a Boost first,
                        who a Trampler's --via route tramples (TRAMPLE: <names>),
                        Overwatch and authored move reactions (in the order the
                        room would offer them), the hostile that stops the move
                        (Engaged, its Size or larger), the hostiles you would end
                        Engaged with, and the hostiles that could reach you there
                        next turn. Sends nothing. Off-turn it forecasts a fresh
                        turn where the unit stands and prints "planning (it is
                        <unit>'s turn)". Reactions are read as the board stands now.
  forecast-attack --attacker <ref> (--target <ref> | --cell x,y) [--weapon <key>] [--profile <id>]
                  [--accuracy N] [--tech invade|<id>] [--choice p=o ...] [--viewer <slot>]
                        READ-ONLY: what the attack would roll against the target
                        before you commit it — every accuracy/difficulty source
                        (\`+1 ACC net:  Accurate +1 · Lock On +1 · soft cover −1\`),
                        the attack bonus and the defence it rolls against, hit and
                        crit chance, and the damage modifiers (Armor, AP,
                        Resistance, Immunity, Exposed, Overshield). Masked for YOUR
                        login: a hostile whose stat block you have not scanned shows
                        \`??\` and its hidden features as \`undisclosed feature\`.
                        --viewer (GM only) previews that player slot's view. Sends
                        nothing. --cell aims an area weapon at a cell and forecasts
                        every target it catches. Reactions (Brace, Valiant Aid) and
                        declared-phase choices you did not preselect (it says
                        "depends on …") are forecast as declined.
  place    --combatant <ref> --to <q,r>
                        AUTHORING placement (edit mode): drop a token on any cell its
                        footprint FITS, dropping move's Speed/path budget. Still
                        validated for grid match, on-map, solid terrain and
                        occupancy — only the reachability tier is gone; a rejection
                        names the cause (and the occupant). GM-only (a player uses
                        \`move\`).
           [--nearest [--within <n>]]
                        --nearest: if the cell doesn't fit, place at the nearest
                        cell that does (ties break in a fixed neighbour order, so
                        five places on one tile form the same cluster every run).
                        Prints the requested cell, the chosen cell and the distance
                        (--json: requested, placedAt, distance). Searches out to
                        --within cells (default 3); fails (exit 1) if none fits.
  teleport --combatant <ref> --to <q,r>
                        Teleport (teleport-and-flight-lite, RAW Core p.63): an instant
                        move to a FREE cell within the combatant's frozen
                        \`base.teleport.range\` — the third movement peer to
                        \`move\`/\`place\`. Rejects out-of-range, off-map, solid terrain,
                        an occupied cell, a
                        no-capability unit, and an Immobilized/Stunned teleporter;
                        charges a flat 1 space of move budget no matter how far
                        (seed the capability via \`edit-base --teleport-range <n>\`).
  stand-up <combatant>  Stand up from PRONE (status-movement-gates, RAW Core p.77):
                        removes Prone and zeroes the move budget, replacing the
                        standard move (no action cost, \`pos\` untouched). Rejected
                        unless the unit is the active actor, carries Prone, is not
                        Immobilized/Stunned/Shut Down/Down and Out, and has its
                        standard move UNSPENT (decisions/0065 — a unit that already
                        crawled this turn cannot stand).
  door --unit <ref> --open|--shut
                        Toggle a door's open/shut state (manual-tier, GM-only,
                        \`decisions/0067\`). \`--unit\` is any member of the door's
                        object group (or the door itself, if ungrouped) — the
                        reducer resolves the whole group and flips every LIVE
                        section in one batch. Rejects a non-door target, an
                        all-Destroyed group ("rubble has no door"), a no-op
                        toggle, or — on shut — an occupied doorway (names the
                        blocked section + cell). Author a door via \`add --object
                        <name> --door [--group <id>]\` (beside the existing
                        --size/--armor/--blocks-movement/--blocks-flight/
                        --blocks-sight/--cover flags) — --group stamps a shared
                        objectGroupId so multiple sections toggle together.
                        --blocks-flight makes an object FULL-HEIGHT (solid even to
                        a Flying mover; meaningful only with --blocks-movement).
  terrain set   --cell <q,r> --tile <id>
                        Paint a catalogue tile on a cell (replace). \`terrain tiles\`
                        lists the ids; open-ground clears the cell.
  terrain set   --cell <q,r> [--solid] [--blocks-flight] [--difficult [n]] [--blocks-sight] [--cover soft|hard] [--dangerous [--hazard <type>]]
                        Paint a CUSTOM cell carrying exactly these properties
                        (replace; not combinable with --tile). --solid blocks
                        movement; --blocks-flight makes the cell FULL-HEIGHT —
                        solid even to a Flying mover, not just pass-over
                        (meaningful only paired with --solid; the reducer drops it
                        otherwise); --difficult costs n (default 2) move budget to
                        enter; --blocks-sight blocks line-of-sight; --cover grants
                        cover; --dangerous marks the cell dangerous terrain (Core
                        p.62 — an ENGINEERING check or 5 typed damage on first
                        entry/end-of-turn), --hazard picks the damage type
                        (kinetic|energy|explosive|burn|heat|variable, default
                        kinetic). Flags fold into the same move/LoS rules as tokens
                        (dangerous is orthogonal — never changes move cost).
  terrain clear --cell <q,r>
                        Clear a cell back to open ground.
  terrain tiles         List the tile catalogue: id, name and properties.
  terrain regions [--by set|property]
                        List the terrain mechanics regions the board's overlay (O)
                        draws: each 8-connected piece of painted cells sharing
                        mechanics, with its label, cell count, bounding box and
                        label cell. --by set (default) groups cells with the same
                        property set; --by property gives one layer per property.
  terrain show          Print the terrain map (sparse — cells + edge walls). A tile
                        cell prints its name and id before its properties; a custom
                        cell prints its properties alone.
  terrain generate [--config <file.json>] [--width n] [--height n] [--seed <s>] [--dry-run]
                        [--png <file.png>] [--cell-size <n>] [--difficult f] [--soft f]
                        [--hard f] [--solid f] [--difficult-cost n] [--rock-scale n]
                        [--veg-scale n] [--marsh-scale n] [--octaves n] [--persistence f]
                        Procedurally generate a whole board from seeded Perlin noise and
                        apply it as ONE undoable batch (resize_grid + apply_terrain_map).
                        The four coverage knobs are fractions of the board (--soft 0.18 =>
                        18% of cells grant soft cover) and land on target for every seed —
                        each layer is cut at that quantile of its own noise field, not at a
                        raw noise value. --solid is nested inside --hard (same field), so an
                        impassable boulder always sits inside its own cover shelf.
                        --seed defaults to a random one and is ALWAYS echoed back: a map is
                        reproducible from its seed alone. --dry-run generates and prints
                        WITHOUT any server round-trip (the cheap way to flip through seeds).
                        --config reads any knob from a JSON file, plus authored "regions" —
                        rects with their own coverage knobs, cut against their own cells, so
                        a dense landing strip can sit inside an ordinary wilderness (see
                        cli/maps/landing-zone.mapgen.json). Explicit flags override the file.
                        --png writes a picture of the result (see "render" for why).
  render        [--out <file.png>] [--cell-size <n>] [--no-units] [--no-zones]
                        Draw the live board to a PNG: terrain, edge walls, sitrep zones and
                        every placed unit's footprint, with coordinate rulers and a legend of
                        exactly what this map contains. For a "clear" sitrep it also marks
                        WHICH cells are still obstructed — "18 cells to go" does not tell the
                        rig's driver where to drive. --out defaults to <encounterId>.png.
                        Square boards only (a hex encounter is refused, not drawn on a
                        lattice it does not live on).
  edge set   --a <q,r> --b <q,r> [--solid] [--blocks-flight] [--blocks-sight] [--cover soft|hard]
                        Set (replace) a thin wall on the shared edge between two
                        ADJACENT cells (units stand on both sides). --solid blocks
                        movement across the edge; --blocks-flight makes it a
                        FULL-HEIGHT wall — blocks a Flying mover's crossing too
                        (meaningful only paired with --solid); --blocks-sight
                        blocks LoS across it; --cover grants a low wall's cover
                        degree to a sightline crossing it (NOT paired with --solid
                        — orthogonal, unlike --blocks-flight; a fence you can shoot
                        over AND step over is still cover). Order-independent (the
                        reducer canonicalizes a/b).
  edge clear --a <q,r> --b <q,r>
                        Clear the wall on the a|b edge.
  annotate add    --kind polyline|freehand --point <x,y> [--point <x,y> ...]
                        [--color cyan|amber|pink|green] [--id <id>] [--author <slotId>]
                        Draw a VISUAL-ONLY map annotation (no LoS/movement/cover
                        effect) — a click-vertex polyline or a freehand stroke, in
                        world-px (x,y) points (NOT cell coords). --color defaults to
                        green; --id defaults to a fresh uuid; --author defaults to
                        the issuing actor (pass "none" for a GM-authored/unowned
                        stroke). This is the FIRST player-writable map primitive —
                        server-gated on authorSlotId, owner + GM erase.
  annotate remove --id <id>
                        Erase an annotation by id (owner or GM only, gated).
  annotate list         List every annotation (id, kind, color, point count, author).
  room set --id <id> --name <name> --rect <x,y,w,h> [--rect <x,y,w,h> ...]
                        (GM) Store a VISUAL-ONLY room: a named glowing floor over the
                        union of the rects (cell coords, min corner + size). A new id
                        creates it; an existing id is replaced.
  room remove --id <id> Remove a room.
  room list             List every room (id, name, rects).
  decisions             (GM) List the decisions the room is waiting on — every
                        cross-actor prompt (Brace, Overwatch, System Trauma, …) raised
                        and not yet answered, e.g. because the decider's client dropped.
  force-answer --prompt <promptId> [--option <id>]
                        (GM) Answer an outstanding decision on its absent decider's
                        behalf; --option defaults to the prompt's "decline". The parked
                        resolution then completes as one undoable command.
  resize-grid --width <n> --height <n>
                        Set the 2d-square grid's extent (the reducer is the wall —
                        out-of-range tokens/terrain are rejected, not silently dropped).
  environment --set zero_g|underwater | --clear
                        Set or clear the encounter's environment/hazard tag (GM-only).
                        Read by the effects DSL's scene_environment predicate — e.g.
                        the EVA Module's "while in a low/zero gravity or underwater
                        environment" gate.
  ground set forest-floor|dust|deck | ground clear
                        Set the encounter's map ground, or clear it back to forest
                        floor (GM-only). Art only: the board paints it under every
                        cell with no tile of its own.
  sitrep set <clear|control|escort|extraction|gauntlet|holdout|recon>
                        [--round-limit <n>] [--map-w <n>] [--map-h <n>]
                        [--zone <id>:<x>,<y>,<w>,<h>[:<kind>[:side=pc|npc][:hidden]] ...]
                        Author the encounter's sitrep (Core pp. 267-273, GM-only) —
                        builds a RAW-placed seeded SitrepConfig for <type> (4 quadrant
                        Control Zones for Control/Recon, one flagged as Recon's hidden
                        True CZ; a centered CZ for Holdout; an EDZ-fortified CZ for
                        Gauntlet; an objective + extraction zone for Escort/Extraction;
                        one centered landing zone for the homebrew Clear) and issues
                        set_sitrep. --round-limit overrides the type's RAW default round
                        limit; --map-w/--map-h override the map extent the zones are
                        seeded against (default 20x20). --zone (repeatable) REPLACES the
                        seeded geometry with authored rects — reach for it when a zone's
                        exact extent is the design rather than a reasonable default (kind
                        defaults to the type's own: clear|control|deploy_pc|deploy_enemy|
                        extraction|ingress|objective; escort/extraction must name one;
                        an empty kind "::" takes the default). Trailing flags set a
                        deployment zone's side=pc|npc and mark Recon's GM-only True CZ
                        hidden (e.g. --zone "cz-nw:2,2,4,4::hidden").
                        NOTE: "clear" is the homebrew
                        seventh type (flatten the landing zone) and has NO round limit -
                        its clearance read is the whole clock.
  sitrep show           Print the encounter's authoritative sitrep (zones, kinds,
                        round limit) — or "no sitrep (deathmatch)" when unset.
  sitrep status         Print sitrepStatus (phase active|decided, winner, scores,
                        roundsRemaining) — the pinned victory-condition read (Core
                        pp. 267-273). Unset sitrep reads the deathmatch verdict (one
                        side wiped out); a set sitrep dispatches by type. Read-only.
  sitrep spawn-objective [--size <n>] [--combatant-id <id>] [--name <name>]
                        Spawn the Escort/Extraction Objective (Core pp. 269-270:
                        Evasion 10, E-Def 10, 0 Armor, 10 HP x SIZE) and link it via
                        sitrep.objectiveId, in ONE atomic batch command (add_combatant
                        + set_sitrep). Requires an escort or extraction sitrep already
                        set. --size defaults to 1 (RAW SIZE 1/2-2). Movement onto the
                        board is the existing move/place verbs, not this one.
  sitrep link-objective <combatantId>
                        Point sitrep.objectiveId at a combatant that ALREADY exists
                        (the twin of spawn-objective, which brings a new one into
                        being). This is how the Clear sitrep's terraforming rig - an
                        NPC spawned by "encounter add --npc" - is wired as the loss
                        condition the engine reads. Rejects an unknown id.
  sitrep clear          Clear the sitrep back to deathmatch (set_sitrep null). NOTE:
                        this is the sub-action; "sitrep set clear" is the Clear TYPE.
  scene save <name>     Save the active encounter's terrain layer (cells + walls +
                        radius) as reusable preset <name> in <world>/scenes/. GM-only
                        (--host-key / LVTT_HOST_KEY). Needs a server with a world folder.
  scene load <name>     Load preset <name> into the active encounter — replaces the
                        whole terrain map in ONE undoable step (apply_terrain_map).
  scene ls              List saved terrain presets.
  scene rm <name>       Delete preset <name> (GM-only).
  los      --from <ref> --to <ref>
                        Query footprint-folding LoS + cover between two PLACED
                        combatants: visible/blocked and cover degree (none/soft/
                        hard), folding sight across both Size footprints through
                        the live terrain + edge layers.
  measure  --from <ref|x,y> --to <ref|x,y>
                        Distance in spaces between two ends, counted exactly as
                        range is (a unit measures from its nearest footprint
                        edge; x,y is one cell), plus line of sight and cover as
                        los reports them. Prints the nearest cell pair and the
                        counted cells. Read-only.
  suggest <unit> [--k <n>] [--packs <dir>]
                        unit-ai Phase 2 advisor — READ-ONLY (never submits an
                        intent). Fetches the live authoritative state, runs the
                        \`@lancer-vtt/ai\` utility advisor for <unit>'s current
                        activation, and prints the top-<n> (default 5) ranked
                        (move, attack) plans: hit %/E[dmg]/the per-term
                        evaluator breakdown, PLUS the exact \`lvtt encounter\`
                        verb(s) that would execute each plan verbatim (every
                        emitted plan already passed the same legality ladder
                        the room enforces). --packs resolves the compendium the
                        acting unit's granted actions need (same as npc-info).
  autoplay <unit> [--max-steps <n>] [--packs <dir>]
                        unit-ai Phase 3.1/3.2 receding-horizon driver —
                        MUTATING. Repeatedly asks the advisor for <unit>'s best
                        next (move, attack) plan, submits it over ws, observes
                        the AUTHORITATIVE broadcast (real dice), and re-plans —
                        until the activation ends (end-turn). Along the way,
                        answers Brace/interception, Overwatch checkpoint, and
                        variable-damage-type prompts in-loop (Phase 3.2's
                        policy). Only exits 0 if end-turn was actually reached
                        with zero rejections; an unhandled prompt class exits 4
                        (needs a decision), a rejection or the unit not being the
                        acting combatant exit 1. Every \`lvtt encounter\` verb
                        authenticates as the GM today, so this can drive ANY
                        unit's activation (the ownership gate is untouched).
  autoplay --side <pc|npc> [--max-steps <n>] [--max-activations <n>] [--packs <dir>]
                        unit-ai Phase 3.3 activation-pick — MUTATING. Drives
                        <side>'s activations this round: picks which of
                        <side>'s still-activatable units to activate next (a
                        thin argmax over each candidate's own best plan —
                        \`pickActivation\`, NOT a search over activation order),
                        activates it, then autoplays that unit's whole
                        activation before picking again. Stops the moment
                        control genuinely passes away from <side> (RAW
                        alternates per-activation, not per-side-block — a side
                        only strings several in a row when the OTHER side has
                        nothing left to activate). Exits 0 only when every
                        activation this call made reached end-turn cleanly.
  autoresolve [--think-ms <n>] [--packs <dir>]
                        combat-autoresolution Phase 2.3 watchable auto-play —
                        MUTATING. Drives BOTH sides of the whole match to a
                        decided/inconclusive outcome (\`@lancer-vtt/ai\`'s
                        \`runMatch\`), authenticating as the GM (a single
                        GM-bound socket drives every combatant on both sides).
                        --think-ms (default 800, or \`LVTT_THINK_MS\`) paces a
                        delay before each submission for a watchable cadence —
                        \`--think-ms 0\` runs at full ws-round-trip speed.
                        Prints a per-submission trace line as the match
                        progresses; spectate the same fight live in
                        COMBAT.app, no extra setup. Exits 0 for a clean
                        decided/inconclusive outcome, non-zero (a real
                        engine/policy bug — never a tolerated result) if the
                        match's watchdog aborts it.
  simulate [--seed <n>] [--packs <dir>] [--n <N>] [--policy-noise <eps>]
                        combat-autoresolution Phase 3.2 headless instant-
                        resolve — READ-ONLY on the room. Fetches the room's
                        CURRENT combatant setup once, then runs the fight(s)
                        entirely off-line via \`@lancer-vtt/ai\`'s direct-
                        referee \`MatchHandle\` (no ws round-trips mid-match,
                        no pacing) — the SAME \`runMatch\` core \`autoresolve\`
                        uses, just over the headless handle instead of the
                        ws-client one. Never submits back to the room, so
                        the live room is untouched regardless of outcome.
                        Without --n: ONE fight. --seed seeds
                        \`seededDiceSource\` for a byte-reproducible run;
                        omitted, a random seed is minted and printed so the
                        run can be reproduced after the fact. Exits 0 for
                        decided/inconclusive, non-zero for an aborted
                        (watchdog) outcome.
                        With --n <N> (combat-difficulty Phase 2.4): a
                        Monte-Carlo sweep of N fights off the SAME room
                        snapshot, aggregated into a report — P(PC win) with
                        a Wilson 95% CI, the full 5-way outcome breakdown
                        (pc_win/npc_win/draw/inconclusive/aborted, never
                        collapsed), rounds-to-resolution, and per-side
                        attrition (mechsDestroyed/hpDamage/structureDamage/
                        stressDamage/repairCapSpent/repairsToRestore) as
                        mean + p10/p50/p90. A bare --n (no count) uses the
                        measured default of 60 runs (Phase 2.5) — sized to
                        land the sweep in ~30-60s on the benchmark machine;
                        crank --n <N> up explicitly for a slower,
                        higher-confidence (tighter Wilson CI) run.
                        --seed becomes the sweep's
                        master seed (omitted, minted + printed, same as
                        above). --policy-noise <eps> (a float in [0,1])
                        switches the policy axis to epsilon-greedy noise;
                        omitted, both sides play the deterministic default
                        policy. The report ALWAYS states the mode/eps and a
                        policy-relative honesty note (estimates are only as
                        good as the bot — treat as comparative, not
                        absolute), and prints the aborted count LOUDLY when
                        nonzero (a watchdog abort is a validation FAILURE,
                        excluded from the win-rate). --json emits the same
                        aggregates plus the run config (mode/eps/master
                        seed). Exits non-zero if any run aborted.
  order    --combatant <ref> [--combatant <ref> ...]
                        Replace the turn order (a permutation of all combatants).
  attack <attacker> <target> [--also <target> ...] [--weapon <id>] [--profile <id>] [--mode melee|ranged] [--accuracy <n>] [--choice p=o ...] [--site <cell> ...] [--overwatch] [--tech [invade|<id>]] [--push]
                        RESOLUTION verb (combat-engine). Sends an attack INTENT;
                        the SERVER resolves it (rolls the dice), applies + logs the
                        resolved outcome, and broadcasts. Reports hit/miss + the
                        target's HP drop. A Blast/Burst/Line/Cone weapon that catches
                        MORE THAN ONE target (--cell aims at the template's origin)
                        reports a tally line plus one HIT/CRIT/MISS line per target —
                        never a single line naming one target for a cross-target total.
                        --accuracy is net accuracy(+)/difficulty(−).
                        --profile names a multi-profile weapon's firing mode (else the
                        weapon's overlay 'select' picks it by state). --mode picks
                        ranged or melee for a weapon that can be either (the Ram
                        Cannon); absent, it is melee within Threat and ranged beyond,
                        and the other mode is refused for the rest of the turn.
                        --choice p=o
                        scripts an on-hit 'choose' decision (repeatable). --site <cell>
                        (repeatable, in order) places the sections an attack-fired area
                        deploy creates (Earthshaker Shells' two hard-cover segments,
                        free spaces within Burst 3 of the targeted space); absent or
                        illegal, the attack stops on a prompt listing the free cells
                        and nothing lands. --also <target> (repeatable) adds
                        targets for a weapon that attacks several at a time (the
                        Sharanga Missiles' two); each is range- and LoS-checked, and
                        the attack rolls damage once. The action
                        economy (A5) is ENFORCED once a turn is sequenced: an attack is a
                        Quick action (1 of 2 points); an out-of-turn / over-budget intent
                        is rejected. --overwatch fires it as a REACTION (spends a per-round
                        reaction, not a point; requires the target in threat range). --tech
                        fires a TECH attack (d20 + Tech Attack vs E-DEFENSE; --tech invade
                        (or --weapon act_invade) runs INVADE: 2 heat + FRAGMENT SIGNAL →
                        Impaired+Slowed; a bare --tech is Invade). A system-granted tech
                        attack takes its composite id (--tech ms_markerlight:0, or --tech
                        --weapon ms_markerlight:0): 'show' lists them under the unit as
                        "tech attacks:", and a wrong id is rejected with the unit's legal
                        tech-attack ids. --tech <id> with a different --weapon is rejected.
                        --weapon act_ram runs RAM (a melee attack vs Evasion, no damage):
                        on a hit the target is knocked PRONE and is the SAME Size or smaller
                        (a larger target is rejected); --push also knocks it back 1 space.
                        --weapon act_grapple runs GRAPPLE (a melee attack vs Evasion, no Size
                        gate, no damage): on a hit both parties are Grappled + Engaged.
                        --weapon act_improvised_attack runs IMPROVISED ATTACK (Core p.71) — a
                        FULL action (2 of 2 points), melee vs Evasion, no Size gate, no weapon
                        needed: on a hit, 1d6 kinetic damage.
  force <verb> ...      GM OVERRIDE (gm_force): runs any action verb past every rule check
                        — out of turn, no actions left, spent Loading or Limited, out of
                        range or sight, Stunned/Jammed/Immobilized, past its Speed. E.g.
                        force attack <attacker> <target> --weapon <id>, force barrage ...,
                        force hide <actor>, force activate <actor> <system>, force move
                        <unit> <x,y>, force grapple-release <actor>. Only structure is
                        checked (units on the map, the gear carried, a route and a cell to
                        stop on). Costs: on the unit's own turn the action is spent
                        (floored at 0); off its turn nothing is spent. Loading and charges
                        are consumed, Heat (Self) lands, reactions (Overwatch, Brace) and
                        mines still fire, and the result is marked GM OVERRIDE. Refused for
                        a verb that sends a command, a reaction (--overwatch) or an end of
                        turn, and for the pilot-bridge verbs (mount, jockey, ride, eject…),
                        Boost and Prepare. GM-only.
  barrage <attacker> --weapon <w> --target <ref>|--cell x,y --mounts <m>,<m> [--also <ref> ...] [--profile <p>] [--accuracy <n>] [--toward x,y] [--site x,y ...] [--choice p=o ...] [--react-toward x,y]
                        BARRAGE — ONE shot of the mech FULL ACTION, roll-as-you-assign:
                        a single weapon at a single target, resolved + committed NOW
                        (its own to-hit + damage, like a Skirmish). The authority
                        AUTO-DETECTS opener (charges the Full action, opens the
                        mid-attack lock) vs continuation (no second charge) off the
                        synced lock; it gates per-shot legality (weapon-on-loadout /
                        not-already-fired / Superheavy-fires-alone / committed mount) + range,
                        and AUTO-CLOSES when no legal attack remains. Repeat the verb
                        for the second weapon; the mid-attack actor can't move /
                        Overcharge / take free actions until it closes. --choice p=o
                        scripts a decision (variable damage type, Lock On consume);
                        --react-toward x,y answers a SPATIAL one raised by this shot's
                        own declared-phase clause (t_hunter:1's "fly up to 3" Lunge,
                        t_siege_specialist:2's Impact) — same flag as attack's.
                        --cell x,y aims the shot at a bare cell instead of --target
                        (an area weapon's origin, as attack --cell); --toward and
                        --site are attack's too. A SUPERHEAVY
                        weapon fires ONLY here — attack/Overwatch refuse it. A
                        Skirmish (a plain "attack") opens this SAME lock instead, only
                        when its weapon's mount carries another weapon that can still
                        fire (either order; the Main is always the primary) — fire it
                        with a second "attack" naming that weapon.
                        --mounts (required on the opener) commits its mounts (mount key
                        "mount:1", bare index "1", or any weapon ref for that weapon's
                        mount): one or two, a Superheavy's alone. Later shots must fire
                        weapons on them, in any order, and may omit it; the lock
                        auto-closes once every fireable weapon on them fired.
  end-attack <attacker>  END ATTACK — abandon-after-one: close the in-progress
                        attack's lock (no resolution, no further charge). Only needed
                        for a two-weapon Barrage that fired one weapon and won't fire
                        the second, or a lock-open Skirmish declining its one eligible
                        Aux rider; one-weapon / Superheavy Barrages (and the common
                        Skirmish) auto-close on their own.
  stop-as-skirmish <attacker>
                        STOP FIRING — end a Barrage that fired on ONE mount only and
                        keep it as a Skirmish: the Full spend becomes a Quick (one
                        action back), Skirmish is marked used and Barrage is not.
                        Rejected once weapons on both mounts fired (use end-attack) or
                        if this turn already Skirmished. Undo restores the Barrage.
  stabilize <actor> --primary <cool|patch> [--secondary <reload|clear-burn|clear-condition|end-save-effect>] [--status <name>]
                        STABILIZE — the mech self-maintenance FULL ACTION (deterministic,
                        no dice). --primary cool clears all heat + removes Exposed; --primary
                        patch spends one Repair from the Repair Cap to restore ALL HP (REJECTED
                        at 0 repairs). --secondary then picks one: reload (Loading weapons —
                        no-op stub until weapon-state lands), clear-burn, clear-condition, or
                        end-save-effect; the latter two name it via --status <name>. Both
                        choices ride one round-trip; charged + undone as one Full action.
  overcharge <actor>    OVERCHARGE — the mech reactor push (RAW, once per turn). Takes
                        escalating self-heat (1 / 1d3 / 1d6 / 1d6+4, advancing each use,
                        resetting on a full repair) through the Overheating path, and grants
                        +1 Quick action this turn. Mech-only (NPCs cannot); on the actor's own
                        turn; a second Overcharge the same turn is rejected. Undone as one unit.
  hide <actor>          HIDE — the stealth QUICK ACTION. Sends a HIDE intent; the SERVER
                        auto-checks the cover precondition off the live LoS/cover geometry —
                        if the unit is in the open (any hostile has a clear line with no cover)
                        it's REJECTED — and on success lands the Hidden targeting-gate status.
                        Hidden clears when the unit attacks/forces a save, or at its own
                        turn-end if it's exposed. GM override: force hide <actor>.
  disengage <actor>     DISENGAGE — the movement-immunity FULL ACTION (movement-engagement).
                        Sends a DISENGAGE intent; the SERVER charges the Full action (2 points,
                        no legality gate) and lands a Disengaged status (expires at the actor's
                        OWN turn end) that suppresses the engagement mid-move stop for the rest
                        of this turn AND rejects a reaction attack targeting the actor. Engaged
                        (the adjacency status + its ranged Difficulty) is NOT suppressed.
  shutdown <actor>      SHUT DOWN — the reactor self-shutdown QUICK ACTION
                        (shutdown-bootup-selfdestruct). Sends a SHUTDOWN intent; the SERVER
                        clears all heat + Exposed, ends every TECH-CAUSED status (a
                        structure-caused Impaired from Glancing Blow survives), and lands the
                        composite Shut Down status (Stunned indefinitely + hard immunity to
                        ALL tech actions/attacks, including allied) until a bootup. No legality
                        gate — always legal to take.
  bootup <actor>        BOOT UP — the reactor restart FULL ACTION (shutdown-bootup-selfdestruct).
                        Sends a BOOTUP intent; the SERVER removes the Shut Down status — that's
                        the whole action — REJECTED if <actor> isn't currently Shut Down
                        (nothing to boot up). The one action a shut-down mech may still take.
  engage-compcon <actor>
                        ENGAGE COMP/CON — the PROTOCOL (0 action points) handoff of a mech's
                        turn to its own COMP/CON (ai-cascade-subsystem, Core Book p.71). Sends
                        an ENGAGE-COMPCON intent; the SERVER lands the "COMP/CON Engaged"
                        status — REJECTED if <actor> carries no COMP/CON-class system, or is
                        already Engaged (idempotent — a protocol you've already run). While
                        Engaged, the pilot's talents and core bonuses don't apply (Core p.106);
                        the player drives the mech through the normal verbs.
  take-back-compcon <actor>
                        TAKE CONTROL BACK from COMP/CON — a PROTOCOL (Core p.106). The SERVER
                        removes "COMP/CON Engaged" — REJECTED unless it is the start of
                        <actor>'s own turn (nothing spent yet), on a later turn than the
                        Engage, with its pilot aboard.
  self-destruct <actor> [--at 1|2|3]
                        SELF-DESTRUCT — the reactor self-destruct QUICK ACTION
                        (shutdown-bootup-selfdestruct). Sends a SELF-DESTRUCT intent; the SERVER
                        arms (or re-arms) the meltdown countdown to --at turns (default 1). The
                        countdown ticks down at this mech's OWN next activate-unit and, once it
                        reaches 0, the BURST-2 meltdown blast fires at THAT turn's END (AGILITY
                        save, 4d6 explosive, half on a save). Re-issuing re-arms.
  dismount <mech> --to <cell>
                        DISMOUNT — the pilot-ejection FULL ACTION (pilots-on-foot-combat,
                        RAW p.70). Sends a DISMOUNT intent; the SERVER spawns the on-foot pilot
                        from the mech's frozen pilot block at the adjacent --to cell (REJECTED —
                        before any dice — if it isn't a free adjacent space), lands Unpiloted on
                        the mech (partnered to the new pilot), stamps the pilot as activated
                        for the round (can't also take a fresh turn this round), and ENDS the
                        mech's turn. Unlike shutdown/bootup, REACHES the generic status-legality
                        wall — a Stunned/Shut-Down mech may still Dismount (RAW p.78).
  eject <mech> --to <cell>
                        EJECT — the pilot-ejection QUICK ACTION (pilots-on-foot-combat,
                        RAW p.70). Sends an EJECT intent; the SERVER spawns the on-foot pilot at
                        --to (within fly 6, occupancy-checked), lands Unpiloted + Impaired on
                        the mech plus the Eject lockout (REJECTED if already locked out — a
                        Full Repair clears it), stamps the pilot as activated, and ENDS the
                        mech's turn. Reaches the same generic status-legality wall as dismount.
  mount <pilot> --mech <ref>
                        MOUNT — the on-foot pilot's own FULL ACTION (pilots-on-foot-combat,
                        RAW p.70). Sends a MOUNT intent; the SERVER verifies --mech is this
                        pilot's OWN Unpiloted mech (the Unpiloted status's partner) and adjacent
                        (REJECTED otherwise), clears Unpiloted, stamps the mech as activated
                        (the double-activation guard), and removes the pilot combatant. Routed
                        off early like bootup — never reaches the status-legality wall (a
                        Stunned MECH can't initiate its own mounting).
  reload <pilot> [--weapon <id>]
                        RELOAD — the on-foot pilot's own QUICK ACTION (pilots-on-foot-combat,
                        RAW p.75). Sends a RELOAD intent; the SERVER clears the named
                        (--weapon, a weapon instance key — see attack --weapon) or, absent
                        --weapon, the pilot's FIRST Loading weapon's loaded:<key> resource back
                        to true absence (weapon-tag-mechanics's shape). REJECTED (no dice drawn)
                        if <pilot> isn't a pilot, carries no matching Loading weapon, or that
                        weapon is already loaded. Reaches the generic status-legality wall like
                        dismount/eject (unlike mount/bootup) — once per turn.
  search <actor> <target>
                        SEARCH — the stealth-countering QUICK ACTION (opposed-check-primitive).
                        Sends a SEARCH intent; the SERVER hard-rejects (before any dice) on
                        budget -> the searcher's SENSORS range -> LINE OF SIGHT, then draws the
                        RAW opposed contest (1d20 + systems vs 1d20 + agility, the initiator
                        wins ties) non-interactively. On a searcher win or tie the target's
                        Hidden status clears; both rolls are always recorded (win or lose).
                        Searching a non-Hidden target is a legal no-op (reveals nothing).
  deploy-drone <actor> --to <cell> [--name <name>] [--combatant-id <id>]
                        DEPLOY-DRONE — the owner's economy-gated QUICK ACTION (drones-and-mines,
                        RAW p.105). Sends a DEPLOY-DRONE intent; the SERVER hard-rejects (before
                        any spawn) on budget -> placement (an adjacent FREE cell), then mints a
                        fresh SIZE-1/2 drone controlled by the SAME slot that controls <actor>
                        and splices it in alongside the Quick-action spend.
  deploy-mine <actor> --to <cell> (--gear <pilot-gear-id> | --radius <n> --damage <n>
  [--damage-type kinetic|energy|explosive] [--save-axis <label> --save-dc <n>])
  [--name <name>] [--combatant-id <id>]
                        DEPLOY-MINE — the owner's economy-gated QUICK ACTION (drones-and-mines,
                        RAW p.106; --gear added LL0 authorable-tag-facets Phase 4a). Sends a
                        DEPLOY-MINE intent; the SERVER hard-rejects on budget -> placement (an
                        adjacent free cell, ALSO not adjacent to another mine), then mints a
                        fresh HIDDEN mine with mineProfile.deployedBy AND controllerSlotId both
                        stamped server-side from <actor> (never the wire). --gear <id> (e.g.
                        pg_thermite_charge) derives the detonation payload from that pilot-gear
                        item's OWN compendium data server-side instead of --radius/--damage/etc.
  detect-mine <actor>    DETECT-MINE — the searcher's QUICK ACTION (drones-and-mines, RAW p.106).
                        Sends a DETECT-MINE intent carrying NO mine id — an AREA-shaped
                        SYSTEMS-vs-DC sweep within <actor>'s own SENSORS; the SERVER resolves
                        against full authoritative state and reveals whatever concealed mine
                        qualifies on a pass. A failed sweep's player-visible output is identical
                        whether or not a hidden mine is in range (no detection oracle).
  detonate-mine <actor> <mine>
                        DETONATE-MINE — the deployer's own REMOTE-detonation QUICK ACTION
                        (thermite-charge-deploy-path, RAW p.106: "This charge must be remotely
                        detonated as a quick action"). Sends a DETONATE-MINE intent; the SERVER
                        verifies <mine> is a LIVE mine <actor> itself deployed (only the
                        deployer may detonate — no adjacency/range gate, unlike disarm), then
                        fires the SAME detonation burst the proximity-trigger sweep uses and
                        spends the mine unconditionally.
  disarm-mine <actor> <mine>
                        DISARM-MINE — the disarmer's QUICK ACTION (drones-and-mines, RAW p.106).
                        Sends a DISARM-MINE intent; the SERVER checks adjacency then draws a
                        SYSTEMS-vs-DC check. A pass removes the mine cleanly; a FAIL detonates it
                        (the identical burst, centered on the mine, catching the disarmer).
  grapple-break <actor>  GRAPPLE-BREAK — the Grapple defender's contested-HULL QUICK ACTION
                        (grapple-action). Sends a GRAPPLE-BREAK intent; the SERVER reads
                        <actor>'s Grappled.partner off its own statuses (REJECTED if not
                        Grappled), then draws 1d20 + hull vs 1d20 + hull (the breaker/initiator
                        wins ties) non-interactively. On a breaker win or tie, Grappled clears
                        on BOTH parties; on a loss the grapple persists (still recorded).
  grapple-contest <actor>  GRAPPLE-CONTEST — the same-Size turn-start contested-HULL TIEBREAK
                        (grapple-drag-movement, RAW-free). Sends a GRAPPLE-CONTEST intent; the
                        SERVER hard-rejects (before any dice) unless <actor> is ACTING, Grappled
                        with a resolvable SAME-Size partner, and hasn't spent anything yet this
                        turn, then draws 1d20 + hull vs 1d20 + hull (the dispatcher/initiator
                        wins ties). The winner is (re-)stamped Grapple Dominance (persists until
                        a repeat contest or the grapple ends); the loser's grapple-caused
                        Immobilized re-syncs. Either party may dispatch it.
  grapple-release <actor>  GRAPPLE-RELEASE — the Grapple attacker's unconditional FREE ACTION to
                        end a grapple it initiated. No roll; clears Grappled on both parties.
                        REJECTED if <actor> did not initiate the grapple (the defender must
                        grapple-break instead). GM override: force grapple-release <actor>
                        ends ANY grapple <actor> is party to.
  jockey <actor> <target>
                        JOCKEY — the on-foot pilot's contested-GRIT FULL ACTION attach against
                        an adjacent enemy mech (pilots-on-foot-combat, RAW p.75). Sends a
                        JOCKEY intent; the SERVER draws 1d20 + hull (GRIT) vs 1d20 + hull (the
                        rider/initiator wins ties) non-interactively. On a rider win or tie,
                        pairs Jockeying (<actor>) / Jockeyed (<target>) and assigns the
                        rider's position onto the mech's cell (never move_token). On a loss the
                        attempt fails; the contest is always recorded.
  jockey-menu <actor> --choice distract|shred|damage [--choice <prompt>=<option>]
                        JOCKEY-MENU — a jockeying rider's repeatable FULL ACTION (RAW p.75).
                        Sends a JOCKEY-MENU intent; the SERVER reads <actor>'s carrier off its
                        own Jockeying.partner and applies --choice: distract (Impaired +
                        Slowed on the carrier until its next turn ends), shred (2 heat), or
                        damage (4 kinetic, armor-mitigated like an ordinary hit — may destroy
                        the carrier, which chains its own destruction consequences).
                        damage can drive the carrier to a STRUCTURE CHECK, whose System Trauma
                        row asks the CARRIER's owner which mount or system is destroyed
                        (RAW p.80). That halts the resolution and applies nothing; re-run with
                        an extra --choice <promptId>=<optionId> to answer it. The two readings
                        of --choice are told apart by the '=' — a menu word never has one.
  ride <actor> <target>
                        RIDE — the on-foot pilot's consent-based allied MOUNT FULL ACTION
                        against an adjacent, SAME-SIDE willing ally mech (allied-mech-riding,
                        RAW p.70). Sends a RIDE intent; structurally Jockey's sibling with the
                        side gate INVERTED (same-side required, not mismatch) and NO contest —
                        the SERVER attaches unconditionally (no dice). Pairs Riding (<actor>) /
                        Ridden (<target>) and assigns the rider's position onto the mech's cell
                        (never move_token). REJECTED for a hostile/mismatched-side mech, a
                        non-adjacent target, a non-mech/self target, or a carrier that already
                        has a rider.
  ride-dismount <actor> --to <cell>
                        RIDE-DISMOUNT — the riding rider's own explicit allied-DISMOUNT FULL
                        ACTION (allied-mech-riding, RAW p.70: "you are placed in an adjacent
                        space -- if there are no free spaces, you cannot DISMOUNT"). Sends a
                        RIDE-DISMOUNT intent; the SERVER reads <actor>'s carrier off its own
                        Riding.partner, checks --to is adjacent to the carrier with a free
                        Size-0.5 footprint (REJECTED before any dice otherwise), clears
                        Riding/Ridden, and assigns <actor>'s position onto --to (never
                        move_token -- spends no movement budget).
  shake-off <actor>
                        SHAKE-OFF — the Jockeyed carrier's own contested-HULL FULL ACTION to
                        throw off its rider (RAW p.75). Sends a SHAKE-OFF intent; the SERVER
                        reads <actor>'s rider off its own Jockeyed.partner and draws
                        1d20 + hull (the carrier/initiator wins ties) vs 1d20 + hull (GRIT)
                        non-interactively. On a carrier win or tie, both Jockeying/Jockeyed
                        markers clear; on a loss the ride persists (still recorded).
  activate <actor> <action> [--target <ref>] [--toward x,y] [--choice p=o ...]
                        RESOLUTION verb (effects-engine — the 'action' kind). Sends an
                        ACTIVATE intent; the SERVER gathers the named overlay action off
                        <actor>, interprets its effect into resolved steps, applies +
                        logs + broadcasts. <action> is the overlay entity id (an item/
                        system/core-bonus id, e.g. cb_overpower_caliber). --target binds
                        the action's target; --choice p=o scripts a 'choose' (repeatable),
                        or a character pick with p=<combatant id> (Impale's target);
                        --toward x,y answers a move's direction (Charge, Impale).
  quick-tech <actor> <option> --target <ref> [--accuracy <n>] [--choice p=o ...]
                        QUICK TECH — the RAW choose-one tech menu (Core p. 67). <option> is
                        one of: scan | lock_on | invade | bolster. The menu routes each to its
                        existing resolver: invade → a TECH attack (vs E-DEFENSE → FRAGMENT
                        SIGNAL; --choice invade_option=fragment_signal); lock_on / bolster /
                        scan → an ACTIVATE of act_lock_on / act_bolster / act_scan (a
                        successful Scan sets the target's disclosure to full — a real,
                        undoable reveal, Sensors-range + LoS gated). --target binds the
                        option's target.
  full-tech <actor> --tech <option>:<target>[:acc] [--choice p=o ...]
                        FULL TECH — the mech FULL ACTION: take TWO Quick Tech
                        options (Core p. 71) — may repeat the same one (e.g.
                        bolster+bolster) — resolved SEQUENTIALLY, one pick per call
                        (mirrors barrage): run this verb once per pick, the authority
                        auto-detects opener (charges the Full action) vs continuation
                        (no second charge) off its mid-attack lock; end-attack abandons
                        after one. --tech names an option (scan | lock_on | invade |
                        bolster), a target (id/name), and an optional accuracy. Each pick
                        routes through the Quick Tech menu to its existing resolver.
                        --choice p=o scripts this pick's decision (e.g.
                        invade_option=fragment_signal).
  edit-base --combatant <ref> [--weapon <id>] [--max-hp <n>] [--save <n>  # the save ROLL BONUS, not the DC] [--armor <n>] [--teleport-range <n>] [--persist-to-base [--pilot <ref> --mech <n> --mount <i> --slot <i>]]
                        GM-only: edit a combatant's frozen combat base (add a
                        weapon and/or change maxHp/save/armor), re-clamping current
                        into the new bounds. --persist-to-base ALSO equips the
                        weapon to the source mech in the local roster.
                        --teleport-range <n> seeds/replaces the frozen
                        \`base.teleport = { range: n }\` capability
                        (teleport-and-flight-lite Phase 1) — v1's CLI/spawn-stub
                        seed path for the teleport range wall (real teleport-gear
                        authoring is deferred). --teleport-range 0 clears it.
  commit [--mech <combatant>]
                        Commit printed mechs' post-fight state (HP/Structure/Stress +
                        Repair Cap remaining) back to the roster — for every committable
                        mech, or just --mech <combatant>. A mech that ended destroyed is
                        committed too — a "destroyed: wreck|vaporized" marker instead of
                        the track fields (roster restore-wreck / reprint clear it; a
                        destroyed printed mech can't be redeployed). Skips (warns, never
                        faults) an NPC, a non-printed combatant, or a dangling source.
                        Explicit + separate from any end-encounter step. One roster
                        batch: 'roster undo --commit <encounter>' reverts all of it.
                        Committing an encounter again warns "already committed at
                        <iso>" and still commits (it overwrites Repairs spent since).
  end [--commit [--mech <combatant>]]
                        END COMBAT: mark the fight over (GM-only). A fight on the
                        table leaves it for Narrative; afterwards turn/activation/action commands and every attack,
                        tech or move intent are REJECTED, while GM edits (HP, statuses,
                        place/move, terrain) still apply. show reads COMBAT OVER.
                        --commit runs commit first and ends only if it landed. 'undo'
                        or 'reopen' resumes the fight ('reopen' also puts it back on
                        the table).
  reopen                REOPEN COMBAT: clear the fight-over marker (GM-only); turn
                        commands and intents apply again. Rejected while the fight is
                        live. Works whatever the GM has done since the end.
  activate-unit <combatant>
                        RAW activation — START a unit's turn (decisions/0034 Tier-1).
                        Resets its action budget (A5) and ticks its turn-start hooks
                        (save_ends re-save, reactor-meltdown countdown). HARD-ENFORCED:
                        rejected unless nobody is mid-turn and the unit is alive,
                        un-acted, and on the ACTIVE side. Off-side activation is a
                        GM-only 'set-activation' override, not a play command.
                        (Distinct from 'activate', which fires an action.)
  end-turn <combatant>  RAW activation — END a unit's turn (decisions/0034 Tier-1).
                        Ticks its end-of-turn hooks (marked burn, target_next_turn_end
                        status expiry) and flips the active side (uneven sides finish
                        consecutively). HARD-ENFORCED: rejected unless that unit is the
                        one currently mid-turn.
  boost <combatant> [--choice optIn:<name>=true ...]
                        RAW Boost (Quick action) — grant the active unit +Speed of move
                        budget on top of its standard move (raw-movement-enforcement).
                        Charges 1 action point. HARD-ENFORCED: rejected unless that unit
                        is the active actor and a Quick action remains. May Boost more
                        than once a turn, action economy permitting. --choice answers
                        Boost's opt-in riders (a Mobility Hardsuit's or Rapid Burst
                        Jump Jets' Fly); unanswered, they decline.
  action-use <combatant> --id <actionId> --grain round|scene [--max N]
                        action-usage-limits Phase 2 — spend a per-round or per-scene
                        action use (decisions/0072). The Phase 2 PROOF vehicle for the
                        round/scene grains of the shared usage predicate; --id is a
                        synthetic action key until Phase 3/4 wire real weapon
                        Limited/granted-action content through it. --max defaults to 1.
                        HARD-ENFORCED: rejected past --max for --id this round (cleared
                        by end-round) or this encounter (scene — never cleared mid-fight).
  prepare <combatant> --readied <actionId> --trigger "<text>" [--weapon <id>] [--mount <id>]
                        RAW Prepare (Quick action, Core pp. 71-72) — ready any OTHER quick
                        action (skirmish/ram/boost/grapple/hide/search/quick_tech) with a
                        freeform trigger; counts as taking the readied action (checked NOW:
                        1 Quick point + its once-per-turn ledger stamp, the Ordnance window
                        + Loading gate when --weapon names an attack, status legality).
                        While held the preparer cannot move, act, or take reactions —
                        release/lapse is Phase 2. HARD-ENFORCED.
  drop-prepare <combatant>
                        Voluntarily drop a held action, lifting the lockout early. A no-op
                        when nothing is held.
  end-round             RAW activation — open the next round (decisions/0034 Tier-1).
                        HARD-ENFORCED: rejected unless nobody is mid-turn and no able
                        un-acted units remain. The new round opens on the side that did
                        NOT take the last turn (RAW p.60 cross-round alternation) and
                        refills the per-round reaction ledger.
  set-activation --side <pc|npc> [--activating <combatant>] [--round <n>]
                 [--activated <ref,...>] [--reactions-spent <ref,...>]
                 [--actions <n>] [--move <n>] [--action-uses <id,...>]
                 [--spent-actions <n>] [--spent-move <n>]
                        GM Tier-2 OVERRIDE (decisions/0034): force the activation state
                        wholesale, bypassing all hard-enforced legality (the GM escape
                        hatch). --side sets the active side; --activating marks a unit
                        mid-turn (omit → nobody); --round overrides the round counter.
                        --activated REPLACES who has already acted this round ("" for
                        nobody); --reactions-spent makes exactly those units' reactions
                        spent (others refreshed). --actions / --move / --action-uses set
                        the acting unit's remaining budget and its used once-per-turn
                        ids (need --activating; omitted → a fresh budget). A forced
                        budget records what the unit already spent this turn (so
                        Ordnance/Protocol windows stay shut): --spent-actions /
                        --spent-move set it, else it is 2 − actions and speed − move.
                        Omitted flags keep the live value. GM-only. Also the lossless inverse of the
                        gameplay commands.
  undo                  Undo this client's last encounter command (incl. an attack).
  redo                  Redo this client's last undone command.
  drive                 Hold ONE /ws/encounter socket open for the whole fight instead
                        of the usual one-shot connect/command/exit: read NDJSON ops
                        from stdin, write NDJSON events to stdout (one line each way,
                        flushed per event). This is what makes answering a mid-
                        resolution decision (a cross-actor Brace, an Overwatch move-
                        checkpoint) possible WITHOUT re-rolling the dice — a one-shot
                        re-run rebuilds the intent from argv and loses the recorded
                        dice log the authority echoed back; a held session re-submits
                        the SAME echoed intent.

                        DO NOT PIPE A PRE-WRITTEN OP SCRIPT INTO IT. With real dice you
                        cannot know whether an attack will halt on a prompt — measured,
                        4 of 10 attacks missed outright and every pre-queued "answer"
                        came back 'answer: unknown promptId "…"'. Write ONE op, READ its
                        terminal event, branch on "event", then decide the next op.

                        Op lines (8): {"op":"intent","intent":<EncounterIntent>},
                        {"op":"command","command":<EncounterCommand>}, {"op":"answer",
                        "promptId":…,"optionId":…|"toward":{"x":…,"y":…}}, {"op":"undo"},
                        {"op":"redo"}, {"op":"state"}, {"op":"board"}, {"op":"close"}.
                        Ops are RAW WIRE SHAPES — the types are the schema
                        (shared/src/index.ts EncounterIntent, packages/domain/src/
                        encounter/commands.ts EncounterCommand); a guess is rejected
                        unhelpfully (a bare {"type":"end_turn"} reports "unknown
                        combatant undefined", not the missing combatantId). Each op
                        optionally carries an "id", echoed on its terminal event — the
                        only correlation the stream has. Every op but "state"/"board"
                        also takes "state":"full"|"delta"|"none".

                        Event lines (10): "ready" once at the top, then exactly ONE
                        terminal event per op — "applied"/"resolved"/"rejected"/
                        "prompt"/"halted"/"error"/"board" ("halted": your move is
                        parked on a reaction another slot decides). Three carry no "id" and are never an
                        op's terminal event: "ready", "paused" (table-wide halt signal,
                        null clears), and "closed". An unsolicited "prompt" (no "id")
                        is a cross-actor decision raised by someone ELSE — this GM-bound
                        socket is copied on every decision, not just its own.

                        A terminal event's "state" is a shallow DELTA by default (narrow
                        on "stateMode" first). {"op":"board"} is the cheap between-ops
                        glance (the "show" readout as one string; measured 392 B vs
                        3,988 B for a full snapshot) and never moves the delta baseline;
                        {"op":"state"} is the full typed snapshot and RESETS it.

                        End the session with {"op":"close"} — closing its stdin does NOT
                        stop it when stdin is a FIFO (the runtime never surfaces EOF
                        there; true on both Bun and Node, so it is not a Bun quirk).
                        A dropped socket emits "closed" (with the ws close code), then
                        REFUSES every following op ("state"/"board" included, so no read
                        ever answers from the stale snapshot), then exits 3. There is no
                        reconnect: recovery is re-running the verb.

                        The full recipe — the FIFO skeleton, the read loop, the op table
                        and the worked failures — is the doc comment on "vDrive" in
                        cli/src/encounter-cli.ts.

                        Always emits NDJSON on stdout regardless of the top-level
                        --json flag — NDJSON is the only sensible shape for a stream
                        of events, so --json is accepted (it's part of the shared
                        "encounter <verb>" syntax) but has no effect here.

A --combatant <ref> is a combatant id OR a case-insensitive name substring.

EXIT CODES
  0  success                 3  connection/transport error
  1  operation failed        4  needs a decision — the verb halted on an unanswered prompt
  2  usage error (bad args)     and applied NOTHING; the prompt + its options are on stdout
                                ({ ok:false, needsDecision } under --json), so re-run the
                                same command with --choice <promptId>=<option> (or
                                --react-toward x,y for a direction prompt) to settle it

REJECTIONS
  A command the server refuses exits 1 and applies nothing. The reason is on stderr
  ("lvtt encounter: REJECTED — <reason>"; under --json, { ok:false, error, rejected,
  category }). stdout still carries the authoritative board (under --json, the full
  { ok:false, rejected, reason, category, state } record), so a caller that discards
  stdout still sees why the command failed.

EXAMPLE (a synced manual fight — see cli/proofs/run-encounter.test.ts)
  lvtt encounter add --pilot Reaper --mech 0 --combatant-id atk --encounter fight
  lvtt encounter add --pilot Reaper --mech 0 --combatant-id def --encounter fight
  lvtt encounter set-hp --combatant def --hp 5 --encounter fight
  lvtt encounter terrain set --cell 1,0 --solid --blocks-sight --encounter fight
  lvtt encounter edge set --a 1,0 --b 2,0 --solid --blocks-sight --encounter fight
  lvtt encounter move --combatant atk --to 0,0 --encounter fight
  lvtt encounter move --combatant def --to 3,0 --encounter fight
  lvtt encounter los --from atk --to def --encounter fight
  lvtt encounter measure --from atk --to 5,2 --encounter fight
  lvtt encounter status add --combatant def --status "Impaired" --encounter fight
  lvtt encounter activate-unit atk --encounter fight
  lvtt encounter boost atk --encounter fight
  lvtt encounter end-turn atk --encounter fight
  lvtt encounter end-round --encounter fight
  lvtt encounter show --encounter fight
  lvtt encounter undo --encounter fight
`;

export const OVERLAY_HELP = `lvtt overlay — inspect the effect overlay + check sidecar packs (local)

The overlay family is a pure LOCAL family over the effect overlay + the
calibrated vocabularies — no server, no websocket. \`coverage\` and \`gaps\` are
reports; \`export\`/\`validate\`/\`lint\` write, gate and lint an engine-logic
SIDECAR PACK. Authoring is not here: a pack's sidecar is built from its entry
sources by \`lvtt pack build <packdir>\` (run \`lvtt pack --help\`).

USAGE
  lvtt overlay <verb> [--json] [--verbose]

VERBS
  export --out <dir>    Write the seed overlay corpus out as a deterministic engine-
        [--id <id>]     logic SIDECAR PACK (DH1): a manifest.json declaring the LCP it
        [--enriches X]  enriches + one overlay/<slug>.json per entity (file-per-entity,
                        DH4). Re-exporting unchanged input is byte-identical.
  validate <dir>        Run the overlay-layer MISSING-CONTENT gate (DH1) over a sidecar
        [--packs <dir>] against the loaded compendium — an entry id no pack provides
                        (and not an engine-intrinsic status/action/talent-rank) fails
                        loudly (exit 1).
  gaps                   The unmechanized-content diagnostic (unmechanized-content-
        [--pack <dir>]  diagnostic, D1) — the MIRROR IMAGE of validate: walks
        [--packs <dir>] COMPENDIUM → overlay instead of overlay → compendium. Classifies
                        every talent rank / mech system / mech weapon / weapon tag /
                        pilot gear / core bonus / mod the editor offers into one of four
                        verdicts (mechanized / nothing-to-mechanize / ruled-narrative /
                        unmechanized) and prints the census + the named UNMECHANIZED
                        list — the reported gap ("has real RAW content, reaches
                        nothing"). Also reports the unclassified-kind count (wm_* mods —
                        outside the classifier's naming-convention scope, not a "nothing
                        to author" finding) as its own line. --pack widens the overlay
                        from SEED_OVERLAY alone to SEED_OVERLAY ∪ that sidecar's own
                        entries (the same union a booted world composes) — omitted, the
                        census runs intrinsics-only, which over-reports; --packs is the
                        SEPARATE GM world-packs dir the compendium itself builds from
                        (validate's own flag). Never fails the exit code (a read-only
                        report, like coverage — not a gate).
  lint <file>           Run the v1 LOCAL lint rules (pack-content-validation-lint
                        Phase 1) over ONE bare { id, effects } entry file, such as a
                        built sidecar/overlay/<slug>.json. Prints each finding (error =
                        provably dead/unreachable; warn = resolves, but almost certainly
                        not what was meant) plus the HONESTY LINE naming which global
                        rules did NOT run (they need the whole corpus — \`lvtt pack
                        build\` runs them). Exit 1 on a schema rejection or any
                        error-severity finding.
  coverage              The two-column GAP REPORT (D10) over the overlay. Classifies
        [--pack <dir>]  each authored clause into a coverage tier:
                          mechanized — the data path runs it end-to-end;
                          advisory   — runs partially; a facet (a gm_ruling
                                       predicate, an advisory note, a deferred
                                       spatial rider, a tag rider awaiting a new
                                       step, the builtin hatch)
                                       routes to the GM and is reported;
                          manual     — the engine can't mechanize it (an unimplemented
                                       op or a missing grounded step) — GM-resolved.
                        Then the two GAP COLUMNS:
                          UNMET ATOMS — cheap: an atom/predicate op an authored clause
                                        uses but the interpreter/evaluator lacks (a new
                                        \`case\`);
                          UNMET STEPS — expensive: a deferred facet needing a genuinely
                                        new grounded primitive in domain/steps.ts (a
                                        \`forced_move\` for Knockback) + inverse + round-trip.
                        --json emits the typed CoverageReport;
                        --verbose adds the per-clause breakdown.
                        --pack <dir> widens the analysis to SEED_ENTRIES ∪ that sidecar's
                        own entries (the same union a booted world composes) — omitted,
                        the report stays intrinsics-only (SEED_ENTRIES alone).

EXIT CODES
  0  success            2  usage error (bad args)
  1  operation failed

EXAMPLE
  lvtt overlay coverage                 # the human two-column summary
  lvtt overlay coverage --verbose       # + per-clause tiers + reasons
  lvtt overlay coverage --json          # the typed report
  lvtt overlay coverage --pack packs/core-rulebook/sidecar   # + the live pack's content
  lvtt overlay export --out ./sidecar   # write the seed corpus as a sidecar pack (deterministic)
  lvtt overlay validate ./sidecar       # the missing-content gate (DH1)
  lvtt overlay gaps --pack packs/core-rulebook/sidecar   # the unmechanized-content census
  lvtt overlay lint packs/core-rulebook/sidecar/overlay/bondmate.json   # one-entry lint
`;

export const DIRECTIVE_HELP = `lvtt directive — GM→clients directives (server-broadcast, GM-only)

The GM pins an in-fiction banner or fires a one-shot visual FX. Directives ride the running server's Game room (/ws/game); this command
authenticates as the GM (host key) and fires one. Two channels (Decision 7):

  • STANDING view-state (banner) — persisted per slot, and RE-SENT on reconnect,
    so a dropped/late player still sees it.
  • EPHEMERAL FX (glitch, fx <type>) — fire-and-forget, NOT persisted, NOT replayed.

USAGE
  lvtt directive <verb> [--target all | --target <slotId> ...] [options]

VERBS
  banner --text <s> [--image <url>] [--tone omninet|alert|narration]
                                   Pin a standing in-fiction banner (text|text+image).
                                   The tone sets its look; omninet when omitted.
  banner --clear                   Clear the standing banner.
  glitch                           Fire a one-shot glitch FX (ephemeral). impact and
                                   shake fire through fx <type>.
  fx <type> [--payload <json>]     Fire a GENERIC ephemeral effect by name — the proof
                                   a new effect needs no protocol change (register a
                                   client handler, fire it here by name).

TARGETING
  --target all                     Every connected client (the default if omitted).
  --target <slotId>                A specific slot. Repeatable: --target alice --target bob.

IDENTITY (GM-only — directives are a GM gesture)
  --host-key <key>                  authenticate as the GM (LVTT_HOST_KEY,
                                    default "gm").
  --as <slotId> [--password <pw>]   also resolves (LVTT_AS / LVTT_PASSWORD),
                                    but a resolved role other than "gm" is
                                    REFUSED before anything is sent (naming
                                    the role) — directives are GM-only.
  --as and --host-key are mutually exclusive (exit 2 if both are given).
  Resolution: --as > --host-key > LVTT_AS > LVTT_HOST_KEY > "gm".

OPTIONS
  --url <ws-url>   Override the Game-room websocket URL (no path → /ws/game appended).
                   Without it: --server → LVTT_SERVER → LVTT_URL (path stripped)
                   → ws://localhost:3001, plus /ws/game.
  --json           Machine-readable output for agents.

EXIT CODES
  0  success            2  usage error (bad args)
  1  operation failed   3  connection/transport error (or a rejected host key)

EXAMPLES
  lvtt directive banner --target all --text "Reactor breach." --tone alert
  lvtt directive banner --target alice --text "The vault door grinds open."
  lvtt directive glitch --target bob
  lvtt directive fx shake --target all --payload '{"intensity":3}'
`;
