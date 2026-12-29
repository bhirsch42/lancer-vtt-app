#!/usr/bin/env bash
#
# encounter-drive.sh — the `encounter-drive-session` close-out proof: exercises the actual
# `lvtt encounter drive` VERB as a real OS subprocess, not the in-process `runEncounterDrive`
# call `backend/src/encounterDrive.integration.test.ts` and `cli/src/encounterDrive.test.ts`
# both use. Neither of those touches `encounter-cli.ts`'s `vDrive` wrapper — the `node:readline`
# stdin split, the `process.stdout.write` per event, process teardown on stdin EOF — so this
# script is the ONLY thing in the repo that proves that wiring actually works end to end.
#
# It reproduces exactly what `encounterDrive.integration.test.ts`'s Brace proof proves (see that
# file's header before touching this one), through the real binary: pipe NDJSON ops on stdin into
# a real `lvtt encounter drive` process, read NDJSON events off its real stdout, and assert on the
# VALUES a real backend rolled — never merely that the process exited 0 (`cli-exit-zero-not-
# applied` is a standing trap: a proof that only checks the exit code is vacuously green).
#
#   1. deploy two roster-spawned Everest mechs (ATK, DEF — Brace is mech-only, RAW), same
#      throwaway-pilot pattern as attack-encounter.sh / brace.sh (the Everest's stock loadout has
#      no equipped weapons, so the resolver falls back to a plain 1d6 kinetic strike — no weapon
#      id needed in the raw intent below).
#   2. activate the attacker (its turn is 'acting', so the reaction registry is live).
#   3. start ONE `lvtt encounter drive` subprocess and feed it three NDJSON op lines up front:
#        - {"op":"intent", id:"fire", …request_attack…}     — no --choice: this MUST halt on Brace.
#        - {"op":"state",  id:"mid"}                         — a mid-flight read while genuinely
#          paused (the drive loop processes ops strictly in order — see encounter-drive.ts's
#          "Serialization" doc — so this line is only looked at once "fire"'s own terminal event,
#          the halt, has already landed; it costs no extra wire round-trip, `state` reads whatever
#          `heldState` currently is).
#        - {"op":"answer", id:"ans", promptId:"brace:def", optionId:"brace"} — re-submits the
#          ECHOED intent (looked up by promptId), which is what makes the resolution replay the
#          SAME recorded dice instead of rolling fresh ones.
#        - {"op":"board",  id:"look"}                        — (3.4) the cheap between-ops digest,
#          `renderEncounter`'s rendered block on one NDJSON line. Costs no wire round-trip and
#          deliberately carries no state payload.
#      Then stdin closes (the printf pipe ends) — the drive loop drains its queue and exits 0 on
#      its own; no explicit "close" op is needed.
#   4. verify.ts (below) parses the captured NDJSON and asserts:
#        - the prompt is genuinely cross-actor and carries recordedDice EXACTLY [15,5] (the
#          pre-prompt roll, echoed back onto the intent by refereeIntent.ts).
#        - the "mid" state read shows the defender's HP UNTOUCHED — proof the halt is real, not
#          inferred.
#        - the resolved to_hit/damage steps carry THOSE SAME dice (d20=15, predamage=5), not the
#          slack dice that would be drawn by a re-roll (12, 2) — this is the whole point of the
#          project, proven through the real binary this time.
#        - (3.2) the terminal events' STATE PAYLOAD: `{"op":"state"}` answers `stateMode:"full"`,
#          the resolution answers `stateMode:"delta"` naming only the combatants that moved, the
#          uninvolved bystander is absent, and the delta line is measurably shorter on the real
#          captured stdout. See `cli/src/encounter-drive.ts`'s "The state payload" header section.
#        - (3.4) the `board` digest: a rendered string (never a structured twin, never both),
#          carrying the POST-resolution HP + Braced, with no state payload on the event, and
#          measurably smaller than the full snapshot line.
#   5. (3.5) a SECOND, destructive leg — a live FIFO-fed session, the backend killed under it, and
#      the three things the drop must produce: a `closed` event, a REFUSAL of the following state
#      read (never a stale `applied`), and exit 3. This is the only place the exit code is proven,
#      since it lives in `vDrive` and `runEncounterDrive` is deliberately `process.*`-free. It
#      kills the server, so it must stay last.
#
# DETERMINISM: LVTT_DICE scripts 6 draws. Indices 0/1 (15, 5) are the FIRST (and only, if the
# wiring is correct) resolve: a guaranteed hit vs evasion 8 (non-crit), damage 5 chosen ODD so
# Brace's Resistance halving (`ceil(dmg/2)`, golden rule II — always round up) is visible in the
# assertion: 5 → 3, not the ambiguous even case where ceil/floor agree. Indices 2/3 (12, 2) are
# DELIBERATELY DIFFERENT — if `vDrive`/`runEncounterDrive` had a bug that rebuilt the intent
# instead of re-submitting the echoed one, resolution would re-run from scratch and draw THESE,
# producing numbers that can never coincidentally match the green path's. Indices 4/5 are slack,
# there so a re-roll bug produces a WRONG NUMBER (caught by verify.ts) rather than an opaque
# "fixture under-scripted its dice" crash from `scriptedDiceSource` — see the tracker's dice-
# budget gotcha.
export LVTT_DICE="15,5,12,2,50,50"

source "$(dirname "$0")/_world-harness.sh"
world_up
echo

ENC="drive-$$"

# Dotted jget (JSON-stringifies deep reads); strip surrounding quotes for scalar use.
jget() { bun -e 'const o=JSON.parse(await Bun.stdin.text()); let v=o; for(const k of process.argv[1].split(".")) v=v?.[k]; process.stdout.write(v==null?"":JSON.stringify(v))' "$1"; }
hp()  { lvtt encounter show --encounter "$ENC" --json | jget "state.combatants.$1.current.hp"; }

echo "### build a roster pilot + Everest mech (the spawn source for both combatants)"
PILOT=$(lvtt roster create-pilot --callsign Reaper --name "Jane Doe" --json | jget pilotId | tr -d '"')
MECH=$(lvtt roster create-mech --pilot "$PILOT" --name "Steve" --json | jget mechId | tr -d '"')
lvtt roster select-frame --pilot "$PILOT" --mech "$MECH" --frame mf_standard_pattern_i_everest >/dev/null
echo

echo "### 1. deploy ATTACKER + DEFENDER (both mechs — Brace is mech-only), plus a BYSTANDER"
lvtt encounter add --pilot "$PILOT" --mech 0 --name "Attacker" --combatant-id atk --encounter "$ENC" >/dev/null
lvtt encounter add --pilot "$PILOT" --mech 0 --name "Defender" --combatant-id def --encounter "$ENC" >/dev/null
# 3.2's subject: a combatant that takes no part at all — never activated, never targeted, never a
# decider. It exists so verify.ts can assert an UNTOUCHED combatant is absent from the delta the
# real binary writes to stdout. The attacker is deliberately NOT that subject: firing writes
# `current.resources.attack_ordinal_this_turn` + `everRevealed` onto it, so a correct delta names
# it (measured, not assumed — the same discovery reshaped the in-process integration fixture).
lvtt encounter add --pilot "$PILOT" --mech 0 --name "Bystander" --combatant-id bys --encounter "$ENC" >/dev/null
DEF_HP0=$(hp def)
echo "defender starts at $DEF_HP0 HP"
echo

echo "### 2. activate the attacker → its turn is 'acting', so the reaction registry is live"
lvtt encounter activate-unit atk --encounter "$ENC" >/dev/null
echo

echo "### 3. the REAL subprocess: pipe NDJSON ops on stdin into 'lvtt encounter drive', read"
echo "###    NDJSON events off its real stdout. The attack halts on a cross-actor Brace prompt;"
echo "###    a mid-flight 'state' read proves the pause is genuine; the 'answer' op re-submits"
echo "###    the echoed intent over the SAME held socket."
OUT="$(mktemp -t lvtt-drive-out-XXXXXX)"
printf '%s\n' \
  '{"op":"intent","id":"fire","intent":{"type":"request_attack","attacker":"atk","target":{"kind":"unit","id":"def"},"accuracy":0}}' \
  '{"op":"state","id":"mid"}' \
  '{"op":"answer","id":"ans","promptId":"brace:def","optionId":"brace"}' \
  '{"op":"board","id":"look"}' \
  | lvtt encounter drive --encounter "$ENC" > "$OUT"
echo "### drive subprocess exited 0 — raw NDJSON captured at $OUT:"
cat "$OUT"
echo

echo "### 4. verify — parse the captured NDJSON and assert on the VALUES (never just exit 0)"
VERIFY="$(mktemp -t lvtt-drive-verify-XXXXXX.ts)"
cat > "$VERIFY" <<'TSEOF'
const path = process.argv[2]!;
const text = await Bun.file(path).text();
const events = text
  .split("\n")
  .filter((l) => l.trim() !== "")
  .map((l) => JSON.parse(l));

function fail(msg: string): never {
  console.error(`!!! ${msg}`);
  process.exit(1);
}

if (!events.some((e) => e.event === "ready")) fail("no 'ready' event — the session never joined");

const prompt = events.find((e) => e.event === "prompt" && e.id === "fire");
if (!prompt) fail("no 'prompt' event for op 'fire' — the attack did not halt on Brace");
if (prompt.prompt.promptId !== "brace:def") fail(`prompt id mismatch: ${prompt.prompt.promptId}`);
if (prompt.prompt.who !== "def") fail(`prompt 'who' mismatch: ${prompt.prompt.who}`);
const recordedDice = prompt.prompt.intent.recordedDice;
if (JSON.stringify(recordedDice) !== JSON.stringify([15, 5])) {
  fail(`recordedDice = ${JSON.stringify(recordedDice)} (expected [15,5] — the PRE-PROMPT roll)`);
}

const mid = events.find((e) => e.event === "applied" && e.id === "mid");
if (!mid) fail("no mid-flight 'state' read (op 'mid') — can't prove the halt was genuine");
const defAtHalt = mid.state.combatants.def;
if (defAtHalt.current.hp !== defAtHalt.base.maxHp) {
  fail(`defender HP already changed at halt time: ${defAtHalt.current.hp}/${defAtHalt.base.maxHp} — the resolution did not genuinely pause`);
}

const resolved = events.find((e) => e.event === "resolved" && e.id === "ans");
if (!resolved) fail("no 'resolved' event for op 'ans' — the answer did not resolve the attack");
const toHit = resolved.resolutionSteps.find((s: { op: string }) => s.op === "to_hit");
if (!toHit) fail("no to_hit step in the resolution");
if (toHit.d20 !== 15) fail(`to_hit.d20 = ${toHit.d20} (expected 15, the PRE-PROMPT roll — a re-roll would draw 12)`);
if (toHit.total !== 15) fail(`to_hit.total = ${toHit.total} (expected 15)`);
if (toHit.result !== "hit") fail(`to_hit.result = ${toHit.result} (expected "hit")`);

const damage = resolved.resolutionSteps.find((s: { op: string }) => s.op === "damage");
if (!damage) fail("no damage step in the resolution");
if (damage.preMitigation !== 5) fail(`damage.preMitigation = ${damage.preMitigation} (expected 5, the PRE-PROMPT roll — a re-roll would draw 2)`);
if (damage.resisted !== true) fail("damage.resisted is not true — Brace's Resistance did not apply");
if (damage.final !== 3) fail(`damage.final = ${damage.final} (expected 3 = ceil((5-0)/2) — golden rule II, round up)`);

const finalHp = defAtHalt.base.maxHp - damage.final;
if (resolved.state.combatants.def.current.hp !== finalHp) {
  fail(`resolved.state defender HP = ${resolved.state.combatants.def.current.hp} (expected ${finalHp})`);
}
if (!resolved.state.combatants.def.statuses.some((s: { name: string }) => s.name === "Braced")) {
  fail("Braced status was not applied to the defender");
}

// ── 3.2: the state payload, through the REAL binary ────────────────────────────────────────
// `applied`/`resolved` carry a shallow DELTA by default; `{"op":"state"}` stays the full read.
// This is the only place in the repo that proves the shrink survives the actual `vDrive`
// stdout wiring rather than the in-process emit callback.
if (mid.stateMode !== "full") fail(`the {"op":"state"} read reported stateMode ${JSON.stringify(mid.stateMode)} (expected "full" — it is the dedicated full-snapshot re-sync)`);
if (resolved.stateMode !== "delta") fail(`the 'ans' resolution reported stateMode ${JSON.stringify(resolved.stateMode)} (expected "delta" — the default)`);

// The window (positive): the combatants the resolution actually moved are named.
const deltaIds = Object.keys(resolved.state.combatants ?? {}).sort();
if (!deltaIds.includes("def")) fail(`the delta omits 'def', which took 3 damage and gained Braced — delta ids: ${JSON.stringify(deltaIds)}`);
if (!deltaIds.includes("atk")) fail(`the delta omits 'atk', whose attack_ordinal_this_turn moved — delta ids: ${JSON.stringify(deltaIds)}`);
// The absence, inside that window: the uninvolved bystander, and its 1.2 KB frozen `base`.
if (deltaIds.includes("bys")) fail(`the delta names the UNTOUCHED bystander 'bys' — the per-combatant diff is not narrowing (delta ids: ${JSON.stringify(deltaIds)})`);
if (JSON.stringify(resolved.state).includes("Bystander")) fail("the bystander's data is on the wire in the resolved delta");
// …and `base` is NOT special-cased away: def changed, so def arrives whole, base included — which
// is what keeps a mid-fight `edit_combatant_base` (decisions/0003) from silently desyncing.
if (!JSON.stringify(resolved.state.combatants.def).includes('"base"')) fail("def's delta entry has no `base` — the delta must carry a changed combatant WHOLE, not base-stripped");

// The bytes, measured off the real captured stdout lines rather than asserted in the abstract.
const lineBytes = (e: { event: string; id?: string }) =>
  text.split("\n").find((l) => l.includes(`"id":"${e.id}"`))!.length;
const fullLine = lineBytes(mid);
const deltaLine = lineBytes(resolved);
if (deltaLine >= fullLine) fail(`the delta line (${deltaLine} B) is not smaller than the full snapshot line (${fullLine} B)`);
console.log(`>>> 3.2: full '{"op":"state"}' line ${fullLine} B vs delta 'resolved' line ${deltaLine} B on the real subprocess's stdout`);

// ── 3.4: the `{"op":"board"}` digest, through the REAL binary ──────────────────────────────
// The payload is `renderEncounter`'s rendered block (the same body `lvtt encounter show` prints),
// carried as ONE NDJSON string field — not a structured twin. See `encounter-drive.ts`'s "board
// digest" header section for why the string won over a structured digest and over shipping both.
const board = events.find((e) => e.event === "board" && e.id === "look");
if (!board) fail("no 'board' event for op 'look' — the digest op did not answer");
if (typeof board.board !== "string") fail(`board payload is ${typeof board.board}, expected the rendered string`);
if (board.state !== undefined || board.stateMode !== undefined) {
  fail("the 'board' event carries a state payload — it must be a digest only, so it never advances the delta baseline");
}
// It is the CURRENT board, read after the resolution: the defender's post-Brace HP is in it.
const expectHp = `${defAtHalt.base.maxHp - damage.final}/${defAtHalt.base.maxHp} HP`;
if (!board.board.includes(expectHp)) fail(`the board digest does not show the post-resolution defender HP "${expectHp}":\n${board.board}`);
if (!board.board.includes("Braced")) fail(`the board digest does not show the Braced status:\n${board.board}`);
if (!board.board.includes("def")) fail("the board digest does not name the defender's combatant id (an agent addresses ops by id)");
// The bytes — the reason 3.4 exists. Measured off the real captured stdout, not asserted abstractly.
const boardLine = lineBytes(board);
if (boardLine >= fullLine) fail(`the board line (${boardLine} B) is not smaller than the full snapshot line (${fullLine} B)`);
console.log(`>>> 3.4: board digest line ${boardLine} B vs full '{"op":"state"}' line ${fullLine} B (${((boardLine / fullLine) * 100).toFixed(1)}%) on the real subprocess's stdout`);

console.log(">>> OK: the REAL 'lvtt encounter drive' subprocess halted on a genuine cross-actor");
console.log(`    Brace prompt carrying the PRE-PROMPT recordedDice ${JSON.stringify(recordedDice)}; a`);
console.log(`    mid-flight 'state' read confirmed the defender's HP was untouched (${defAtHalt.current.hp}/${defAtHalt.base.maxHp})`);
console.log("    while genuinely paused; and the 'answer' op resolved using those SAME dice (not a");
console.log(`    re-roll): to-hit d20=${toHit.d20} (hit), damage ${damage.preMitigation} → Resistance-halved to`);
console.log(`    ${damage.final}, defender HP ${defAtHalt.base.maxHp} → ${resolved.state.combatants.def.current.hp}, Braced applied.`);
TSEOF
bun run "$VERIFY" "$OUT"
rm -f "$OUT" "$VERIFY"
echo

# ── 5. (3.5) the dropped socket: loud, terminal, and NON-ZERO ────────────────────────────────────
#
# This leg is DESTRUCTIVE — it kills the backend — so it must stay LAST; nothing below it may use
# `lvtt`. It is the only thing in the repo that proves the EXIT CODE half of 3.5, because the exit
# code lives in `encounter-cli.ts`'s `vDrive` wrapper (`runEncounterDrive` is deliberately
# `process.*`-free), and no in-process test can reach it. `cli-exit-zero-not-applied` in reverse:
# there, a green exit code hid a parked move; here, a green exit code would hide a dead session.
#
# THE FIFO FOOTGUN (measured in the 3.1 scoping session, cost a full 300s timeout): `exec 3>"$FIFO"`
# DEADLOCKS — opening a FIFO write-only blocks until a reader attaches, and the reader is the very
# next line. `exec 3<>"$FIFO"` (read-write) is required. A held fd is what keeps the session's stdin
# from EOF-ing, which is what makes it a genuinely long-lived session rather than a piped script.
echo "### 5. (3.5) hold a LIVE drive session open on a FIFO, kill the backend under it, and check"
echo "###    that the drop is loud (a 'closed' event), terminal (a following read REFUSES rather"
echo "###    than answering from the stale snapshot) and NON-ZERO (exit 3 = EXIT.transport)."
DROP_OUT="$(mktemp -t lvtt-drive-drop-XXXXXX)"
FIFO="$(mktemp -u -t lvtt-drive-fifo-XXXXXX)"
mkfifo "$FIFO"
exec 3<>"$FIFO"   # read-write: see the footgun note above.
# `3>&-` on the child is the SECOND footgun, and it cost a 240s script timeout to find: `lvtt` is a
# shell function, so backgrounding it forks a subshell that INHERITS fd 3 — still open read-write on
# the FIFO, i.e. still a writer. The parent's later `exec 3>&-` then closes only one of the two
# writers and the session's stdin never EOFs, so it never exits and `wait` hangs forever. Closing
# the fd in the child leaves the parent as the sole writer, which is what makes the EOF reachable.
lvtt encounter drive --encounter "$ENC" < "$FIFO" > "$DROP_OUT" 2>/dev/null 3>&- &
DRIVE_PID=$!

# Wait for the session to genuinely join — the window every assertion below is measured inside.
await_line() {
  for _ in $(seq 1 100); do
    if grep -q "$1" "$DROP_OUT" 2>/dev/null; then return 0; fi
    sleep 0.1
  done
  echo "!!! never saw $1 in the drive session's stdout:" >&2
  cat "$DROP_OUT" >&2
  return 1
}
await_line '"event":"ready"'
echo "### the drive session is live (it emitted 'ready')"

kill "$BACKEND_PID"
await_line '"event":"closed"'
echo "### the backend is dead and the session said so"

# The read that pre-3.5 came back as an ordinary `applied` carrying the stale snapshot.
printf '%s\n' '{"op":"state","id":"after-drop"}' >&3
await_line '"id":"after-drop"'

# End the session with `{"op":"close"}` rather than by closing the FIFO, for two reasons. The good
# one: `close` is deliberately the ONE op still honoured after a drop (see `processOp`'s refusal
# guard), so this exercises the documented shutdown path an agent that reads `closed` would take.
# The forced one, worth writing down because 3.6's recipe leans on it: **a FIFO stdin never reaches
# EOF in the runtime** when the last writer closes. Reduced to
# `bun -e 'for await (const l of createInterface({input:process.stdin})) …'` fed by a FIFO, the loop
# simply never ends. Re-measured 2026-08-13 for 3.6, and the first reading of it was too narrow on
# two counts: it is NOT Bun-specific (Node v26 hangs identically, so switching runtimes is not a
# fix) and it is NOT readline-specific (a raw `process.stdin` "end" listener never fires either).
# It IS specific to FIFOs — the same reader over an ordinary pipe or a regular file EOFs and exits
# normally, and `cat` on the same FIFO exits fine; `lsof` shows fd 0 held as `0r`, so the runtime is
# not keeping a writer of its own alive, it just never surfaces the zero-length read as `end`.
# A drive session fed by a FIFO therefore CANNOT be shut down by closing the pipe; it must be sent
# `{"op":"close"}`. The full write-up is in `vDrive`'s doc comment (`cli/src/encounter-cli.ts`).
printf '%s\n' '{"op":"close","id":"bye"}' >&3
exec 3>&-

# A watchdog, so a regression that WEDGES the session (the 3.5 symptom itself: "the process never
# exits") fails in ~20s with a real message instead of eating the runner's whole 240s per-script
# budget and reporting a bare TIMED OUT. Note this cannot be a `kill -0` liveness poll: an exited
# child the shell hasn't `wait`ed for yet is a ZOMBIE, and `kill -0` succeeds on a zombie — polling
# it reports "still alive" forever for a process that exited immediately. `wait` is the only honest
# reaper here, so the bound has to come from outside it.
( sleep 20; kill -9 "$DRIVE_PID" 2>/dev/null ) &
WATCHDOG=$!
set +e
wait "$DRIVE_PID"
DRIVE_RC=$?
set -e
kill "$WATCHDOG" 2>/dev/null || true
wait "$WATCHDOG" 2>/dev/null || true
echo "### the drive subprocess exited $DRIVE_RC — raw NDJSON:"
cat "$DROP_OUT"

# Assert with plain grep (a `bun run` verifier would be a second process to boot for four lines).
if [ "$DRIVE_RC" -eq 0 ]; then
  echo "!!! the drive process exited 0 after its socket dropped — a background driver would believe it" >&2
  exit 1
fi
if [ "$DRIVE_RC" -ne 3 ]; then
  echo "!!! the drive process exited $DRIVE_RC, expected 3 (EXIT.transport — the connection died, nothing was rejected)" >&2
  exit 1
fi
if ! grep -q '"event":"closed"' "$DROP_OUT"; then
  echo "!!! no 'closed' event on stdout — the drop was silent, which is the pre-3.5 behaviour" >&2
  exit 1
fi
# The load-bearing pair: the post-drop read is an `error`, and specifically NOT an `applied`.
if ! grep -q '{"event":"error","id":"after-drop"' "$DROP_OUT"; then
  echo "!!! the post-drop {\"op\":\"state\"} read did not REFUSE" >&2
  exit 1
fi
if grep -q '{"event":"applied","id":"after-drop"' "$DROP_OUT"; then
  echo "!!! the post-drop {\"op\":\"state\"} read answered from the STALE snapshot — the exact wrong answer 3.5 exists to stop" >&2
  exit 1
fi
rm -f "$DROP_OUT" "$FIFO"
echo ">>> 3.5: the real 'lvtt encounter drive' binary emitted 'closed', refused the following"
echo "    state read, and exited $DRIVE_RC (EXIT.transport) — loud, terminal, non-zero."
echo

echo "### done. room '$ENC' was on :$PORT (backend killed by the 3.5 leg above)."
