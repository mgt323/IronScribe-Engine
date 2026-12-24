# Stage 8: Pre-WebUI Core Rules, Action Economy, and UI Boundary

- **Author:** mgt323
- **Status:** Approved
- **Date:** 2026-12-23

---

## Overview

Stage 8 defines and freezes the rules-engine, orchestrator, and UI-facing
contracts that Stage 9 (Web UI) depends on, without expanding the CLI into a
full Player's Handbook implementation.

Following the pre-Stage-8 codebase audit and the project rule of one focused
stage per session, Stage 8 is split into five sequential sub-stages:

1. **8A: Hardening, Refactor & Doc Sync** — Fix the active `validTargets` prompt
   bug, split oversized files, remove D&D prose leaks from the ruleset-agnostic
   orchestrator, resolve carryover minor rules bugs, and sync Stage 7
   documentation with the codebase.
2. **8B: Multi-Step Action Economy** — Replace the one-action-ends-turn combat
   loop with per-turn Action and Bonus Action budgets plus explicit and
   automatic End Turn, exercised with Bonus Action spells (`castingTime ===
'Bonus Action'`, such as `healing-word`).
3. **8C: Timed Effects, Turn Boundaries & Concentration** — Add structured timed
   effects, start/end-of-turn expiry processing, SRD 5.2.1 Concentration
   tracking and saving throws, and three complete consumers: Sorcerer Innate
   Sorcery, Dodge, and Bless.
4. **8D: Short Rest, Long Rest & Resource Recovery** — Add character Hit Dice
   data and out-of-combat Short Rest and Long Rest procedures that recover HP,
   Hit Dice, spell slots, limited-use features, and Exhaustion.
5. **8E: Web-UI Boundary Contract & Eval Gate** — Consolidate CLI/Web-UI D&D
   reads behind one slim pure projection (`buildDndUiView`), formalize save/load
   session hydration and read-only pending clarification state, keep
   `lastTargetId` synced across undo/redo/rollback, and run the Stage 8 oracle
   and live-model evaluation gate.

## Key Terms

- **`.system` bags:** Opaque JSON maps (`state.system`, `entity.system`) owned
  by a concrete `RuleSystem`; app layers should not read raw keys directly.
- **`A#` / `T#` aliases:** Positional per-turn action and target aliases
  (`A1`.., `T1`..) built by `RuleSystem.availableActions` so the model never
  invents raw IDs.
- **`catalog`:** The loaded SRD 5.2.1 data catalog (monsters, weapons, armor,
  spells, skills) passed into D&D rules helpers.
- **`Commit`:** One atomic entry in `Engine.commits` recording an action
  request or procedure, emitted `CoreEvent[]`, and resulting `Fact[]`.
- **`Fact`:** A structured `{ key, text, source?, targetIds?, hostile? }` record
  produced by the rules engine and passed to the narration model.
- **`Procedure` / `ProcedureInput`:** An engine-triggered roll or state
  transition (checks, saves, initiative, turn/round advance, rest) executed via
  `engine.runProcedure` rather than a player menu action.
- **`TurnIntent`:** The 16-field flat Zod object (13 spawn-slot fields, 2 check
  fields, `wantsAction`) parsed from player prose before building the decision
  menu.
- **`TurnClarification`:** A pause-and-reply prompt returned when a spawn query
  is unknown, ambiguous, or blocked by combat (`reason`, `query`, `candidates`,
  `message`).
- **`oracle provider`:** A deterministic rule-based stand-in for the LLM used by
  eval suites to verify engine and harness invariants with no inference server.
- **`invariant violations` / `restraint`:** Eval audit checks for broken engine
  or state rules (`invariant violations`, must be 0) and the live-model rate of
  returning `kind: "none"` on non-action prose (`restraint`).
- **`hydrateCliSession`:** CLI wrapper around `hydrateOrchestrator` that loads
  saved session JSON alongside CLI metadata (`characterName`, `backstory`,
  `archetype`).

## The Problem

Stage 7 completed the single-action encounter loop, death saves, basic spells,
multiattack variants, mixed-group spawns, proximity, and Hide/Surprise. Five
structural gaps remain that would require breaking contract, turn-loop, and
save-format changes if Stage 9 (Web UI) were built on top of the current
contracts:

1. **Active prompt defect and baseline debt (8A):** `buildDecisionPrompt` omits
   `MenuAction.validTargets` while schema validation enforces it, so the LLM
   receives no notice that weapon attacks cannot target a downed ally and is
   still told to default to `T1`. At the same time,
   `packages/orchestrator/src/orchestrator.ts` exceeds the ~300-line guideline
   (304 lines post-hardening, up from 292 in `stage-7-audit.md`; ESLint enforces
   400 non-blank/non-comment lines on `src/**/*.ts`),
   `packages/orchestrator/src/prompts.ts` hardcodes D&D spell and monster names
   inside a ruleset-agnostic package, and Stage 7 docs still report fixed audit
   bugs as open.
2. **Hardwired single-action turns (8B):** `runPlayerTurn` always calls
   `system.turnEnd` after a single `engine.perform()`. `MenuAction` has no
   action-cost metadata and `ActionMenu` carries no remaining turn budget or End
   Turn state. A Web UI built on this loop would assume every player click ends
   the turn and would require a turn-loop rewrite once Bonus Actions exist.
3. **Untimed conditions and missing Concentration lifecycle (8C):**
   `ConditionState` stores plain condition ID strings with no duration, source
   actor, or Concentration ownership. `advanceTurn` only runs Hydra turn-end
   logic, with no general start-of-turn or end-of-turn expiry tick, and
   `dealDamage` never triggers a Concentration saving throw. Changing the
   persisted condition/effect shape after Web UI exists would break saved
   sessions and UI status badges.
4. **No out-of-combat resource recovery (8D):** Spell slots, per-rest/per-day
   uses, HP, and Exhaustion can be spent or accrued, but `system-dnd5e-2024` has
   no Rest lifecycle to recover them, and `hitDie` exists only as a CLI display
   string rather than character data.
5. **Tight UI coupling and missing hydration contract (8E):**
   `apps/cli/src/setup.ts` imports 10 D&D-specific reader functions (plus 2
   types) and reads raw `entity.system['attitude']`. Without a single projection
   helper, Stage 9 Web UI would duplicate that assembly across turn budget,
   timed effects/Concentration, and Hit Dice/Rest. In addition, the orchestrator
   exposes neither read-only pending clarification state nor a session hydration
   path for save/load, and `memory.lastTargetId` is not restored on `undoTurn` /
   `redoTurn` / rollback.

## Goals

- **Pre-Stage-8B baseline (8A):** `buildDecisionPrompt` renders action-scoped
  `validTargets` and removes the unconditional `T1` default fallback; production
  `src/**/*.ts` files stay under the ~300-line guideline (`eslint.config.js`
  already exempts `**/*.test.ts` from `max-lines`); `@iron-scribe/orchestrator`
  contains zero hardcoded D&D spell or monster names; carryover minor rules bugs
  (Hydra non-combat damage reset and regrowth facts, `dartAllocation` overflow)
  are fixed; and Stage 7 docs and package `AGENTS.md` files match the code.
- **Multi-step player combat turns (8B):** Combat turns track Action and Bonus
  Action budgets via events, offer an explicit End Turn path while budget
  remains, auto-end when no legal non-`endTurn` actions remain for the turn,
  support per-step undo/redo, and exercise the loop with Bonus Action spells
  (`castingTime === 'Bonus Action'`, such as `healing-word`).
- **Deterministic timed effects, Concentration, and Innate Sorcery (8C):** Timed
  effects are event-sourced in `state.system.effects` with explicit expiry
  triggers (`startOfTurn` / `endOfTurn`, actor, remaining rounds), expire
  deterministically inside `advanceTurn` / `advanceRound`, enforce SRD 5.2.1
  Concentration rules (single active Concentration per caster, CON save on
  damage with DC `max(10, floor(damage / 2))`, automatic break on Incapacitated
  or dead), and ship three complete SRD consumers: Innate Sorcery, Dodge, and
  Bless.
- **SRD 5.2.1 Short and Long Rest procedures (8D):** `Character` stores `hitDie`
  and entity state tracks `hitDiceUsed`; out-of-combat Short Rest spends Hit
  Dice (`roll(hitDie) + CON mod`, minimum 1 HP per die), resets `perRest` /
  `short` usage, and expires short-duration effects; out-of-combat Long Rest
  restores full HP, recovers all spent Hit Dice, clears `spellSlotsUsed`, resets
  `perRest`, `perDay`, `short`, and `long` usage, reduces Exhaustion by 1, and
  clears expired effects; both are refused during active combat and accessible
  in CLI via `/rest`.
- **Slim typed UI projection and hydration (8E):** `apps/cli` (and the future
  Stage 9 Web UI) reads pending clarification from `orchestrator`, action menus
  from `engine-core`, and sheet, scene entity state, active
  effects/Concentration, Hit Dice, rest eligibility, and mirrored turn budget
  from one slim pure projection `buildDndUiView` exported by
  `@iron-scribe/system-dnd5e-2024` (removing 10 D&D-specific reader imports and
  raw `entity.system` access from `apps/cli`); session save/load hydration is
  defined and tested; and `lastTargetId` stays synchronized across undo, redo,
  and error rollback.
- **Verified Stage 8 gate (8A–8E):** Every sub-stage keeps `pnpm check`
  (Prettier, ESLint, TypeScript, Vitest) passing and updates affected
  `AGENTS.md` and `docs/status.md` files; 8E ships deterministic integration
  coverage plus `eval:7a`/`7b`/`7c`/`8` passing 100% on the oracle provider
  with 0 invariant violations alongside a recorded live local-model `eval:8`
  baseline and `eval:7c` regression check.

## Non-Goals

- **Reactions and mid-NPC-turn interrupts:** Opportunity Attacks, Ready, Shield,
  and Hydra Reactive Heads remain deferred until after Web UI.
  `TurnResult.status` already supports pause-and-reply (`clarify`), so
  interrupts can be added later without breaking Stage 8 contracts.
- **Free Object Interaction, inventory, and consumables:** Equipping gear,
  ammunition tracking, Weapon Mastery, Temporary HP, and Potion of Healing are
  deferred post-WebUI.
- **Combat maneuvers:** Disengage, Grappling, and Shoving are deferred
  post-WebUI. (Dodge is included in 8C as the single 1-round `startOfTurn`
  timed-effect consumer.)
- **Spatial Theater-of-the-Mind extensions and scene transitions:** Range bands,
  cover, obscurement, line of sight, and location mechanics that move entities
  to `proximity: 'gone'` are deferred to post-WebUI / Stage 10.
- **Full conditions audit, exploration, social, and hazards:** Additional SRD
  conditions, Study/Help/Influence/Utilize, social interaction rules, and
  environmental hazards are deferred.
- **Monster Spellcasting, upcasting, and spell catalog expansion:** Only the
  minimal features and spells needed to verify Action Economy (8B) and Timed
  Effects / Concentration (8C) are wired in Stage 8.
- **Multi-character parties or AI companions:** V1 stays single-player.
- **Web UI implementation (Stage 9) or Daggerheart ruleset (Stage 12):** Stage 8
  defines the contracts they consume; it does not build either.

## Resolved Decisions

No open questions remain. All architectural decisions below were resolved before
locking the Technical Plan:

1. **Multi-step undo granularity (8B):** Per-step undo (each player step pushes
   its own `HistoryEntry`).
2. **End Turn & Rest surface (8B, 8D):** Menu action for `End Turn` (available
   to `/end`, `/act`, Web UI, and free-text decisions); command/UI-only for
   Short/Long Rest (`/rest` and `runProcedureTurn`), keeping `TurnIntent` at 16
   flat fields.
3. **Minimal SRD 5.2.1 consumers (8B, 8C):** Exercise 8B's Bonus Action loop
   with real `castingTime === 'Bonus Action'` spell wiring (e.g.,
   `healing-word`), then ship Sorcerer Innate Sorcery (Level 1 Bonus Action, 10
   rounds, 2/Long Rest) complete on day one in 8C alongside Dodge (Action,
   expires at actor's next `startOfTurn`) and Bless (Level 1 Concentration, 10
   rounds, +1d4 via test/eval fixture sheet).
4. **Timed effects & Concentration storage (8C):** Global `state.system.effects`
   registry while keeping `entity.system.conditions` unchanged.
5. **Web-UI read-model boundary (8E):** Keep `engine-core` minimal
   (`MenuAction.cost` and `ActionMenu.turnBudget` only; no `RuleSystem.canRest`
   hook), add orchestrator hydration / `pendingClarification` / `lastTargetId`
   sync, and expose one slim pure projection
   `buildDndUiView(state, actorId, catalog)` from
   `@iron-scribe/system-dnd5e-2024` (including `canShortRest` / `canLongRest`).

## Critical User Journeys (CUJs)

### CUJ 1: Targeting around a downed ally without prompt-schema mismatch (8A)

- **Given**: A healing-capable hero (Sorcerer or healer fixture) is in combat
  with a downed friendly NPC at 0 HP (`T1`) and a standing hostile goblin
  (`T2`).
- **When**: The player describes attacking the goblin or healing the ally in
  free text, and the orchestrator builds the decision prompt from the action
  menu.
- **Then**: `buildDecisionPrompt` lists each action's legal `validTargets` and
  removes the unconditional `T1` default fallback. Weapon and damage spells
  target `T2`; healing spells can target `T1`; no schema repair is triggered by
  an illegal target alias.

### CUJ 2: Multi-step combat turn with Bonus Action, Action, and End Turn (8B–8C)

- **Given**: A hero with a legal Bonus Action (an injured healer with
  `healing-word` in 8B, or a Level 1 Sorcerer with Innate Sorcery in 8C) is at
  the start of their combat turn with an engaged hostile present.
- **When**: The player uses their Bonus Action first.
- **Then**: The engine commits the Bonus Action, marks `turnBonusUsed = true`,
  keeps the turn on the player, and rebuilds the menu with Action-cost options
  plus an explicit End Turn option (and no remaining Bonus Actions). When the
  player then uses their Action (leaving no legal non-`endTurn` actions) or
  explicitly ends their turn (`/end` or End Turn), the engine ends the player's
  turn and runs subsequent NPC turns. Per-step undo/redo restores turn state and
  budget deterministically.

### CUJ 3: Timed effect expiry and Concentration check on damage (8C)

- **Given**: A hero activates a timed effect or casts a Concentration spell in
  combat.
- **When**: (a) A hostile damages the hero before their next turn, or (b) the
  hero's turn boundaries pass until the effect's expiry trigger is reached, or
  (c) the hero starts a second Concentration effect or becomes Incapacitated.
- **Then**: On damage, `dealDamage` rolls a Constitution saving throw against DC
  `max(10, floor(damage / 2))` and emits a Concentration-maintained or
  Concentration-broken event and fact; a failed save, second Concentration cast,
  or Incapacitated/dead state removes all effects tied to that Concentration;
  and timed effects expire on the exact `startOfTurn` or `endOfTurn` boundary of
  their anchor actor, emitting expiry events via `CoreEvent` rather than
  mutating state directly.

### CUJ 4: Out-of-combat Short Rest and Long Rest recovery (8D)

- **Given**: A hero has lost HP, spent spell slots or limited-use abilities, and
  optionally has Exhaustion levels.
- **When**: (a) Combat is active and the player requests `/rest short` or
  `/rest long`, or (b) combat has ended and the player runs `/rest short 1` or
  `/rest long`.
- **Then**: During active combat, the engine refuses the rest with
  `EngineError('invalid_combat_state', 'Cannot rest right now')` and leaves
  state unchanged. Out of combat, Short Rest spends the requested Hit Dice
  (`roll(hitDie) + CON mod`, minimum 1 HP per die, capped at max HP), resets
  `perRest` / `short` usage, and expires short-duration effects; Long Rest
  restores HP to max, recovers all spent Hit Dice, clears `spellSlotsUsed`,
  resets `perRest`, `perDay`, `short`, and `long` usage, reduces Exhaustion by
  1, and clears expired effects. Both are logged as undoable procedures.

### CUJ 5: Consolidated UI rendering, save/load hydration, and Stage 8 eval gate (8E)

- **Given**: A CLI (or Stage 9 Web UI) session with active combat, turn budget,
  timed effects/Concentration, or a pending spawn clarification.
- **When**: The UI renders the player sheet, scene status, and clarification
  prompt, or saves and rehydrates the session from persisted engine data, or
  runs `/undo` and `/redo`.
- **Then**: The UI reads pending clarification from `orchestrator`, action menus
  from `engine-core`, and sheet, scene entity data, rest availability, and
  mirrored turn budget from `buildDndUiView` (with zero raw `entity.system`
  reads in `apps/cli/src/`); rehydration reproduces deep-equal state, RNG, and
  history invariants; `lastTargetId` stays aligned across undo, redo, and error
  rollback; and `eval:7a`/`7b`/`7c`/`8` pass 100% on oracle (0 invariant
  violations) alongside a recorded live local-model `eval:8` baseline and
  `eval:7c` regression check.

## Technical Plan (Architecture)

All package dependencies remain inward-pointing. `@iron-scribe/orchestrator`
continues to depend only on `@iron-scribe/engine-core` and `@iron-scribe/llm`,
never on `@iron-scribe/system-dnd5e-2024`. All game-state writes continue to
flow exclusively through `CoreEvent` and `applyEvents` inside
`@iron-scribe/engine-core`.

```text
+-------------------------------------------------------------------+
|  apps/cli (and future Stage 9 Web UI)                             |
|  - Calls orchestrator (runTurn, runAction, runProcedureTurn,      |
|    undoTurn, redoTurn, exportSession / hydrateOrchestrator)       |
|  - Reads pendingClarification & ActionMenu (with turnBudget/cost) |
|  - Renders sheet, scene, & rest flags from                        |
|    buildDndUiView(state, id, catalog)                             |
+----------------------+------------------------------+-------------+
                       |                              |
                       v                              v
+--------------------------------------+   +------------------------+
|  @iron-scribe/orchestrator           |   | @iron-scribe/          |
|  - Split history/record helpers      |   |   system-dnd5e-2024    |
|  - validTargets & cost in prompts    |   | - EncounterState turn  |
|  - Per-step undo + lastTargetId sync |   |   budget + auto-end    |
|  - SessionSnapshot hydration         |   | - state.system.effects |
|  - Neutral prose (no D&D names)      |   | - Turn-boundary ticks  |
+------------------+-------------------+   | - Concentration saves  |
                   |                       | - Short/Long Rest      |
                   v                       | - buildDndUiView()     |
+--------------------------------------+   +-----------+------------+
|  @iron-scribe/engine-core            |               |
|  - MenuAction.cost                   |<--------------+
|  - ActionMenu.turnBudget             |
|  - RuleSystem.turnEnd (nullable      |
|    while player turn budget remains) |
+--------------------------------------+
```

### Sub-Stage 8A: Hardening, Refactor & Doc Sync

8A completes baseline fixes before Stage 8 rules or turn-loop changes:

1. **Fix `buildDecisionPrompt` (`packages/orchestrator/src/prompts.ts`):**
   - Annotate each menu action with its `validTargets` list whenever
     `action.validTargets !== undefined` (e.g. `(valid targets: T2, T3)`), and
     explicitly note `(no target)` when `!action.needsTarget`.
   - Replace the unconditional `"use T1, the first target"` fallback with a
     valid-target-aware rule: use `lastTarget` only if it is legal for the
     chosen action, otherwise pick the first target listed in that action's
     `validTargets` (or `T1` when unconstrained).
2. **Remove D&D prose leaks from `packages/orchestrator/src/prompts.ts`:**
   - Replace hardcoded D&D names (`Magic Missile`, `Burning Hands`,
     `goblin_warrior_1`, `"the goblin"`) in `buildDecisionPrompt` and
     `buildNarrationPrompt` with ruleset-neutral phrasing (`a multi-hit action`,
     `an area effect`, `creature_1`, `"the creature"`).
3. **Split `packages/orchestrator/src/orchestrator.ts` (304 lines):**
   - Extract `HistoryEntry`, turn-log construction, and narration-finish
     bookkeeping into a dedicated `packages/orchestrator/src/history.ts` module,
     bringing `orchestrator.ts` under 220 lines (below the ~300-line production
     file guideline in `AGENTS.md`) with headroom for 8B and 8E.
   - `eslint.config.js` already disables `max-lines` for `**/*.test.ts`, so
     existing test files (`orchestrator.test.ts`, `hardening.test.ts`) do not
     need to be split artificially for line count.
4. **Fix carryover minor rules and eval harness defects:**
   - `dartAllocation` (`packages/system-dnd5e-2024/src/rules/spells.ts`):
     replace both the `targetIds.length === 2` branch and the fallback with
     `targetIds[i % targetIds.length]` so `darts > targetIds.length` wraps
     around without returning `''`.
   - `packages/system-dnd5e-2024/src/rules/hydra.ts` &
     `packages/system-dnd5e-2024/src/rules/deal-damage.ts`: when
     `readEncounter(state) === null`, evaluate single-hit 25+ damage head loss
     while keeping persisted `damageThisTurn` at `0` so out-of-combat hits do
     not leak turn damage into a later fight; emit an `hp` fact when Hydra
     regrowth heals HP (`healed > 0`); match Hydra fact actor references to
     `packages/orchestrator/src/outcomes.ts`.
   - Eval harness fixes: update `apps/cli/eval/stage-7a/lib/driver.mjs` and
     `apps/cli/eval/stage-7a/lib/soft.mjs` to evaluate narration probes against
     per-turn engaged entities rather than final `ctx.state()`, and update
     `apps/cli/eval/stage-7b/lib/audit.mjs` line 44 to check
     `f.targetIds?.includes(HERO)` so legal NPC-on-ally attacks during a dying
     hero's turn are not flagged.
   - Add a deterministic Vitest integration test (`apps/cli/src/stage7c.test.ts`)
     covering the full 7C chain (nearby spawn, multi-slot clarification, Hide →
     Surprise → attack-breaks-Hide, and undo/redo).
5. **Sync Stage 7 documentation:**
   - Update `docs/stage-7-audit.md`, `docs/stage-7-encounters.md`,
     `docs/status.md`, and `AGENTS.md` files in `packages/engine-core`,
     `packages/system-dnd5e-2024`, and `packages/orchestrator` so documentation
     matches the post-hardening codebase. Every subsequent sub-stage (8B–8E)
     also updates its own touched `AGENTS.md` and `docs/status.md`.

### Sub-Stage 8B: Multi-Step Action Economy

8B replaces the one-action-ends-turn loop with Action + Bonus Action + End Turn
while preserving single-step auto-end for actors with no remaining legal actions
for the turn. Innate Sorcery is deferred to 8C so 8B ships zero throwaway flags;
8B proves the full Bonus Action → Action → End Turn loop with real Bonus Action
spells (`castingTime === 'Bonus Action'`, such as `healing-word`):

1. **`@iron-scribe/engine-core` contract additions
   (`packages/engine-core/src/rule-system.ts`):**
   - Add `ActionCost = 'action' | 'bonus' | 'free' | 'endTurn'` and optional
     `cost?: ActionCost` on `MenuAction`.
   - Add optional `turnBudget?: TurnBudget` on `ActionMenu` (boolean polarity:
     `true` means **remaining and usable on the current menu** — i.e.,
     `!turnActionUsed && hasLegalActionWithCost('action')` and
     `!turnBonusUsed && hasLegalActionWithCost('bonus')` — while
     `EncounterState` keeps raw spent flags):

     ```text
     TurnBudget {
       readonly action: boolean      // true = Action remaining and at least one legal Action exists
       readonly bonus: boolean       // true = Bonus Action remaining and at least one legal Bonus Action exists
       readonly canEndTurn: boolean  // true = actor may end their combat turn now
     }
     ```

   - Clarify `RuleSystem.turnEnd(state, actorId)`: returns `Procedure` when the
     turn should end immediately (turn explicitly ended, actor cannot act, or no
     legal non-`endTurn` actions remain) and returns `null` when the player
     still holds legal actions in the current combat turn.
2. **D&D turn budget & Bonus Action spell wiring (`packages/system-dnd5e-2024/src/rules/`):**
   - Extend `EncounterState` (`initiative.ts`) with optional turn-scoped fields:
     `turnActionUsed?: boolean`, `turnBonusUsed?: boolean`,
     `turnEnded?: boolean`, `turnSpellSlotUsed?: boolean`. `freshTurn()` in
     `combat.ts` clears all four on `advanceTurn` and `advanceRound`.
   - Map `Spell.castingTime === 'Bonus Action'` to `cost: 'bonus'` (and all
     other spells and weapons to `cost: 'action'`) in `menu.ts`, making Bonus
     Action spells such as `healing-word` cost a Bonus Action automatically.
   - In `buildMenu` (`menu.ts`):
     - Update the internal `Entry` type alias and `numbered()` helper to carry
       `'cost'`.
     - Omit leveled spells at 0 remaining slots, omit slot-spending spells when
       `turnSpellSlotUsed` is true (keeping cantrips, weapons, features, Dodge,
       and End Turn available per SRD 5.2.1's one-spell-slot-per-turn rule),
       omit `:self` healing entries when `actor.hp.current >= actor.hp.max` (so
       a full-HP healer does not stay stuck mid-turn with a redundant
       self-heal), and omit any `needsTarget: true` entry whose resolved
       `validTargets` array is empty (`length === 0`).
     - Strictly inside `if (canAct)` during the actor's active combat turn (so
       downed or incapacitated actors still yield `actions: []`, preserving
       `runPlayerTurn`'s downed-action skip): filter out `action` entries when
       `turnActionUsed` is true and `bonus` entries when `turnBonusUsed` is
       true; append `End Turn` (`actionId: 'combat:end-turn'`,
       `needsTarget: false`, `cost: 'endTurn'`, offered even when both Action
       and Bonus Action are still unused); and attach effective `turnBudget`.
       (Decision 2)
     - Keep deterministic menu order (`weapons → spells → features → combat
actions`) so existing weapon and spell alias indices remain stable.
   - In `resolveAction` (`resolve-action.ts`): handle `combat:end-turn`
     (emitting `{ key: 'turn', text: `${actor.name} ends their turn` }`) and,
     when the actor is the active combatant, emit an `encounter` update marking
     `turnActionUsed`, `turnBonusUsed`, or `turnEnded` according to
     `request.action.cost ?? 'action'`, plus `turnSpellSlotUsed: true` when
     resolving any spell that expends a spell slot (cantrips and non-slot
     features like Innate Sorcery do not set it).
   - In `dndTurnEnd(state, actorId, catalog?)` (`combat.ts`, wired in
     `system.ts` with `catalog` passed; `catalog` optional to preserve the
     public export in `packages/system-dnd5e-2024/src/index.ts`): guard
     `encounter.order[encounter.turnIndex]?.entityId === actorId` first
     (returning `null` otherwise), then return `{ kind: 'advanceTurn' }` if
     `turnEnded` is true, if `catalog` is omitted, if the actor is an NPC (NPCs
     remain single-step in Stage 8), if the actor can no longer act, or if
     `buildMenu` contains zero legal non-`endTurn` actions; otherwise return
     `null`.
3. **Orchestrator & CLI (`packages/orchestrator/src/`, `apps/cli/src/`):**
   - `runPlayerTurn` (`packages/orchestrator/src/combat.ts`) checks `turnEnd`:
     if it returns a procedure, it runs it; `advanceCombatUntilPlayer` still
     runs afterward, and `dndNextCombatStep` continues to check
     `!hasLivingHostiles(state)` before returning `null` so `endEncounter`
     triggers immediately if the last hostile fell, while returning `[]`
     immediately if hostiles remain and the player still holds the turn. Verify
     mid-turn `engageNearby` preserves `turnActionUsed: true` (`joinEncounter`
     spreads `...encounter`) and `rebindRequest` preserves `combat:end-turn`
     (`wanted.length === 0`).
   - Per-step undo (Decision 1): every `runTurn`, `runAction`, and `/end` call
     pushes its own `HistoryEntry` on `undoStack`.
   - `buildDecisionPrompt` (`packages/orchestrator/src/prompts.ts`) prints
     action cost tags (`[Action]`, `[Bonus Action]`, `[End Turn]`) when
     `action.cost` is set, prints a turn-budget line (e.g.,
     `Budget: Action, Bonus`) when `menu.turnBudget` is set, and instructs the
     model to choose `End Turn` only when the player explicitly ends or passes
     their turn (never for non-action prose). (Decision 2)
   - Split `apps/cli/src/session.ts` (currently 294 lines) into
     `apps/cli/src/storage.ts` (extracting `saveSession`, `printLog`, `HELP`,
     and command parsers) so `session.ts` stays under 220 lines across 8B, 8D,
     and 8E. Add `/end` (dispatches the menu's `cost: 'endTurn'` action via
     `orchestrator.runAction`) and update `/help` to describe `/end` and
     per-step `/undo, /redo`.

```text
Player Turn Step Flow (8B):
  Player input (/act, /end, or free text)
    -> openEncounter (if targeted & out of combat)
    -> advanceCombatUntilPlayer (faster NPCs act first)
    -> engine.perform(request)  [marks turnActionUsed / turnBonusUsed / turnEnded]
    -> system.turnEnd(state, actorId)
         |-- returns { kind: 'advanceTurn' } -> run advanceTurn -> NPC turns run
         |-- returns null (legal actions left) -> advanceCombatUntilPlayer
               |-- hostiles all down -> endEncounter
               |-- hostiles alive -> returns [] (player keeps turn)
```

### Sub-Stage 8C: Timed Effects, Turn Boundaries & Concentration

8C introduces the global `state.system.effects` registry (Decision 4),
turn-boundary expiry ticks, Concentration saving throws, and all three complete
SRD 5.2.1 consumers (Decision 3 — Innate Sorcery, Dodge, and Bless):

1. **Global `state.system.effects` registry
   (`packages/system-dnd5e-2024/src/rules/effects.ts`):**
   - `entity.system.conditions` (`{ ids, exhaustion }`) stays unchanged for
     untimed SRD conditions (`unconscious`, Hide's `invisible`, `exhaustion`).
   - `state.system.effects` stores a Zod-validated array of `TimedEffect`:

     ```text
     TimedEffect {
       id: string                        // deterministic: "eff:<kind>:<sourceId>:<n>" via next unused n in state.system.effects
       kind: 'innate-sorcery' | 'dodge' | 'bless'
       label: string                     // display label ("Innate Sorcery", "Dodge", "Bless")
       sourceId: EntityId                // caster or actor who created the effect
       targetIds: EntityId[]             // affected entities (1..3 for Bless, [self] for Dodge/Innate Sorcery)
       concentration: boolean            // true for Bless
       expires: {
         on: 'startOfTurn' | 'endOfTurn'
         actorId: EntityId               // whose turn boundary decrements rounds
         rounds: number                  // >= 1; expires when decremented to 0
       }
       clearsOnEncounterEnd: boolean     // true for Dodge; false for minute-scale buffs
       clearsOnIncapacitated: boolean    // true for Dodge; false for Innate Sorcery & Bless (caster incapacitation is handled via concentration && sourceId === entityId)
       clearsOnRest: boolean             // true for short/long rest cleanup in 8D
     }
     ```

   - Helper operations (all pure, returning `{ events, facts }` via `CoreEvent`
     `{ type: 'state.systemDataSet', key: 'effects', value }`):
     - `addEffect(state, effect)`: computes deterministic `id` by scanning
       `readEffects(state)` for the next unused suffix `n` (zero module-level
       counters). If `effect.concentration` is true, removes any existing
       `concentration: true` effect with the same `sourceId` first and emits a
       Concentration-dropped fact.
     - `dropConcentration(state, casterId, reason)`: removes the caster's active
       Concentration effect (covering all its `targetIds` in one event) and
       emits a `{ key: 'concentration', text }` fact.
     - `tickEffects(state, boundary, actorId)`: decrements `rounds` on matching
       entries, drops entries hitting `0`, and emits expiry facts.
     - `clearIncapacitatedEffects(state, entityId)`: drops any Concentration
       effect with `sourceId === entityId` and removes any effect with
       `clearsOnIncapacitated && targetIds.includes(entityId)`.
     - `clearEncounterEndEffects(state)`: removes all `clearsOnEncounterEnd`
       entries on `endEncounter`.
     - `clearRestEffects(state)`: removes all `clearsOnRest` entries (consumed
       in 8D).
     - `rollBlessBonus(state, entityId, rng)`: when `hasEffect(state, entityId,
'bless')`, rolls `1d4` via `rng` and returns `{ bonus, note: '+N (Bless
1d4)' }`; otherwise returns `{ bonus: 0, note: null }` without touching
       `rng`.
2. **Turn-boundary ticks (`packages/system-dnd5e-2024/src/rules/combat.ts`):**
   - Import `applyEvents` from `@iron-scribe/engine-core`.
   - `advanceTurn`:
     1. Runs `tickEffects(state, 'endOfTurn', current.entityId)` first, applies
        those events to a running state, and then runs
        `hydraTurnEnd(running, current.entityId)` (always executed for the
        outgoing actor, including the last actor in `order`, whose `turnIndex`
        becomes `order.length` before `dndNextCombatStep` dispatches
        `advanceRound`).
     2. If `next = encounter.order[encounter.turnIndex + 1]` exists, is not
        `'gone'`, and is not dead (`!isDead(nextEntity)`), runs
        `tickEffects(running, 'startOfTurn', next.entityId)` for the incoming
        actor (so dying/0 HP combatants taking Death Save turns still advance
        1-minute timers like `Innate Sorcery`).
   - `advanceRound`: resets `turnIndex: 0`, increments `round`, and runs
     `tickEffects(state, 'startOfTurn', encounter.order[0].entityId)` if
     `order[0]` exists, is not `'gone'`, and is not dead.
   - `endEncounter`: runs `clearEncounterEndEffects(state)` (clearing `dodge`,
     a 6-second combat action). Because V1 keeps no world clock, minute-scale
     buffs (`innate-sorcery`, `bless`) persist out of combat until Rest (8D) or
     a subsequent encounter's turn boundaries.
3. **Concentration saving throws & automatic breaks
   (`packages/system-dnd5e-2024/src/rules/deal-damage.ts`):**
   - Add `rng: Rng` parameter to
     `dealDamage(state, defenderId, parts, critical, catalog, rng)`. All 5
     direct callers (`resolve-attack.ts`, `resolve-save.ts`, `spells.ts`,
     `hydra.test.ts`, `hardening.test.ts`) pass `rng`.
   - **RNG isolation invariant:** `dealDamage` never consumes `rng` unless
     `total > 0`, the defender stays above 0 HP (not incapacitated/dead), and
     `concentratingEffect(running, defender.id)` exists — preserving existing
     seeded Stage 4–7 tests unchanged.
   - After damage (`total > 0`), build `running = applyEvents(state, events)`
     and read `runningDefender = entityOf(running, defender.id)`:
     - If `hpAfter === 0 || isIncapacitated(readConditions(runningDefender)) || isDead(runningDefender)`:
       automatically emit `clearIncapacitatedEffects(running, defender.id)` (no
       CON save).
     - Otherwise, if `concentratingEffect(running, defender.id)` exists: roll a
       Constitution saving throw via `savingThrow` (`checks.ts`, which applies
       Exhaustion penalties) against:

       ```text
       DC = Math.max(10, Math.floor(total / 2))
       ```

       including `rollBlessBonus(running, defender.id, rng)` via `extraBonus`.
       Emit `{ key: 'concentration', text }` fact; on failure, emit
       `dropConcentration(...)`.
   - Keep `conditions.ts` scoped to entity-level state; add an optional 4th
     parameter `state?: GameState` to `exhaustionOutcome(entity, level,
immunities, state?)` in `death-saves.ts` (preserving existing 3-arg callers
     while clearing Concentration/Dodge when `level === 6 && state` is passed).
   - Verify `resolve-multiattack.ts` and `resolve-save.ts` apply `dealt.events`
     (including `state.systemDataSet` `'effects'`) to `running` between
     sub-attacks and targets so a Concentration break on hit 1 removes Bless
     before hit 2.
4. **Complete SRD 5.2.1 consumers (`packages/system-dnd5e-2024/src/rules/`):**
   - **Innate Sorcery** (`character.ts`, `features.ts`, `usage.ts`, `menu.ts`,
     `spells.ts`):
     - Add `sorcererLevel: z.number().int().min(0).max(20).default(0)` to
       `Character` (temporary V1 shortcut alongside `rogueLevel`, to be replaced
       by a structured class/level list if additional classes are added) and set
       `sorcererLevel: 1` on `defaultSorcererSheet()` (`apps/cli/src/archetypes.ts`).
     - Define `FEATURE_SPECS` in `features.ts`:
       `'feature:innate-sorcery': { maxUses: 2, resetCadence: 'long' }`.
     - Offered in `menu.ts` (`cost: 'bonus'`, `needsTarget: false`) when
       `sorcererLevel >= 1`, `uses remaining > 0 (usesUsed < 2)`, and
       `!hasEffect(state, actor.id, 'innate-sorcery')`. Gating on not already
       active prevents Turns 2–10 from stalling mid-turn after an Action spell
       just because a second unused charge remains.
     - Resolving `feature:innate-sorcery` spends 1 use in
       `entity.system.usage.counts` and adds a `TimedEffect`
       (`expires: { on: 'startOfTurn', actorId, rounds: 10 }`,
       `concentration: false`, `clearsOnEncounterEnd: false`,
       `clearsOnIncapacitated: false`, `clearsOnRest: true`). Using
       `startOfTurn` with `rounds: 10` makes 1-minute buffs last a full 10
       rounds (expiring at the start of turn 11, covering off-turn saving throws
       in round 10) instead of expiring half a round early at `endOfTurn` of
       turn 10.
     - While `hasEffect(state, caster.id, 'innate-sorcery')` is true, `spells.ts`
       grants `+1` to `spellSaveDc` and `advantage: true` on Sorcerer spell
       attack rolls.
     - _Compatibility with `eval:7b`:_ Because `defaultSorcererSheet()` now has
       Innate Sorcery (a Bonus Action), a Level 1 Sorcerer who casts an Action
       spell keeps their turn open until using Innate Sorcery or `End Turn`. To
       keep frozen Stage 7B single-action invariants (`round +1 per hero
action`) accurate without silently mutating `defaultSorcererSheet()`,
       `apps/cli/eval/stage-7b/lib/driver.mjs` defines a named
       `legacySingleActionSorcererSheet` (`sorcererLevel: 0`), while 8C tests
       and 8E's `eval:8` exercise `defaultSorcererSheet()` (`sorcererLevel: 1`)
       and explicitly verify that casting `Fire Bolt` keeps the turn open.
   - **Dodge** (`combat:dodge`, `cost: 'action'`, `needsTarget: false`, offered
     to characters in combat after features and before `End Turn`): adds
     `TimedEffect` (`expires: { on: 'startOfTurn', actorId, rounds: 1 }`,
     `concentration: false`, `clearsOnEncounterEnd: true`,
     `clearsOnIncapacitated: true`, `clearsOnRest: true`). In `attackOnce`
     (`resolve-attack.ts`), imposes `disadvantage: true` on attacks targeting a
     dodging creature (unless the defender is incapacitated). In saving throws
     (`resolve-save.ts`, `procedures.ts`), grants `advantage: true` on DEX
     saves.
   - **Bless** (`spell:bless`, Level 1, `cost: 'action'`, `maxTargets: 3`):
     - Registered in `spell-data.ts` via `EFFECT_SPELLS` (`new Set(['bless'])`),
       updating `isResolvableSpell(spell)` to return `true` when
       `EFFECT_SPELLS.has(spell.id)`, with a unit test verifying every ID in
       `EFFECT_SPELLS` exists in the loaded SRD catalog and that both `menu.ts`
       (`castableSpells`) and `spells.ts` (`resolveSpell`) consume it.
     - **Self-targeting design:** `targetsOf` in `menu.ts` accepts an
       `includeSelf: boolean` flag (true only when `castableSpells` contains
       `bless`), appending the caster to `ActionMenu.targets`. Compute
       `hasOthers = targets.some((t) => t.entityId !== actorId)` and exclude
       `actorId` from `standing`. `spell:bless` gets `validTargets` listing
       living engaged allies + caster, while weapon, offensive spell, and
       targeted healing spell entries (`cure-wounds`, `healing-word`) exclude
       the caster alias via `validTargets` (and any `needsTarget: true` action
       with empty `validTargets` is omitted from `menu.actions`, leaving Rogue,
       Sorcerer, and monster menus unchanged).
     - Adds `TimedEffect` (`concentration: true`,
       `expires: { on: 'startOfTurn', actorId: caster.id, rounds: 10 }`,
       `clearsOnEncounterEnd: false`, `clearsOnIncapacitated: false`,
       `clearsOnRest: true`). Setting `clearsOnIncapacitated: false` ensures a
       blessed ally dropping to 0 HP does not wipe Bless from all targets or
       strip `+1d4` from their Death Saving Throws; caster incapacitation is
       already handled by `concentration && sourceId === entityId` in
       `clearIncapacitatedEffects`. Using `startOfTurn` with `rounds: 10` lasts
       a full 10 rounds (expiring at the start of turn 11).
     - Whenever a target in `effect.targetIds` makes an attack roll
       (`resolve-attack.ts`, with `PendingAttack.advantage?: boolean` for Innate
       Sorcery) or saving throw (`resolve-save.ts`, `procedures.ts`,
       `deal-damage.ts` Concentration save), roll `rollBlessBonus` and pass
       `extraBonus` into `AttackInput` / `D20TestInput`, appending
       `+N (Bless 1d4)` to the roll fact. In `death-save-roll.ts` (which calls
       `rollD20` directly rather than `savingThrow`), call `rollBlessBonus` and
       add `bless.bonus` directly to `modifier` (`-penalty + bless.bonus`),
       keeping natural 1 and natural 20 read from `rolled.natural`, and append
       `bless.note` to the `death_save` fact.

### Sub-Stage 8D: Short Rest, Long Rest & Resource Recovery

8D adds Hit Dice data and out-of-combat SRD 5.2.1 Short Rest and Long Rest
procedures without adding UI-only hooks to `@iron-scribe/engine-core`:

1. **Character Hit Dice & feature usage cadence (`packages/system-dnd5e-2024/src/rules/`):**
   - Add `hitDie` to `Character` (`character.ts`):

     ```text
     hitDie: z.union([z.literal(6), z.literal(8), z.literal(10), z.literal(12)]).default(8)
     ```

     Set `hitDie: 8` in `defaultAdventurerSheet()` and `hitDie: 6` in
     `defaultSorcererSheet()` (`apps/cli/src/archetypes.ts`).

   - Track spent Hit Dice in `entity.system.hitDiceUsed` (Zod-validated integer
     `0..character.level`, default `0`).
   - In `usage.ts`, add `resetUsageEvents(entity, cadence: 'short' | 'long',
featureCadence: Readonly<Record<string, 'short' | 'long'>>)` consuming
     `FEATURE_SPECS` from `features.ts` alongside monster `perRest` / `perDay`
     usage so Short Rest and Long Rest reset only the keys matching each
     cadence.
2. **Rest guard & procedures (`packages/system-dnd5e-2024/src/rules/rest.ts`,
   `procedures.ts`):**
   - `dndCanRest(state, actorId)` (exported from `system-dnd5e-2024`, not on
     `RuleSystem`): returns `{ canShortRest: boolean, canLongRest: boolean }`
     (both `true` iff `readEncounter(state) === null`, entity exists and is a
     character, and `!isDead(entity) && !isDying(entity)`).
   - Add two discriminated union members to `ProcedureInput` (`procedures.ts`):
     - `{ kind: 'shortRest', actorId: string, hitDiceToSpend: number }`
       (Zod `z.number().int().min(0)`)
     - `{ kind: 'longRest', actorId: string }`
   - Invalid negative/non-integer `hitDiceToSpend` fails Zod `ProcedureInput`
     with `EngineError('unknown_alias', 'Invalid procedure')`. Both procedures
     enforce `dndCanRest`; when disallowed, they throw
     `EngineError('invalid_combat_state', 'Cannot rest right now')`.
   - **Short Rest:**
     - If `hitDiceToSpend > remainingHitDice`, throw
       `EngineError('invalid_combat_state', 'Not enough Hit Dice remaining')`.
     - For each die spent, roll `1d<hitDie>` + `CON mod` (minimum `1` HP per die
       per SRD 5.2.1), sum healed HP (capped at `hp.max`), and apply via
       `healEvents` (which also wakes a stable 0 HP character if `healed > 0`)
       plus updated `entity.system.hitDiceUsed`.
     - Reset `perRest` / `short` usage keys via `resetUsageEvents` (even when
       `hitDiceToSpend === 0`).
     - Clear `clearsOnRest` entries in `state.system.effects` (note:
       `clearRestEffects` clears only `state.system.effects` entries and leaves
       Hide state untouched).
     - Emit `{ key: 'rest', ... }` and (when healed) `{ key: 'hp', ... }` facts.
   - **Long Rest** (V1 has no world clock, so SRD's once-per-24-hours cooldown
     is deferred):
     - Heal missing HP up to `hp.max` via `healEvents` (waking a stable 0 HP
       hero if applicable).
     - Recover all spent Hit Dice (`hitDiceUsed: 0`, per SRD 5.2.1).
     - Clear `entity.system.spellSlotsUsed` (`{}`) when non-empty.
     - Reset `perRest`, `perDay`, and `long` usage keys via `resetUsageEvents`.
     - If `conditions.exhaustion > 0`, emit `conditionEvents` reducing
       Exhaustion by `1`.
     - Clear `clearsOnRest` entries in `state.system.effects`.
     - Always emit `{ key: 'rest', ... }` summarizing recovery (even when HP was
       already full).
3. **CLI commands (`apps/cli/src/session.ts`, `apps/cli/src/storage.ts`):**
   - Add `/rest short [n]` (defaults `n` to `0`; invalid `n` prints
     `Usage: /rest short [n]`) and `/rest long`, dispatched via
     `orchestrator.runProcedureTurn(...)` so rests are seeded, logged, narrated,
     and undoable. (Decision 2)

### Sub-Stage 8E: Web-UI Boundary Contract & Eval Gate

8E defines the session/UI boundary for Stage 9 (Web UI) and verifies 8A–8E with
deterministic and live-model evals:

1. **Orchestrator contract (`packages/orchestrator/src/`):**
   - **Read-only pending clarification:** Add
     `readonly clarification: TurnClarification` to `PendingSpawn` in
     `spawn-turn.ts`, and expose
     `readonly pendingClarification: TurnClarification | null` on `Orchestrator`
     returning `pending?.clarification ?? null`.
   - **`lastTargetId` undo/redo/rollback sync:** Extend `HistoryEntry` in
     `history.ts` with `lastTargetBefore: EntityId | null` and
     `lastTargetAfter: EntityId | null`. Capture `lastTargetBefore` at the start
     of both `runMechanics` and `runDirect`, and restore `ctx.memory.lastTargetId`
     in `undoTurn()`, `redoTurn()`, and both `catch` blocks alongside
     `engine.restore(...)`.
   - **Session snapshot & hydration contract:**

     ```text
     SessionSnapshot {
       version: 1
       seed: string | number
       actorId: EntityId
       commits: readonly Commit[]
       logs: readonly TurnLogEntry[]   // non-authoritative display metadata
       lastTargetId: EntityId | null
     }
     ```

     - Add `exportSession(seed: string | number): SessionSnapshot` on
       `Orchestrator`, allow optional `initial?: { logs, lastTargetId }` on
       `createOrchestrator`, and export `hydrateOrchestrator({ system, llm,
snapshot })` (accepting `snapshot: unknown`) from `@iron-scribe/orchestrator`.
     - Check `version !== 1` prior to Zod parsing (throwing
       `Error('Unsupported snapshot version')`), then validate the outer JSON
       envelope with `SessionSnapshotEnvelope` (`version: z.literal(1)`,
       `seed: z.union([z.string(), z.number()])`, `actorId: z.string()`,
       `commits: z.array(z.unknown())`, `logs: z.array(z.unknown())`,
       `lastTargetId: z.string().nullable()`).
     - Hydration relies on the commit-origin invariant (all entities, including
       `actorId`, are spawned via `commits`): it rebuilds `Engine` from
       `createInitialState({ seed })` and replays `snapshot.commits` via
       `engine.restore({ commits, redo: [] })` so derived state and RNG always
       come from the event log rather than deserializing raw `GameState` JSON.
       Because `engine.perform` and `engine.runProcedure` log `rng.advanced`
       events inside `commit.events` and `applyEvent` restores `state.rng` from
       them (`apply.ts:103-104`, `replay.ts:6-16`), `engine.restore` restores
       the exact post-commit RNG cursor with no extra RNG field required in
       `SessionSnapshot`. Verify `engine.state.entities[snapshot.actorId]`
       exists post-replay (throwing `EngineError('unknown_entity', ...)` if
       missing) and call `system.availableActions(engine.state, actorId)` as a
       post-replay sanity check so corrupt `.system` JSON fails at load time.
       Restore `logs` (non-authoritative display metadata) and `lastTargetId`
       (resetting to `null` if that entity no longer exists);
       `pendingClarification`, `undoStack`, and `redoStack` start empty on
       reload (documented in CLI `/help` as a fresh undo boundary).
     - Track mutable current `seed` in `apps/cli/src/session.ts` (updated on
       `/load`), update `/save <path>` (`apps/cli/src/storage.ts`) to retain the
       original `seed`, emit `SessionSnapshot` wrapped with CLI metadata
       (`characterName`, `backstory`, `archetype`), and refuse saving with a
       message while `orchestrator.pendingClarification !== null`. Add
       `/load <path>` backed by `hydrateCliSession` / `hydrateOrchestrator`.
2. **Slim typed D&D UI projection (`packages/system-dnd5e-2024/src/rules/ui-view.ts`):**
   - Export `buildDndUiView(state, actorId, catalog): DndUiView` (Decision 5) as
     a slim pure projection consolidating the 10 existing CLI D&D readers +
     `attitude` + Stage 8 slices so Stage 9 Web UI does not duplicate that
     assembly:
     - `combat`: `{ active, round, phase, currentActorId, turnBudget:
TurnBudget | null }` (`turnBudget` mirrors `ActionMenu.turnBudget`, `null`
       when out of combat, downed, or not the actor's turn)
     - `canShortRest`: `boolean`, `canLongRest`: `boolean`
     - `engaged` / `nearby`: `DndEntityView[]` (`id`, `name`, `hp`, `ac`,
       `attitude`, `conditions`, `exhaustion`,
       `effects: Array<{ id, kind, label, roundsRemaining }>`,
       `concentratingOn: { id, label } | null`, `deathSaves`)
     - `sheet`: `DndCharacterSheetView | null` (`level`, `hitDie`,
       `hitDiceRemaining`, `hitDiceMax`, `hp`, `ac`, `proficiencyBonus`,
       `saves: Array<{ id, label, bonus, proficient }>`,
       `skills: Array<{ id, label, bonus, proficient, expertise }>`, `weapons`,
       `armor`, `shield`, `spellcasting` with Innate Sorcery DC reflected,
       `features: Array<{ id, label, remaining, max }>`)
   - Refactor `apps/cli/src/setup.ts` (`formatSceneStatus(state, actorId,
catalog, menu, pendingClarification?)` and `formatCharacterSheet(state,
actorId, catalog, backstory, archetype)`) to render using only
     `buildDndUiView(...)`, `engine.menu(actorId)`, and
     `orchestrator.pendingClarification` — removing all 10 D&D reader imports
     and raw `entity.system['attitude']` reads from `apps/cli/src/`.
3. **Stage 8 eval suite & release gate (`apps/cli/eval/stage-8/`):**
   - Add `pnpm --filter @iron-scribe/cli eval:8` (accepting the same CLI flags
     as `eval:7c`: `--provider oracle`, `--url`, `--runs`, `--out`,
     `--summary`) covering 8A–8E:
     - Downed-ally (`T1`) + standing-enemy (`T2`) decision prompt targeting with
       healing and damage actions.
     - Multi-step Sorcerer turns (`defaultSorcererSheet()` with
       `sorcererLevel: 1`: Innate Sorcery → Fire Bolt auto-end; Fire Bolt keeps
       turn open until Innate Sorcery or `/end` / free-text `"I end my turn"`),
       **mid-turn restraint case** (non-action/stance flavor text with Bonus
       Action remaining must return `kind: "none"`, not `End Turn`), Rogue
       1-step auto-end, and per-step undo/redo.
     - Timed effect expiry (Dodge `startOfTurn`, Innate Sorcery 10 rounds) and
       Concentration (Bless `+1d4`, CON save on damage, break on failed save /
       second Concentration / 0 HP).
     - Short Rest Hit Dice healing, Long Rest full recovery + Exhaustion `-1`,
       and combat rest refusal.
     - Save/hydrate round-trip equivalence and `lastTargetId` undo/redo/rollback
       consistency.
   - Gate before Stage 9: `pnpm check` passes; oracle evals hit 100% with 0
     invariant violations across `eval:7a`, `eval:7b`, `eval:7c`, and `eval:8`;
     live local-model baseline for `eval:8` (and regression check on `eval:7c`)
     is recorded in `docs/status.md`.

## Alternatives Considered

### Alternative A: Keep a 3-Sub-Stage Split (8A–8C)

- **Pros:** Fewer separate PRs and sessions; combines baseline cleanup with
  action economy and folds doc sync into the rest sub-stage.
- **Cons:** Mixes the active `validTargets` prompt fix, the 304-line
  `orchestrator.ts` split, and Stage 7 doc reconciliation into the same diff as
  the multi-step turn-loop rewrite; squeezes the Web-UI hydration/view boundary
  and Stage 8 eval gate into the final rest sub-stage.
- **Reason for Rejection:** Splitting into five sub-stages (8A–8E) keeps each
  sub-stage small and independently verifiable, isolates baseline hardening
  before changing combat control flow, and gives the Web-UI boundary contract
  and eval gate a dedicated sub-stage (while deferring Innate Sorcery to 8C
  eliminates throwaway 8B flags).

### Alternative B: Whole-Turn Collapsed Undo in Multi-Step Combat Turns (8B)

- **Pros:** Preserves a "one undo = one whole turn" mental model and ensures
  `/undo` never lands mid-turn with partial budget spent.
- **Cons:** Breaks the 1:1 mapping between `TurnLogEntry` and `HistoryEntry`,
  adds mid-turn anchor state that must be handled across error rollbacks and
  hydration, and forces a player to redo a successful Bonus Action just to
  correct a mistargeted Action.
- **Reason for Rejection:** Per-step undo keeps history mechanics simple,
  preserves 1:1 log-to-history correspondence, and allows undoing a single step
  without replaying earlier steps in the turn.

### Alternative C: Command-Only End Turn or Free-Text Rest in `TurnIntent` (8B & 8D)

- **Pros:** Making both command/UI-only removes all LLM prompt and schema risk;
  adding rest fields to `TurnIntent` enables pure free-text resting.
- **Cons:** Command-only End Turn prevents free-text players from ending a
  partial combat turn in prose; adding rest fields widens `TurnIntent` from 16
  to 18 flat fields and risks accidental rests triggered by roleplay text.
- **Reason for Rejection:** Exposing `End Turn` on `ActionMenu` while keeping
  Short/Long Rest command- and UI-only supports free-text turn completion
  without expanding the 16-field `TurnIntent` schema.

### Alternative D: Omit Dodge or Use a Sorcerer-Legal Concentration Spell (8B & 8C)

- **Pros:** Omitting Dodge keeps all combat maneuvers deferred post-WebUI; using
  a Level 1 Sorcerer Concentration spell (`fog-cloud`, `expeditious-retreat`,
  `sleep`) would let `--archetype sorcerer` exercise Concentration without a
  test/eval fixture sheet.
- **Cons:** Omitting Dodge leaves 1-round `startOfTurn` expiry untested by any
  real SRD action; every Level 1 SRD Sorcerer Concentration spell depends on
  spatial zones, movement speed, or multi-stage sleep chains that conflict with
  theater-of-the-mind scope.
- **Reason for Rejection:** Wiring Innate Sorcery, Dodge, and Bless (via
  test/eval fixture sheet) covers Bonus Action, 1-round and 10-round
  `startOfTurn` expiry (with `endOfTurn` tick support verified in unit tests),
  and Concentration saving throws under SRD 5.2.1 without spatial scope creep.

### Alternative E: Per-Entity `entity.system.effects` or Replacing `ConditionState.ids` (8C)

- **Pros:** Per-entity effect arrays keep modifier lookups local to `Entity`;
  replacing `ConditionState.ids` with timed entries creates a single list per
  entity.
- **Cons:** Per-entity arrays require synchronizing caster `concentratingOn`
  with target effect lists on multi-target spells like Bless; replacing
  `ConditionState.ids` breaks existing `ConditionState` tests and snapshots and
  mixes SRD condition immunities with non-condition buffs.
- **Reason for Rejection:** A global `state.system.effects` registry eliminates
  cross-entity synchronization for multi-target Concentration while keeping
  `entity.system.conditions` unchanged.

### Alternative F: Ruleset-Neutral `RuleSystem.describeUi` Projection or `RuleSystem.canRest` Hook (8D–8E)

- **Pros:** Decouples CLI and Stage 9 Web UI completely from
  `@iron-scribe/system-dnd5e-2024` ahead of Stage 12 (Daggerheart).
- **Cons:** Forces designing a generic cross-ruleset sheet and status DTO before
  Stage 9 Web UI layouts or Daggerheart exist, or widens `RuleSystem` with
  UI-only hooks that the orchestrator does not branch on.
- **Reason for Rejection:** Minimal `engine-core` mechanics additions
  (`MenuAction.cost`, `ActionMenu.turnBudget`) paired with one slim pure
  projection `buildDndUiView` (including `canShortRest`/`canLongRest`) in
  `@iron-scribe/system-dnd5e-2024` avoids premature cross-ruleset abstraction
  while preventing Stage 9 Web UI from duplicating D&D state assembly.

### Alternative G: Include Reactions, Free Object Interaction, or Consumables in Stage 8

- **Pros:** Moves combat rules closer to full PHB coverage before Stage 9.
- **Cons:** Reactions require a mid-NPC-turn pause/prompt/resume interrupt
  pipeline that is better designed alongside Web UI modals; Free Object
  Interaction and consumables require no `engine-core` or `orchestrator`
  contract changes.
- **Reason for Rejection:** Following the pre-Stage-8 triage, Stage 8 stays
  restricted to pre-WebUI contract blockers.

### Alternative H: Include Party & Companion Mechanics in Stage 8

- **Pros:** Enables recurring friendly companions with free-text dialogue and
  autonomous ally combat turns before Stage 9 (Web UI).
- **Cons:** Cross-scene party persistence and companion dialogue/personality
  state depend on scene transitions and campaign memory (Stage 10), not yet
  built in V1; adding companion dialogue routing now would widen prompts and
  orchestrator state without a scene/memory model.
- **Reason for Rejection:** Deferring Party & Companion Mechanics past Web UI
  creates no contract debt: friendly NPCs already exist in `spawnOrder`,
  initiative, `npc-policy.ts`, and `buildDndUiView.engaged`; autonomous ally
  combat turns can plug cleanly into `dndNextCombatStep` later, while
  cross-scene persistence and companion dialogue belong with Stage 10 (Scenes &
  Campaign Memory).

## Non-Functional Requirements

- **Security & Privacy:** `SessionSnapshot` (`exportSession` and `/save`) never
  writes API keys, auth headers, or environment secrets. Rehydration validates
  the outer envelope (`SessionSnapshotEnvelope`) and replays `Commit[]` from
  `createInitialState({ seed })` rather than trusting serialized `GameState`
  JSON directly.
- **Performance & Local-Model Reliability:** `TurnIntent` stays fixed at 16 flat
  fields (`additionalProperties: false`, every field required).
  `buildDecisionPrompt` keeps action annotations compact (`[Action]`,
  `(valid targets: ...)`, `Budget: Action, Bonus`) so per-turn prompt token
  growth stays minimal. Live local-model latency, repair rate, and restraint are
  measured in the 8E eval gate.
- **Determinism & Replayability:** All Stage 8 rules (turn-budget updates,
  timed-effect expiry ticks, Concentration CON saves, Short Rest Hit Dice rolls,
  Long Rest recovery) are event-sourced and seeded via `Rng`; replaying
  `Commit[]` produces deep-equal `GameState` and `rng` state.
- **Scalability Limits (V1):** Single-player sessions hold tens to hundreds of
  commits and a handful of active timed effects, so full `Commit[]` replay on
  load and linear scans of `state.system.effects` stay negligible in Stage 8;
  checkpointing and indexing are deferred until long-running campaigns require
  them.
- **Backward Compatibility & Rollout:** New `Character` fields (`sorcererLevel`,
  `hitDie`) carry Zod `.default(...)` values so existing test fixtures parse
  without modification. `dndTurnEnd` keeps `catalog` optional to preserve its
  public export. `entity.system.conditions` keeps its exact Stage 7 schema.
  `SessionSnapshot` includes `version: 1` for future save migrations. Each
  sub-stage (8A–8E) lands as an independently tested unit passing `pnpm check`.

## Risks & Mitigations

- **Sorcerer multi-step turn UX shift (8C):** Adding `sorcererLevel: 1` (Innate
  Sorcery, Bonus Action) means a Level 1 Sorcerer who casts an Action spell now
  stays mid-turn until using Innate Sorcery or `/end`, unlike Rogue which
  auto-ends. _Mitigation:_ Keep legacy Stage 7B single-action assertions on a
  named `legacySingleActionSorcererSheet` (`sorcererLevel: 0`), surface remaining
  turn budget clearly in `/status` and `buildDndUiView`, and assert multi-step
  turn continuation explicitly in `eval:8`.
- **Accidental free-text `End Turn` selection by local models (8B, 8E):** Small
  local models (24–27B) may select `End Turn` instead of `kind: "none"` on
  non-action flavor text mid-turn. _Mitigation:_ Add an explicit `eval:8`
  mid-turn restraint test; defer any orchestrator-level guard (or removing
  `End Turn` from the LLM menu) unless live runs fail that check.
- **Corrupt or mid-clarification `SessionSnapshot` saves (8E):** Loading a
  malformed save or saving while a spawn clarification is active could desync UI
  state. _Mitigation:_ Validate outer envelope (`SessionSnapshotEnvelope`) and
  post-replay `actorId` existence, treat `logs` as non-authoritative display
  metadata, and refuse `/save` while `pendingClarification !== null`.
- **Seeded RNG drift on existing Stage 4–7 tests (8C):** Threading `rng` into
  `dealDamage` for Concentration saves could shift existing seeded rolls if
  called unconditionally. _Mitigation:_ Enforce the invariant that `dealDamage`
  never consumes `rng` unless `concentratingEffect(running, defender.id)`
  exists, verified by existing Stage 4–7 tests and oracle evals.
- **Roll-plumbing surface area for `Bless` (8C):** Applying `+1d4` across
  attacks, saves, death saves, and Concentration saves touches 6 roll files.
  _Mitigation:_ Keep plumbing uniform via one `extraBonus?: number` field on
  `AttackInput` / `D20TestInput` and one `rollBlessBonus` helper in `effects.ts`.
- **300-line guideline pressure on `apps/cli/src/session.ts` (8B, 8D, 8E):**
  `session.ts` is already 294 lines before adding `/end`, `/rest`, and `/load`
  (approaching the ~300-line guideline in `AGENTS.md`; ESLint enforces 400
  non-blank/non-comment lines on `src/**/*.ts`). _Mitigation:_ Extract
  `apps/cli/src/storage.ts` during 8B before adding new commands.

## Additional Resources

- Project stage tracker: [status.md](./status.md)
- Stage 7 scope record and audit:
  [stage-7-encounters.md](./stage-7-encounters.md),
  [stage-7-audit.md](./stage-7-audit.md)
- Repository rules and invariants: [AGENTS.md](../AGENTS.md)

## Future Improvements

- **Reactions & Interrupts (Post-WebUI):** Extend `TurnResult.status` with a
  `'reaction'` pause/resume state alongside Web UI prompts for Opportunity
  Attacks, Shield, and Ready.
- **Expanded Bonus Actions & Consumables (Post-WebUI):** Wire Level 2 Rogue
  Cunning Action, Two-Weapon Fighting, Potion of Healing, and combat maneuvers
  (Disengage, Grapple, Shove) on top of Stage 8's locked turn budget and
  timed-effects registry.
- **Structured Class/Level Sheet (Post-WebUI):** Replace V1's top-level
  `rogueLevel` and `sorcererLevel` shortcuts on `Character` with a structured
  class/level list when additional classes are introduced.
- **Cross-Ruleset UI Adapter (Stage 12 — Daggerheart):** Introduce a UI-layer
  adapter or neutral view interface once a second ruleset exists to drive
  concrete requirements.

---

## Detailed Implementation Plan

Each sub-stage (`8A`–`8E`) executes in its own chat/PR and must leave
`pnpm check` passing before the next sub-stage begins. Production `src/**/*.ts`
files stay under the ~300-line guideline (`eslint.config.js` enforces 400
non-blank/non-comment lines on `src/**/*.ts` and already sets `max-lines: 'off'`
for `**/*.test.ts` and `apps/cli/eval/**/*`).

### Target Files to Create/Modify

#### Sub-Stage 8A: Hardening, Refactor & Doc Sync

1. **`packages/orchestrator/src/history.ts`** (Create)
   - **Type / Scope:** TypeScript module (orchestrator internal).
   - **Proposed Changes:** Extract `HistoryEntry`, `TurnLogEntry` record
     construction, and `finishResolved` narration-attachment helpers out of
     `orchestrator.ts` so `orchestrator.ts` drops under 220 lines with room for
     8B and 8E.
2. **`packages/orchestrator/src/orchestrator.ts`** (Modify)
   - **Type / Scope:** TypeScript module.
   - **Proposed Changes:** Delegate history/log construction and
     `finishResolved` to `./history.js`, keeping `createOrchestrator` behavior
     identical while bringing the file under 220 lines.
3. **`packages/orchestrator/src/prompts.ts`** (Modify)
   - **Type / Scope:** TypeScript module.
   - **Proposed Changes:** Fix the active `validTargets` prompt defect in
     `buildDecisionPrompt`: render `action.validTargets` alongside each constrained action (e.g.
     `(valid targets: T2, T3)`), note `(no target)` when `!action.needsTarget`,
     and replace the unconditional `"use T1, the first target"` default with
     valid-target-aware wording (prefer `lastTarget` only if legal for the
     chosen action, otherwise the first target in that action's `validTargets`
     or `T1`). Replace hardcoded D&D names (`Magic Missile`, `Burning Hands`,
     `goblin_warrior_1`, `"the goblin"`) in `buildDecisionPrompt` and
     `buildNarrationPrompt` with ruleset-neutral phrasing.
4. **`packages/orchestrator/src/prompts.test.ts`** (Modify)
   - **Type / Scope:** Vitest unit tests.
   - **Proposed Changes:** Add regression tests for `validTargets` rendering,
     downed-ally `T1` default-target avoidance, `(no target)` formatting, and
     absence of D&D spell/monster names in orchestrator prompts.
5. **`packages/orchestrator/src/history.test.ts`** (Create)
   - **Type / Scope:** Vitest unit tests.
   - **Proposed Changes:** Add unit tests covering the extracted `history.ts`
     helpers (`orchestrator.test.ts` does not need artificial splitting since
     `eslint.config.js` disables `max-lines` on `**/*.test.ts`).
6. **`packages/system-dnd5e-2024/src/rules/spells.ts`** (Modify)
   - **Type / Scope:** TypeScript module.
   - **Proposed Changes:** Replace both the `targetIds.length === 2` branch and
     the fallback in `dartAllocation` with `targetIds[i % targetIds.length]` so
     `darts > targetIds.length` wraps around without returning `''`.
7. **`packages/system-dnd5e-2024/src/rules/hydra.ts`** (Modify)
   - **Type / Scope:** TypeScript module.
   - **Proposed Changes:** Accept optional `inCombat = true` flag from
     `deal-damage.ts` so out-of-combat hits evaluate single-hit 25+ head loss
     while keeping persisted `damageThisTurn` at `0`; emit `{ key: 'hp', text:
... }` on regrowth when `healed > 0`; use `hydra.id` for `hp`/`defeated`
     facts (matching `deal-damage.ts` and `outcomes.ts`) and `hydra.name` for
     `hydra` head-loss and regrowth facts.
8. **`packages/system-dnd5e-2024/src/rules/deal-damage.ts`** (Modify)
   - **Type / Scope:** TypeScript module.
   - **Proposed Changes:** Pass encounter-active flag
     (`readEncounter(state) !== null`) into `hydraDamage` so non-combat Hydra
     damage does not leave `damageThisTurn` stuck.
9. **`packages/system-dnd5e-2024/src/rules/spells.test.ts`** &
   **`packages/system-dnd5e-2024/src/rules/hydra.test.ts`** (Modify)
   - **Type / Scope:** Vitest unit tests.
   - **Proposed Changes:** Add unit tests for `dartAllocation` with
     `darts > targetIds.length`, Hydra out-of-combat damage reset to `0`, and
     Hydra regrowth `hp` fact (`hardening.test.ts` needs no line-count trim
     since `eslint.config.js` disables `max-lines` on `**/*.test.ts`).
10. **`apps/cli/src/stage7c.test.ts`** (Create)
    - **Type / Scope:** Vitest integration test.
    - **Proposed Changes:** Deterministic scripted-LLM + real D&D system
      integration test covering the Stage 7C chain: nearby spawn, multi-slot
      ambiguous spawn clarification, Hide → Surprise → attack-breaks-Hide, and
      undo/redo.
11. **`apps/cli/eval/stage-7a/lib/driver.mjs`** &
    **`apps/cli/eval/stage-7a/lib/soft.mjs`** (Modify)
    - **Type / Scope:** Eval harness scripts.
    - **Proposed Changes:** Record engaged entity names on each turn's
      `snapshot(engine)` and update `probeCase`/`probeTurn` in `soft.mjs` to
      evaluate narration grounding against that turn's engaged entities rather
      than final `ctx.state()`.
12. **`apps/cli/eval/stage-7b/lib/audit.mjs`** (Modify)
    - **Type / Scope:** Eval harness script.
    - **Proposed Changes:** Scope the dying-turn hostile attack check on line 44
      to `npc_attack` facts whose `targetIds` include `HERO` so legal
      NPC-on-ally attacks during a dying hero's turn are not flagged.
13. **`docs/stage-7-audit.md`**, **`docs/stage-7-encounters.md`**,
    **`docs/status.md`**, **`packages/engine-core/AGENTS.md`**,
    **`packages/system-dnd5e-2024/AGENTS.md`**, &
    **`packages/orchestrator/AGENTS.md`** (Modify)
    - **Type / Scope:** Documentation.
    - **Proposed Changes:** Mark P0-1..P0-5 and P1-1..P1-5 resolved in
      `stage-7-audit.md` with current test counts; update obsolete 7C.3
      pending/engageNearby wording in `stage-7-encounters.md`; fix stale Sneak
      Attack, Surprise, and `eval-stage7c-after-audit.json` references in
      `status.md`; document `validTargets`, `Fact.hostile`,
      `RuleSystem.isHostile`, `rogueLevel`, Multiattack `targets.at(-1)`
      fallback, `{ kind: 'search' }`, and the `Nearby` prompt section across
      package `AGENTS.md` files; add Stage 8A completion notes to `status.md`.

#### Sub-Stage 8B: Multi-Step Action Economy

14. **`packages/engine-core/src/rule-system.ts`** &
    **`packages/engine-core/src/index.ts`** (Modify)
    - **Type / Scope:** TypeScript interfaces & exports.
    - **Proposed Changes:** Add `ActionCost = 'action' | 'bonus' | 'free' | 'endTurn'`,
      optional `cost?: ActionCost` on `MenuAction`, `TurnBudget`, optional
      `turnBudget?: TurnBudget` on `ActionMenu`, and update `RuleSystem.turnEnd`
      JSDoc to permit returning `null` while player turn budget remains. Export
      `ActionCost` and `TurnBudget` from `index.ts`.
15. **`packages/system-dnd5e-2024/src/rules/initiative.ts`** (Modify)
    - **Type / Scope:** TypeScript module.
    - **Proposed Changes:** Add optional `turnActionUsed?: boolean`,
      `turnBonusUsed?: boolean`, `turnEnded?: boolean`, and
      `turnSpellSlotUsed?: boolean` fields to `EncounterState`.
16. **`packages/system-dnd5e-2024/src/rules/menu.ts`** (Modify)
    - **Type / Scope:** TypeScript module.
    - **Proposed Changes:** Update `Entry` and `numbered()` to include `'cost'`.
      Assign `cost` on all character entries (weapons: `'action'`, spells:
      `spell.castingTime === 'Bonus Action' ? 'bonus' : 'action'`, End Turn:
      `'endTurn'`). Omit slot-spending spells when `turnSpellSlotUsed` is true
      (keeping cantrips, weapons, features, Dodge, and End Turn available),
      omit `:self` healing entries when `actor.hp.current >= actor.hp.max`, and
      omit any `needsTarget: true` entry whose resolved `validTargets` is empty
      (`length === 0`). Keep deterministic menu order
      (`weapons → spells → features → combat actions`). Strictly inside
      `if (canAct)` during the actor's active combat turn, filter out spent
      `'action'` or `'bonus'` entries, append `combat:end-turn`
      (`needsTarget: false`, offered even when both Action and Bonus Action are
      unused), and populate effective `menu.turnBudget`.
17. **`packages/system-dnd5e-2024/src/rules/resolve-action.ts`**,
    **`packages/system-dnd5e-2024/src/rules/combat.ts`**, &
    **`packages/system-dnd5e-2024/src/rules/system.ts`** (Modify)
    - **Type / Scope:** TypeScript modules.
    - **Proposed Changes:** Handle `combat:end-turn` in `resolveAction`
      (emitting `{ key: 'turn', text: `${actor.name} ends their turn` }`) and
      emit the `EncounterState` turn-budget update (`turnActionUsed`,
      `turnBonusUsed`, or `turnEnded`) according to
      `request.action.cost ?? 'action'` when the actor is the active combatant,
      plus `turnSpellSlotUsed: true` when resolving any spell that expends a
      spell slot (cantrips and non-slot features do not set it). Update
      `freshTurn()` in `combat.ts` to clear all four turn flags. Update
      `dndTurnEnd(state, actorId, catalog?)` (guarding active combatant first;
      optional `catalog` preserves the public export in `index.ts`; `system.ts`
      always passes `catalog`) to return `{ kind: 'advanceTurn' }` on
      `turnEnded`, omitted `catalog`, NPC actor, incapacitated actor, or zero
      remaining legal non-`endTurn` actions, else `null`. Confirm
      `dndNextCombatStep` still evaluates `!hasLivingHostiles(state)` before
      returning `null`.
18. **`packages/orchestrator/src/prompts.ts`** &
    **`packages/orchestrator/src/combat.ts`** (Modify)
    - **Type / Scope:** TypeScript modules.
    - **Proposed Changes:** In `buildDecisionPrompt`, render `[Action]` /
      `[Bonus Action]` / `[End Turn]` tags when `action.cost` is set, include a
      remaining turn-budget line (e.g. `Budget: Action, Bonus`) when
      `menu.turnBudget` is set, and instruct the model to pick `End Turn` only
      when the player explicitly ends or passes their turn (never for non-action
      prose). Confirm `runPlayerTurn` skips `turnEnd` when `null` while still
      running `advanceCombatUntilPlayer` so combat ends immediately if the last
      hostile fell, and confirm `rebindRequest` preserves `combat:end-turn`
      (`wanted.length === 0`).
19. **`apps/cli/src/storage.ts`** (Create) & **`apps/cli/src/session.ts`**
    (Modify)
    - **Type / Scope:** CLI modules.
    - **Proposed Changes:** Extract `saveSession`, `printLog`, `HELP`, and
      command parsers from `session.ts` (currently 294 lines) into `storage.ts`
      so `session.ts` stays under 220 lines across 8B, 8D, and 8E. Add `/end`
      command in `session.ts` (dispatches the `cost: 'endTurn'` menu action via
      `orchestrator.runAction`, or prints `"Not your turn to end"` if absent).
      Update `/help` text to document `/end` and per-step `/undo, /redo`.
20. **`packages/system-dnd5e-2024/src/rules/action-economy.test.ts`** (Create),
    **`packages/system-dnd5e-2024/src/rules/combat.test.ts`** (Modify),
    **`apps/cli/src/action-economy.test.ts`** (Create),
    **`packages/orchestrator/src/prompts.test.ts`** (Modify), &
    **`packages/engine-core/AGENTS.md`**,
    **`packages/system-dnd5e-2024/AGENTS.md`**,
    **`packages/orchestrator/AGENTS.md`**, **`apps/cli/AGENTS.md`**,
    **`docs/status.md`** (Modify)
    - **Type / Scope:** Unit tests, CLI integration tests, and docs.
    - **Proposed Changes:** Update `combat.test.ts:62` for turn-budget
      semantics (`null` on a fresh turn with unused weapons;
      `{ kind: 'advanceTurn' }` after `turnActionUsed` / `turnEnded`). Add unit
      and CLI integration tests exercising Bonus Action (`healing-word` on an
      injured hero or injured/downed ally) → Action auto-end, Action → `/end`,
      free-text `"I end my turn"`, mid-turn `engageNearby` preserving
      `turnActionUsed: true`, `rebindRequest` preserving `combat:end-turn`,
      full-HP `:self` heal omission, incapacitated actor menu omission, Rogue
      1-step auto-end, one-spell-slot-per-turn enforcement (casting
      `healing-word` as a Bonus Action slot spell still allows a cantrip like
      `fire-bolt` or a weapon attack, but omits a second slot-spending spell
      like `bless` / `magic-missile` in the same turn), and per-step `/undo` +
      `/redo`. Update affected docs.

#### Sub-Stage 8C: Timed Effects, Turn Boundaries & Concentration

21. **`packages/system-dnd5e-2024/src/rules/effects.ts`** (Create)
    - **Type / Scope:** TypeScript module & Zod schemas.
    - **Proposed Changes:** Implement the global `state.system.effects`
      registry: `EffectExpiry`, `TimedEffect` (`kind: 'innate-sorcery' | 'dodge' | 'bless'`,
      `clearsOnEncounterEnd`, `clearsOnIncapacitated`, `clearsOnRest`),
      `readEffects`, `effectsOn`, `hasEffect`, `concentratingEffect`,
      `addEffect` (deterministic `eff:${kind}:${sourceId}:${n}` ID via scan over
      `readEffects(state)`, auto-dropping prior Concentration owned by
      `sourceId`), `dropConcentration`, `tickEffects(state, boundary, actorId)`,
      `clearIncapacitatedEffects`, `clearEncounterEndEffects`,
      `clearRestEffects`, and `rollBlessBonus(state, entityId, rng)`.
22. **`packages/system-dnd5e-2024/src/rules/character.ts`**,
    **`packages/system-dnd5e-2024/src/rules/usage.ts`**, &
    **`packages/system-dnd5e-2024/src/rules/features.ts`** (Modify / Create)
    - **Type / Scope:** TypeScript modules & Zod schemas.
    - **Proposed Changes:** Add `sorcererLevel: z.number().int().min(0).max(20).default(0)`
      to `Character` (`character.ts`). Add `usesLeft` and `useFeatureEvents`
      helpers over `entity.system.usage.counts` in `usage.ts`. Create
      `features.ts` defining `INNATE_SORCERY_ID = 'feature:innate-sorcery'`,
      `FEATURE_SPECS` (`{ 'feature:innate-sorcery': { maxUses: 2, resetCadence: 'long' } }`),
      availability check (`sorcererLevel >= 1`, `uses remaining > 0
(usesUsed < 2)`, and `!hasEffect(state, actor.id, 'innate-sorcery')`), and
      `resolveInnateSorcery` (spends 1 use and adds a 10-round `TimedEffect` in
      `state.system.effects` expiring at `{ on: 'startOfTurn', actorId, rounds: 10 }`).
23. **`packages/system-dnd5e-2024/src/rules/combat.ts`** (Modify)
    - **Type / Scope:** TypeScript module.
    - **Proposed Changes:** Import `applyEvents` from `@iron-scribe/engine-core`.
      In `runCombatProcedure`:
      - `advanceTurn`: run `tickEffects(state, 'endOfTurn', current.entityId)`
        first, apply to running state, run `hydraTurnEnd(running, current.entityId)`,
        apply to running state, and if `next = encounter.order[encounter.turnIndex + 1]`
        exists, is not `'gone'`, and is not dead (`!isDead(nextEntity)`), run
        `tickEffects(running, 'startOfTurn', next.entityId)`.
      - `advanceRound`: run `tickEffects(state, 'startOfTurn', encounter.order[0].entityId)`
        if `order[0]` exists, is not `'gone'`, and is not dead.
      - `endEncounter`: run `clearEncounterEndEffects(state)`.
24. **`packages/system-dnd5e-2024/src/rules/deal-damage.ts`** &
    **`packages/system-dnd5e-2024/src/rules/death-saves.ts`** (Modify)
    - **Type / Scope:** TypeScript modules.
    - **Proposed Changes:** Add `rng: Rng` parameter to `dealDamage`. Enforce
      RNG isolation: never consume `rng` unless `total > 0`, defender stays
      above 0 HP, and `concentratingEffect(running, defender.id)` exists. On
      `total > 0`, construct `running = applyEvents(state, events)` and check
      `runningDefender = entityOf(running, defender.id)`: if
      `hpAfter === 0 || isIncapacitated(readConditions(runningDefender)) || isDead(runningDefender)`,
      emit `clearIncapacitatedEffects(running, defender.id)`; else if
      `concentratingEffect(running, defender.id)` exists, roll a CON saving
      throw via `savingThrow` (`checks.ts`, including Exhaustion penalty and
      `rollBlessBonus` via `extraBonus`) against `DC = Math.max(10, Math.floor(total / 2))`,
      emit `{ key: 'concentration', text }`, and drop Concentration on failure.
      In `death-saves.ts`, add optional 4th parameter `state?: GameState` to
      `exhaustionOutcome(entity, level, immunities, state?)` (preserving
      existing 3-arg callers while clearing Concentration/Dodge when
      `level === 6 && state` is passed; keeping `conditions.ts` scoped to
      entity-level state).
25. **`packages/system-dnd5e-2024/src/rules/menu.ts`**,
    **`packages/system-dnd5e-2024/src/rules/resolve-action.ts`**,
    **`packages/system-dnd5e-2024/src/rules/spell-data.ts`**, &
    **`packages/system-dnd5e-2024/src/rules/spells.ts`** (Modify)
    - **Type / Scope:** TypeScript modules.
    - **Proposed Changes:**
      - Offer **Innate Sorcery** (`feature:innate-sorcery`, `cost: 'bonus'`,
        `needsTarget: false`) in `menu.ts` when available and handle it in
        `resolve-action.ts`; apply `+1` save DC and spell-attack Advantage in
        `spells.ts` when `hasEffect(state, caster.id, 'innate-sorcery')`.
      - Add **Dodge** (`combat:dodge`, `cost: 'action'`, `needsTarget: false`)
        to `menu.ts` (for characters in combat, ordered after features and
        before `End Turn`) and resolve it in `resolve-action.ts` as a
        `TimedEffect` expiring at `{ on: 'startOfTurn', actorId, rounds: 1 }`.
      - Add `EFFECT_SPELLS` (`new Set(['bless'])`) to `spell-data.ts` and update
        `isResolvableSpell(spell)` to return `true` when
        `EFFECT_SPELLS.has(spell.id)`. Update `targetsOf` in `menu.ts` with
        `includeSelf` (true only when `castableSpells` includes `bless`),
        compute `hasOthers = targets.some((t) => t.entityId !== actorId)`,
        exclude `actorId` from `standing`, give `spell:bless` `maxTargets: 3`
        and `validTargets` covering living engaged allies + caster, and exclude
        the caster alias from `validTargets` on weapons, offensive spells, and
        targeted healing spells (`cure-wounds`, `healing-word`, omitting any
        `needsTarget: true` entry with `validTargets.length === 0`). Resolve
        `spell:bless` in `spells.ts` via `addEffect` (`concentration: true`,
        `clearsOnIncapacitated: false`,
        `expires: { on: 'startOfTurn', actorId: caster.id, rounds: 10 }`).
      - Pass `rng` from `spells.ts` to `dealDamage`.
26. **`packages/system-dnd5e-2024/src/rules/resolve-attack.ts`**,
    **`packages/system-dnd5e-2024/src/rules/resolve-save.ts`**,
    **`packages/system-dnd5e-2024/src/rules/resolve-multiattack.ts`**,
    **`packages/system-dnd5e-2024/src/rules/procedures.ts`**,
    **`packages/system-dnd5e-2024/src/rules/death-save-roll.ts`**,
    **`packages/system-dnd5e-2024/src/rules/attack.ts`**, &
    **`packages/system-dnd5e-2024/src/rules/checks.ts`** (Modify)
    - **Type / Scope:** TypeScript modules.
    - **Proposed Changes:**
      - Add optional `extraBonus?: number` to `AttackInput` (`attack.ts`) and
        `D20TestInput` (`checks.ts`), and `advantage?: boolean` to
        `PendingAttack` (`resolve-attack.ts`).
      - Pass `rng` to `dealDamage` in `resolve-attack.ts` and `resolve-save.ts`.
        Verify `resolve-multiattack.ts` and `resolve-save.ts` propagate
        `state.systemDataSet` `'effects'` updates into `running` between
        sub-attacks/targets.
      - In `attackOnce` (`resolve-attack.ts`): apply `disadvantage: true` when
        defender has active `dodge` (and is not incapacitated), pass Innate
        Sorcery `advantage` via `PendingAttack.advantage`, and apply
        `rollBlessBonus` via `extraBonus` (appending `+N (Bless 1d4)` to the
        attack fact).
      - In `resolve-save.ts` and `procedures.ts` (`kind: 'save'`): apply Dodge
        DEX-save Advantage when
        `ability === 'dex' && hasEffect(running, id, 'dodge') && !isIncapacitated(readConditions(target))`
        and apply `rollBlessBonus` via `extraBonus` (appending `+N (Bless 1d4)`
        to the save fact).
      - In `death-save-roll.ts` (`runDeathSave`, which calls `rollD20` directly):
        call `rollBlessBonus(state, actorId, rng)`, add `bless.bonus` directly
        to `modifier` (`-penalty + bless.bonus`), keep Nat 1 / Nat 20 on
        `rolled.natural`, and append `bless.note` to the `death_save` fact.
27. **`packages/system-dnd5e-2024/src/index.ts`**,
    **`apps/cli/src/archetypes.ts`**, &
    **`apps/cli/eval/stage-7b/lib/driver.mjs`** (Modify)
    - **Type / Scope:** Exports, CLI preset, and Stage 7B eval fixture.
    - **Proposed Changes:** Export `TimedEffect`, `EffectExpiry`, `readEffects`,
      `effectsOn`, `hasEffect`, `concentratingEffect`, `FEATURE_SPECS` from
      `index.ts`. Set `sorcererLevel: 1` in `defaultSorcererSheet()`
      (`apps/cli/src/archetypes.ts`). Define a named
      `legacySingleActionSorcererSheet` (`sorcererLevel: 0`) in
      `apps/cli/eval/stage-7b/lib/driver.mjs` so frozen Stage 7B single-action
      eval cases retain their `round +1 per hero action` invariant.
28. **`packages/system-dnd5e-2024/src/rules/effects.test.ts`** (Create),
    **`packages/system-dnd5e-2024/src/rules/concentration.test.ts`** (Create),
    **`packages/system-dnd5e-2024/src/rules/hydra.test.ts`** (Modify),
    **`packages/system-dnd5e-2024/src/rules/hardening.test.ts`** (Modify),
    **`apps/cli/src/sorcerer.test.ts`** (Modify), &
    **`packages/system-dnd5e-2024/AGENTS.md`**, **`apps/cli/AGENTS.md`**,
    **`docs/status.md`** (Modify)
    - **Type / Scope:** Unit tests, CLI tests, and docs.
    - **Proposed Changes:** Update direct `dealDamage` calls in `hydra.test.ts`
      and `hardening.test.ts` to pass `rng`. Update `sorcerer.test.ts`
      assertions that expect single-action turn end for `sorcererLevel: 1`.
      Write failing SRD-based tests then verify: `EFFECT_SPELLS` catalog check,
      `startOfTurn` expiry (Dodge 1 round; Innate Sorcery and Bless 10 full
      rounds expiring at start of turn 11, including a Sorcerer downed for 2
      rounds and healed still expiring on Round 11) plus synthetic `endOfTurn`
      expiry tick verification, Innate Sorcery menu omission while already
      active (preventing Turns 2–10 mid-turn stall), Concentration CON save DC
      `max(10, floor(dmg / 2))` with Exhaustion and RNG isolation, Concentration
      replacement on second cast, automatic break on caster 0 HP / Incapacitated
      / Exhaustion 6, blessed ally at 0 HP retaining Bless for Death Saving
      Throws without wiping Bless from other targets, Bless `+1d4` and
      self/ally `validTargets` (plus targeted heal caster-alias exclusion and
      solo-caster `hasOthers` omission), Dodge attack Disadvantage and DEX save
      Advantage, and Innate Sorcery `+1` DC and spell-attack Advantage. Update
      docs.

#### Sub-Stage 8D: Short Rest, Long Rest & Resource Recovery

29. **`packages/system-dnd5e-2024/src/rules/character.ts`** (Modify)
    - **Type / Scope:** TypeScript module & Zod schema.
    - **Proposed Changes:** Add `hitDie` (`6 | 8 | 10 | 12`, default `8`) to
      `Character`.
30. **`packages/system-dnd5e-2024/src/rules/usage.ts`** (Modify)
    - **Type / Scope:** TypeScript module.
    - **Proposed Changes:** Add `resetUsageEvents(entity, cadence: 'short' | 'long',
featureCadence: Readonly<Record<string, 'short' | 'long'>>)` clearing `perRest`
      / `short` usage on Short Rest and all `perRest` / `perDay` / `short` /
      `long` usage (including `feature:innate-sorcery`) on Long Rest.
31. **`packages/system-dnd5e-2024/src/rules/rest.ts`** (Create)
    - **Type / Scope:** TypeScript module & Zod schema.
    - **Proposed Changes:** Implement `readHitDiceUsed` (validating
      `0..character.level`), `hitDiceRemaining`, `dndCanRest(state, actorId)`
      returning `{ canShortRest, canLongRest }`,
      `runShortRest(state, actorId, hitDiceToSpend, rng)`, and
      `runLongRest(state, actorId)` following SRD 5.2.1 rules (refuse active
      combat or dead/dying with `EngineError('invalid_combat_state', 'Cannot
rest right now')`; Short Rest: reject `hitDiceToSpend > remaining` with
      `EngineError('invalid_combat_state', 'Not enough Hit Dice remaining')`,
      roll `1dN + CON mod` min 1 HP per die applied via `healEvents` so stable 0
      HP heroes wake, reset `perRest`/`short` usage and clear `clearsOnRest`
      effects even when `hitDiceToSpend === 0`; Long Rest: full HP via
      `healEvents`, `hitDiceUsed: 0`, clear `spellSlotsUsed` when non-empty,
      reset all usage cadences, Exhaustion `-1`, clear `clearsOnRest` effects,
      always emit `{ key: 'rest', ... }` even at full HP).
32. **`packages/system-dnd5e-2024/src/rules/procedures.ts`** &
    **`packages/system-dnd5e-2024/src/index.ts`** (Modify)
    - **Type / Scope:** TypeScript module & exports.
    - **Proposed Changes:** Add `ShortRestProcedure` (`hitDiceToSpend:
z.number().int().min(0)`) and `LongRestProcedure` to `ProcedureInput` in
      `procedures.ts`; export `readHitDiceUsed`, `hitDiceRemaining`, and
      `dndCanRest` from `index.ts`.
33. **`apps/cli/src/archetypes.ts`**, **`apps/cli/src/session.ts`**, &
    **`apps/cli/src/storage.ts`** (Modify)
    - **Type / Scope:** CLI modules.
    - **Proposed Changes:** Set `hitDie: 8` on `defaultAdventurerSheet()` and
      `hitDie: 6` on `defaultSorcererSheet()`. Add `/rest short [n]` (defaults
      `n` to `0`; invalid `n` prints `Usage: /rest short [n]`) and `/rest long`
      parsing in `storage.ts` / `session.ts`, dispatching through
      `orchestrator.runProcedureTurn(...)` and documenting `/rest` in `/help`.
34. **`packages/system-dnd5e-2024/src/rules/rest.test.ts`** (Create),
    **`apps/cli/src/rest.test.ts`** (Create), &
    **`packages/system-dnd5e-2024/AGENTS.md`**, **`apps/cli/AGENTS.md`**,
    **`docs/status.md`** (Modify)
    - **Type / Scope:** Unit tests, CLI integration tests, and docs.
    - **Proposed Changes:** Test Short Rest Hit Dice spending/bounds/cap/stable
      0 HP wake-up, Long Rest full recovery + full-HP rest fact + Exhaustion
      `-1` + Innate Sorcery/spell slot reset, combat/dead refusal, invalid
      negative/non-integer inputs, and `/undo` + `/redo` across rest turns.
      Update docs.

#### Sub-Stage 8E: Web-UI Boundary Contract & Eval Gate

35. **`packages/orchestrator/src/types.ts`** &
    **`packages/orchestrator/src/spawn-turn.ts`** (Modify)
    - **Type / Scope:** TypeScript interfaces & modules.
    - **Proposed Changes:** Add `SessionSnapshot` (`version: 1`, `seed`,
      `actorId`, `commits`, `logs`, `lastTargetId`) and extend `Orchestrator`
      with `readonly pendingClarification: TurnClarification | null` and
      `exportSession(seed: string | number): SessionSnapshot`. Add
      `readonly clarification: TurnClarification` to `PendingSpawn` in
      `spawn-turn.ts`.
36. **`packages/orchestrator/src/history.ts`**,
    **`packages/orchestrator/src/orchestrator.ts`**, &
    **`packages/orchestrator/src/index.ts`** (Modify)
    - **Type / Scope:** TypeScript modules & exports.
    - **Proposed Changes:** Store `lastTargetBefore` and `lastTargetAfter` on
      `HistoryEntry`, capture `lastTargetBefore` at the start of both
      `runMechanics` and `runDirect`, and restore `ctx.memory.lastTargetId` on
      `undoTurn()`, `redoTurn()`, and both `catch` blocks. Expose read-only
      `pendingClarification` returning `pending?.clarification ?? null`. Accept
      optional `initial?: { logs, lastTargetId }` on `createOrchestrator`.
      Implement `exportSession(seed)` and `hydrateOrchestrator({ system, llm,
snapshot })` (checking `version !== 1` prior to `SessionSnapshotEnvelope.parse`
      and throwing `Error('Unsupported snapshot version')`, replaying commits
      via `engine.restore({ commits, redo: [] })`, verifying `actorId` exists
      post-replay with `EngineError('unknown_entity', ...)`, running a
      `system.availableActions` sanity check, and restoring `logs` and
      `lastTargetId`). Export `SessionSnapshot` and `hydrateOrchestrator` from
      `index.ts`.
37. **`packages/system-dnd5e-2024/src/rules/ui-view.ts`** (Create) &
    **`packages/system-dnd5e-2024/src/index.ts`** (Modify)
    - **Type / Scope:** TypeScript module & exports.
    - **Proposed Changes:** Implement and export `buildDndUiView(state, actorId,
catalog): DndUiView` (along with `DndUiView`, `DndEntityView`,
      `DndCharacterSheetView`, `DndCombatView`), consolidating the 10 existing
      CLI D&D readers + `attitude` + Stage 8 slices (`combat`, `canShortRest`,
      `canLongRest`, `engaged`, `nearby`, `sheet` with Hit Dice, effective
      spell DC including Innate Sorcery, spell slots, and feature uses).
38. **`apps/cli/src/setup.ts`**, **`apps/cli/src/session.ts`**,
    **`apps/cli/src/storage.ts`**, & **`apps/cli/src/index.ts`** (Modify)
    - **Type / Scope:** CLI modules.
    - **Proposed Changes:** Refactor `formatSceneStatus(state, actorId, catalog,
menu, pendingClarification?)` and `formatCharacterSheet(state, actorId,
catalog, backstory, archetype)` in `setup.ts` to render using only
      `buildDndUiView(...)`, `engine.menu(actorId)`, and
      `orchestrator.pendingClarification` — removing all 10 D&D reader imports
      and raw `entity.system['attitude']` reads from `apps/cli/src/`. Display
      turn budget, active timed effects/Concentration, Hit Dice, feature uses,
      and rest eligibility in `/status` and `/sheet`. Update `/save <path>` in
      `storage.ts` to retain the original `seed` string, persist versioned
      `SessionSnapshot` + CLI metadata (`characterName`, `backstory`,
      `archetype`), and refuse saving while `pendingClarification !== null`. Add
      `readFileSync` and `/load <path>` backed by `hydrateCliSession` /
      `hydrateOrchestrator`, exporting `hydrateCliSession` from `index.ts`.
39. **`packages/orchestrator/src/hydration.test.ts`** (Create),
    **`packages/system-dnd5e-2024/src/rules/ui-view.test.ts`** (Create),
    **`apps/cli/src/session.test.ts`** (Modify), &
    **`apps/cli/src/sorcerer.test.ts`** (Modify)
    - **Type / Scope:** Unit & integration tests.
    - **Proposed Changes:** Update `formatCharacterSheet` calls in
      `session.test.ts` and `sorcerer.test.ts`. Test `pendingClarification`
      read-only lifecycle and `/save` refusal during clarification,
      `lastTargetId` undo/redo/`catch`-block rollback sync, `exportSession` +
      `hydrateOrchestrator` round-trip equivalence (state, RNG — explicitly
      asserting the next seeded roll after `hydrateOrchestrator` matches the
      pre-save engine's next roll — logs, `lastTargetId`, bad-version/missing-actor
      errors, no API key, auth header, or environment fields in serialized
      JSON), `buildDndUiView` outputs across combat/effects/rest states, and CLI
      `/save` + `/load` round-trip.
40. **`apps/cli/package.json`** (Modify)
    - **Type / Scope:** Package configuration.
    - **Proposed Changes:** Add `"eval:8": "node eval/stage-8/run.mjs"` to
      `scripts`.
41. **`apps/cli/eval/stage-8/run.mjs`**,
    **`apps/cli/eval/stage-8/lib/{driver,oracle,audit,soft}.mjs`**, &
    **`apps/cli/eval/stage-8/cases/{hardening,action-economy,effects,rest,boundary}.mjs`**
    (Create)
    - **Type / Scope:** Stage 8 automated eval suite.
    - **Proposed Changes:** Reuse Stage 7A/7B/7C harness libs and support the
      same CLI flags (`--provider oracle`, `--url`, `--runs`, `--out`,
      `--summary`) as `eval:7c` to verify 8A–8E across oracle and live local
      models: downed-ally `validTargets` prompts, multi-step Sorcerer turns
      (`defaultSorcererSheet()` with `sorcererLevel: 1`: Innate Sorcery + spell
      auto-end; Fire Bolt keeps turn open until `/end` or free-text `"I end my
turn"`), mid-turn restraint case (non-action prose with Bonus Action left
      returns `kind: "none"`), Rogue 1-step auto-end, Dodge `startOfTurn`
      expiry, Bless Concentration CON saves and breaks, Short/Long Rest recovery
      and combat refusal, and hydration/UI-view invariants.
42. **`packages/orchestrator/AGENTS.md`**,
    **`packages/system-dnd5e-2024/AGENTS.md`**, **`apps/cli/AGENTS.md`**, &
    **`docs/status.md`** (Modify)
    - **Type / Scope:** Documentation.
    - **Proposed Changes:** Document `pendingClarification`, `SessionSnapshot`
      hydration, `buildDndUiView`, `/load`, `eval:8`, and record the Stage 8
      oracle and live-model eval results in `docs/status.md`, marking Stage 8
      Done.

### Verification Plan

- **Per-Sub-Stage Static & Unit Gate (required at the end of 8A, 8B, 8C, 8D, and
  8E):**
  - `pnpm check` (runs Prettier check, ESLint including package-boundary and
    `max-lines` rules on `src/**/*.ts`, `tsc -b --pretty false`, and full
    `vitest run` across all workspaces).
  - Build CLI bundle: `pnpm --filter @iron-scribe/cli build`.
  - Oracle regression check (deterministic, no LLM server required):
    - `pnpm --filter @iron-scribe/cli eval:7a -- --provider oracle`
    - `pnpm --filter @iron-scribe/cli eval:7b -- --provider oracle`
    - `pnpm --filter @iron-scribe/cli eval:7c -- --provider oracle`
- **Stage 8E Release Gate (before starting Stage 9 Web UI):**
  - `pnpm --filter @iron-scribe/cli eval:8 -- --provider oracle`: **100% pass**,
    **0 invariant violations**, **0 skipped**.
  - All Stage 7 oracle suites (`eval:7a`, `eval:7b`, `eval:7c`): **100% pass**,
    **0 invariant violations**.
  - Live local-model evaluation (unsandboxed, against local inference server):
    - `pnpm --filter @iron-scribe/cli eval:8 -- --url <server> --runs 3 --out eval-stage8.jsonl --summary eval-stage8.json`
    - Regression spot-check on `eval:7c` (`--runs 3`) to verify `prompts.ts`
      neutralization and `End Turn` menu additions did not regress Stage 7C
      spawn/narration/restraint metrics.
    - Record live metrics (pass rate, invariant violations, schema repairs,
      restraint, latency p50/p95) in `docs/status.md`.
- **Test Rules & Coverage Criteria:**
  - Every new SRD 5.2.1 mechanic (action budget, Innate Sorcery, Dodge, Bless,
    Concentration DC `max(10, floor(damage / 2))`, Short Rest Hit Dice, Long
    Rest full Hit Dice + Exhaustion `-1`) is written test-first from SRD examples
    before implementation.
  - Every state-changing path (multi-step turns, Concentration breaks,
    timed-effect expiry, Short/Long Rest, save/hydrate) has deterministic
    undo/redo and RNG-replay tests.
  - Zero direct imports from `@iron-scribe/system-dnd5e-2024` inside
    `@iron-scribe/orchestrator`, and zero raw `entity.system[...]` reads in
    `apps/cli/src/` after 8E.

---

<!-- Provenance: Indicates initial structural drafting via EGM. -->

_Drafted with EGM_
