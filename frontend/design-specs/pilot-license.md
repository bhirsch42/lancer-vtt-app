# Design Spec — The Pilot's License

A design brief for the **Pilot's License**: the signature card surface in a web-based *Lancer* TTRPG client (a COMP/CON-style companion app with a 3D hex-grid virtual tabletop). This is the artifact a player sees when they open their pilot — both as a glanceable credential and as the doorway into editing.

---

## 1. The fiction (read this first — it's the whole point)

*Lancer* is a tabletop RPG about mech pilots in a far-future, post-scarcity galaxy held together by an interstellar government called **Union**. A pilot carries a **Union Pilot License (LICENSE)** — an in-fiction, officially-issued credential that authorizes them to operate military mechs ("chassis"). It is a physical/holographic ID document with a license level, registered chassis, and an authentication record.

The whole app is framed diegetically as an **Omnihook** — "a portable omninet terminal for communication, data transfer, and hotspotting." The **omninet** is the FTL data network connecting Union worlds (think a militarized, lived-in internet). The onboard AI assistant is **COMP/CON**, which speaks to the pilot in a warm, competent, slightly wry register:

> "COMP/CON online. Omnihook linked to the omninet. Diagnostics nominal. Standing by."

**The license should read as an in-universe authenticated credential rendered on a military terminal — not a generic web profile card.** Think: laminated ID, scanlines, authentication stamp, serial number, classification labels. Lived-in mil-spec hardware, not glossy consumer SaaS.

Capitalize **Omnihook** (proper noun) and the all-caps **OMNINET** only in terminal/system chrome; `omninet` is lowercase in prose.

---

## 2. What the license displays (the data)

A pilot's data, all of which is candidate content for the credential:

- **Callsign** — the hero field (e.g. "RAVEN"). A pilot's combat handle.
- **Name** — the formal name "on their Union papers."
- **Background** — optional freeform prose; their life before the cockpit. ("Some files stay sealed.")
- **License Level (LL)** — 0–12. The headline rank.
- **Grit** — `ceil(level / 2)`. A derived combat bonus, shown as `+N`.
- **Registered chassis** — their lead mech's frame (e.g. "Everest", "Blackbeard"). Has a **manufacturer** (see §4).
- **Chassis key stats** — derived from the frame: **HP, EVASION, E-DEFENSE, SPEED, SAVE, SP** (system points). Small integer stats, ideal for a stat strip.
- **HASE** — the four core mech aptitudes: **HULL, AGILITY, SYSTEMS, ENGINEERING**, each 0–6.
- **Skill Triggers** — named skills with rank 1–3 (e.g. "Get a Hold Of" +2).
- **Talents** — named talents with rank 1–3.
- **Serial number** — a deterministic in-fiction ID derived from the pilot, format `LCN-XXXX-XXXX`.

Not every datum needs to be on the face. The credential is a **summary**; full allocation happens in the editor (§6).

---

## 3. The current visual language (match and elevate this)

The app already has an established design system. Honor it — this spec is about pushing the license further within it, not reinventing.

### Palette (dark, near-black, ember-accented)

```
--color-bg:         #0c0e14   /* near-black field */
--color-panel:      #151926   /* raised surface */
--color-panel-2:    #1b2032   /* the credential laminate face */
--color-line:       #242a3d   /* hairline borders */
--color-ink:        #e6e9f2   /* primary text */
--color-muted:      #8b93ab   /* captions, secondary */
--color-accent:     #ff7a3c   /* EMBER ORANGE — the lead accent */
--color-accent-dim: #ff7a3c40 /* accent @ 25% for edges/glows */
--color-ok:         #3ad29f   /* approval green */
--color-warn:       #f0c14b   /* warning amber */
--color-err:        #ff5d5d   /* error red */
```

### The accent is themeable (important)

Everything on the credential reads from a single CSS variable `--editor-accent` (defaulting to ember orange) rather than hardcoding the color. Wrapping the card in a theme scope recolors the **entire** surface — edges, glows, stamp, level number. This powers the **manufacturer recolor** feature (§4): a GMS pilot's license glows red, an SSC pilot's glows pale green, etc. **Any design you produce must look right under an arbitrary accent hue**, not just ember orange.

### Existing texture & chrome motifs (already in the codebase)

- **Laminate scanlines** — a repeating 135° diagonal line pattern at ~4% accent opacity across the card face. Reads as a laminated/holographic ID surface.
- **Authentication stamp** — a small badge reading `⬡ OMNINET · VERIFIED` with an accent border and inset accent glow.
- **Classification label** — top strip reads `UNION · PILOT LICENSE` in tiny, bold, uppercase, wide-tracked type.
- **Serial footer** — `LCN-XXXX-XXXX` in monospace, muted, bottom-left.

### Typography

- **Display/callsign:** large, bold sans. The callsign is the single biggest thing on the card (~text-3xl).
- **Numerals & serials:** monospace (`ui-monospace, "SF Mono", Menlo, Consolas`), bold, tabular.
- **Labels:** ~0.6–0.65rem, bold, UPPERCASE, letter-spacing 0.18–0.35em, muted color. Used for every caption ("REGISTERED CHASSIS", "LL", "GRIT").
- Overall feel: **brutalist mil-spec** — hard edges, tracked uppercase labels, mono numerals. Not soft, not rounded-friendly.

---

## 4. Manufacturer identity (the recolor system)

Mechs are built by in-fiction corporations, each with a strong brand color. The license inherits its lead chassis's manufacturer accent:

| Manufacturer | Full name | Character | Accent (dark field) |
|---|---|---|---|
| **GMS** | General Massive Systems | Utilitarian, default-issue, dependable | red `#db1a2d` |
| **IPS-N** | Improving Paradigm Syndicate / Northstar | Industrial, blue-collar, naval | steel blue |
| **SSC** | Smith-Shimano Corpro | Sleek, biotech, elegant | pale green |
| **HA** | Harrison Armory | Imperial, militaristic, gilded | gold/green |
| **HORUS** | (cryptic AI-research syndicate) | Glitchy, occult, paracausal, unsettling | violet/white |

The recolor isn't just the accent swap — backgrounds and panels bend a few percent toward the brand hue so each manufacturer's license *feels* like a different terminal. **Design the license so swapping the accent (and a subtle bg tint) convincingly re-skins it per manufacturer.** Bonus if you sketch how HORUS might break the clean credential aesthetic (intentional glitch/corruption) while the others stay crisp.

---

## 5. What I want designed

The **Pilot's License card** — the glanceable credential surface. Deliverables, in priority order:

1. **The license face** — the hero artifact. A laminated Union pilot credential showing callsign, name, LL, grit, registered chassis + its key stat strip, authentication stamp, serial. This is a *button*: the whole card is the entry point into the editor (it should feel pressable/active, with a clear "Manage · Level up →" affordance).
2. **States** — resting, hover/focus (it's interactive), and an empty/unregistered state (no chassis yet).
3. **Manufacturer variants** — the same face under at least GMS (red), SSC (green), and HORUS (violet/glitch) to prove the theming holds.
4. **Optional stretch:** a compact "pilot picker" tile variant (avatar glyph + callsign only, for a grid of pilots) that's clearly the same family as the full license.

Format: I'd love mockups / component sketches I can translate into React + Tailwind v4. Lean into the fiction — surprise me with credential details (holographic Union seal, magnetic-stripe analog, "issued/expires" stardates, a chassis silhouette watermark) as long as the result stays legible and reads as *this* app's mil-spec terminal, not a sci-fi cliché.

---

## 6. Context: the editor behind the card (don't design this, just know it exists)

Tapping the license opens the **Pilot Editor** — the allocation surface where the player spends their budgets: HASE points (budget `2 + level`), skill trigger ranks (`4 + level`), talent ranks (`3 + level`), and mech loadouts. It's built from a kit of primitives (steppers, budget pills, section headings, equipped-item rows) in the same dark/accent/uppercase-label language. The editor and the license are one continuous surface in the player's mind: **the license is the cover, the editor is the inside.** Any visual ideas that make that "open the credential to edit it" transition feel physical are welcome.

---

## 7. Guardrails

- Stay in the **dark, ember/accent, brutalist mil-spec** register. No light mode, no glassmorphism-for-its-own-sake, no rounded consumer friendliness.
- Everything keys off a **single themeable accent** — design must survive an arbitrary hue.
- **Diegetic voice always.** Labels and chrome are in-universe ("UNION · PILOT LICENSE", "OMNINET · VERIFIED", "REGISTERED CHASSIS"), never generic ("Profile", "Edit", "Settings").
- Don't touch the `lancer-vtt` wordmark or invent a different product name — the diegesis is *voice*, not a rebrand.
- Legibility first: this is a tool a player reads mid-game. Texture and flourish serve the read, never fight it.
