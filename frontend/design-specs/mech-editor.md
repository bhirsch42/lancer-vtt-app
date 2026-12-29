# Design Spec — The Mech Loadout Bay

A design brief for the **Mech Editor**: the surface where a pilot builds and equips their chassis in a web-based *Lancer* TTRPG client (a COMP/CON-style companion app with a 3D hex-grid virtual tabletop). This is the workshop behind the Pilot's License — where a player chooses a frame, bolts weapons into mounts, slots systems, and spends their points. Read the **[Pilot's License spec](./pilot-license.md)** first; this surface lives in the same world and the same visual language, and the two are one continuous artifact in the player's mind (the license is the cover, the loadout bay is the inside).

---

## 1. The fiction (read this first)

In *Lancer*, a pilot is a person; a **mech** (or "chassis") is the multi-ton war machine they climb into. A pilot doesn't just *have* a mech — they **print** one. Mechs are manufactured to spec from a licensed **frame** (the chassis blueprint, e.g. *Everest*, *Blackbeard*, *Death's Head*) and then kitted out: weapons mounted, systems installed, mods bolted on. Every choice trades against finite resources. The whole act is part armory requisition, part engineering bench — a pilot signing out ordnance against their clearance and bolting it to a war frame.

The app is framed diegetically as an **Omnihook** (a portable omninet terminal). The onboard AI **COMP/CON** narrates in a warm, competent, slightly wry register. Where the license is an *authenticated credential*, the mech editor is a **fitting bay / armory bench**: the pilot is configuring hardware, and the terminal is showing them the spec sheet, the available ordnance, and what fits.

> "Chassis bay online. Frame registered: EVEREST. Two mounts free, 4 SP available. Let's build something."

**The editor should read as a mil-spec configuration terminal — a loadout bench, not a generic web form.** Think: requisition manifest, hardpoint diagram, capacity gauges, a parts catalog you pull from. Lived-in, hard-edged, legible under pressure.

---

## 2. What's editable (the data and its rules)

This is the heart of the spec. Everything below is a real, server-authoritative mutation. **The defining mechanic is that every choice is gated by a rule** — sizes must fit, points can't be overspent — and *the UI's job is to make those rules visible as affordances* (disable what won't fit, show what's left), never to surprise the player with a rejection after the fact.

### 2a. Frame (the chassis blueprint)
- **Choose / swap the frame.** A frame is picked from the compendium. It defines everything downstream: the mech's base stats (HP, armor, evasion, e-defense, speed, save, heat cap, **SP** budget) **and its mount layout** (how many weapon hardpoints, and of what sizes).
- **Rule / consequence:** swapping the frame **wipes the loadout** — different frames have different hardpoints, so weapons and systems clear. This is destructive and should be surfaced as such ("Reframing clears all equipped gear").
- A mech can also be **frameless** (freshly created, no frame yet) — an important empty state.

### 2b. Mech identity
- **Mech name** — a freeform nickname for the chassis (distinct from the frame name and from the pilot's callsign). *Editable in the data model; has no UI today — design one.*
- (A mech can hold multiple named **loadouts**, but the MVP is single-loadout. Treat multi-loadout as a stretch/future affordance, not core.)

### 2c. Weapon mounts & weapons (the hardpoint grid)
This is the centerpiece. The frame gives the mech a fixed set of **mounts**, each mount has one or more **slots**, and each slot has a **size**:

- Mount types map to slot sizes: **Main**, **Heavy**, **Flex** (one Main *or* two Aux), **Aux/Aux** (two Auxiliary), **Main/Aux**, **Superheavy**, **Integrated** (accepts anything).
- Weapon sizes, smallest → largest: **Auxiliary → Main → Heavy → Superheavy** (plus special Ship-class / Integrated).
- **Equip a weapon into a slot** — only weapons whose size **fits** the slot are eligible. A Heavy slot won't take a Superheavy; an Aux slot won't take a Main. One weapon per slot.
- **Unequip a weapon** — clears the slot. (Any attached mod dies with it.)

**Weapon mods (a slot within a slot):**
- **Attach a mod to an equipped weapon** — mods have an **allowed-types** restriction (e.g. fits only "Rifle" or "Melee"); a mod that doesn't match the weapon's type is ineligible. One mod per weapon. The mod also **costs SP** (see budget below).
- **Detach a mod** — keeps the weapon, removes the mod.

So the weapon grid is **three nested levels**: mount → slot (sized) → weapon → mod. The design must make that nesting legible without becoming a matryoshka of boxes.

### 2d. Systems (the loadout's gear list)
- **Equip a system** — systems are *not* hardpoint-bound; they're a flat list on the loadout (utility gear, defensive suites, drones). Duplicates allowed.
- **Unequip a system.**
- **Rule:** every system **costs SP**, drawn from the same budget as weapon mods.

### 2e. The SP budget (System Points — the spend gauge)
The single most important number on the screen after the frame. **SP** is the mech's hardware capacity:
- **Capacity** = `frame.sp + grit + ⌊systems-skill / 2⌋` (grit = `⌈level / 2⌉`). It grows with pilot level and the **Systems** HASE aptitude.
- **Spent** = sum of every equipped weapon's SP + every mod's SP + every system's SP.
- **You cannot exceed capacity** — equipping a system or attaching a mod that would overspend is rejected. The UI should show **remaining SP at all times** and disable/grey options that won't fit.

Treat SP like a power/capacity bar: it's the constant tension the whole bench is balanced against.

### 2f. HASE — the four mech aptitudes
The pilot allocates four core mech stats, each **0–6**: **HULL · AGILITY · SYSTEMS · ENGINEERING** (HASE). These tune the mech's survivability/mobility/tech/heat.
- **Rule:** the four together can't exceed a budget of `2 + pilot level` (RAW p.19 LEVEL CHART — every pilot starts with 2). Per-stat cap is 6.
- **Systems** feeds the SP budget (§2e) — so HASE allocation and loadout capacity are linked; a thoughtful design hints at that relationship.
- These are stepper controls (− / value / +) with a shared budget pill, exactly like the license's existing HASE editor — reuse that pattern, but it lives here in the bay too.

> Note: HASE lives on the *pilot*, but it governs the *mech*, so it belongs on this surface. Skill triggers and talents are pilot-only and stay on the license/pilot editor — **out of scope here.**

### 2g. Editable-aspects summary

| Aspect | What the player does | Gate / constraint |
|---|---|---|
| **Frame** | choose / swap chassis | swap **wipes** weapons + systems |
| **Mech name** | rename the chassis | freeform (no UI yet) |
| **Weapon (per slot)** | equip / unequip | weapon size must **fit** slot size; one per slot |
| **Weapon mod** | attach / detach | mod's **allowed-types** must match weapon; one per weapon; costs **SP** |
| **System** | equip / unequip | costs **SP**; duplicates allowed |
| **SP budget** | (derived gauge) | spent ≤ `frame.sp + grit + ⌊sys/2⌋`; over-budget options disabled |
| **HASE** | allocate hull/agi/sys/eng | each 0–6; total ≤ `2 + level`; Systems feeds SP |

---

## 3. The visual language (match the license)

This surface shares the Pilot's License's design system exactly — same palette, same brutalist mil-spec register, same **single themeable accent**. Don't restate it; honor it. Key carry-overs:

- **Palette:** dark near-black field (`#0c0e14`), raised panels (`#151926` / `#1b2032`), hairline borders (`#242a3d`), ember-orange accent (`#ff7a3c`) — but **everything keys off `--editor-accent`**, never a hardcoded hue, because the **manufacturer recolor** (§4) re-skins the whole bench.
- **Typography:** big bold sans for headline values; **monospace tabular numerals** for every stat, SP count, and size label; tiny tracked UPPERCASE labels for captions ("PRIMARY MOUNT", "SYS POINTS", "HARDPOINT").
- **Chrome motifs already in the codebase:** laminate scanlines, OMNINET authentication stamps, classification strips, mono serial footers. The bench can borrow the manifest/requisition flavor of these.
- **Existing kit primitives** (in `frontend/src/lib/editor/ui/`): steppers, budget pills, section headings, equipped-item rows. The mech editor is **built from this kit** — your design should extend these primitives (a hardpoint tile, a parts-picker, an SP gauge), not invent a parallel language.

The editor and the license are **one continuous surface**: opening the license flips to the inside. Visual ideas that make that "open the chassis bay" transition feel physical are welcome.

---

## 4. Manufacturer identity (the recolor still applies)

Frames are built by in-fiction corporations, each with a brand color (GMS red, IPS-N steel blue, SSC pale green, HA gold/green, HORUS violet/glitch — see the license spec §4). The mech editor inherits its frame's manufacturer accent through `--editor-accent`, so **the whole bench re-skins per manufacturer**. Design it to survive an arbitrary accent hue, and let the chassis bay *feel* like a different manufacturer's terminal when reframed. (HORUS may intentionally corrupt the clean bench aesthetic; the rest stay crisp.)

---

## 5. What I want designed

The **Mech Loadout Bay** — the configuration surface. Deliverables, in rough priority:

1. **The hardpoint grid** — the hero. A diagram/manifest of the frame's mounts and sized slots, each showing its weapon (or an empty, clearly-sized hardpoint), with the nested **mod** affordance on equipped weapons. Must make mount → slot-size → weapon → mod legible at a glance. This is the part most worth getting right.
2. **The SP capacity gauge** — an always-visible, prominent "spent / capacity remaining" readout that the rest of the bench reads against. Show how it reacts as gear is added (filling, near-full, would-overspend-so-disabled).
3. **The frame header / chassis identity** — the registered frame, its key stat strip (HP, evasion, e-def, speed, save, armor, heat), the mech name, and the **swap-frame** action (with its destructive "this clears your loadout" warning).
4. **The parts picker** — how a player browses and chooses a weapon / system / mod from the compendium, with **ineligible options clearly gated** (won't-fit weapons greyed with a reason, over-SP systems disabled). Inline, drawer, or modal — your call, but it must show *why* something can't be picked.
5. **The HASE allocator** — the four-stat steppers + budget pill, reusing the license's pattern, sited so its link to SP is felt.
6. **States** — frameless/empty mech (no frame chosen yet), a full/over-budget bench, and the per-manufacturer recolor (at least GMS, SSC, HORUS) to prove the theming holds.

Format: mockups / component sketches I can translate into **React + Tailwind v4**, extending the existing `lib/editor/ui/` kit. Lean into the fiction — requisition manifests, hardpoint blueprints, capacity meters, a "FITTED / READY" stamp — as long as it stays legible and reads as *this* app's mil-spec terminal.

---

## 6. Guardrails

- Stay in the **dark, ember/accent, brutalist mil-spec** register. No light mode, no glassmorphism-for-its-own-sake, no rounded consumer friendliness.
- Everything keys off the **single themeable accent** — must survive an arbitrary hue (manufacturer recolor).
- **The rules are affordances, not error messages.** What can't fit is visibly disabled with a reason; the SP budget is always on screen. The player should rarely *hit* a wall because they can see every wall.
- **Diegetic voice always.** Labels are in-universe ("HARDPOINT", "SYS POINTS", "CHASSIS BAY", "FITTED"), never generic ("Slot 1", "Edit", "Save").
- **Legibility first** — a player reads this while building mid-session. The nesting (mount → slot → weapon → mod) and the SP math must stay instantly scannable. Texture serves the read, never fights it.
- It's **one surface with the license** — same kit, same world, continuous transition. Don't design a disconnected second app.
