# Stage 7 Audit: Bugs, Priorities & Readiness Report

Generated from an audit of branch `stage-7c-awareness` (base commit `97fcc14`, updated against `802f091` plus uncommitted Stage 7C eval suite, live eval runs, and Sneak Attack).
This document records verified gaps, bugs, and architectural risks **without fixing them yet**.

## Baseline Verification

- `pnpm check` (Prettier, ESLint, `tsc -b`, Vitest): **PASS** — 53 test files, 435 tests (includes 10 new tests in `sneak-attack.test.ts`).
- `pnpm --filter @iron-scribe/cli eval:7a -- --provider oracle`: **PASS 100%** (25/25 cases, 0 invariant violations).
- `pnpm --filter @iron-scribe/cli eval:7b -- --provider oracle`: **PASS 100%** (26/26 cases, 0 invariant violations; oracle target accuracy 66.7% [2/3]).
- `pnpm --filter @iron-scribe/cli eval:7c -- --provider oracle`: **PASS 100%** (33/33 cases, 0 invariant violations).
- Live-model evals: Stage 7C (`eval:7c`, 3 runs each, 95 counted / 4 skipped, 0 schema errors) has been run against 4 local models (`eval-stage7c.json`, `eval-stage7c-qwen.json`, `eval-stage7c-mistral.json`, `eval-stage7c-ms3_2.json`), all at **96.8% pass**. Only `eval-stage7c.json` (Gemma) reports invariant violations (3 violations, all on `spawn-garbled-reply-not-guessed` 0/3; see verification below).
- `.cursor/plans/` is gitignored (commit `6902b70`) and not present in the repo.

## Stage 7 Completion Matrix

| Sub-stage | Checklist Area                                                                                                                                    | Status                 | Notes                                                                                                                                                                                                                                                     |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **7A**    | Initiative, group init, ties, turn/round progression, `MAX_COMBAT_STEPS`                                                                          | Done                   | `initiative.ts`, `combat.ts`, `orchestrator/src/combat.ts`                                                                                                                                                                                                |
| **7A**    | Suspended vs. ended encounter, `DEFAULT_MONSTER_VARIANTS`, `npc_attack` facts                                                                     | Done                   | `combat.ts`, `overrides.ts`                                                                                                                                                                                                                               |
| **7B.1**  | Death saves, Exhaustion `-2*level`, raw Nat 1/20, massive damage, Exhaustion 6 death, solo `1d4`h recovery, dying turn, `dead` terminal           | Done (slash-cmd gap)   | Slash commands bypass `isActorDefeated` (P0-4)                                                                                                                                                                                                            |
| **7B.2**  | Multi-target menu/schema, shared dispatcher, spells, slots, Magic Missile per-dart, save actions (`onSuccess: 'other'` excluded), Sorcerer preset | Partially Done         | Downed allies cannot be targeted for healing via menu (P0-3); monster Spellcasting, upcasting, and save-induced conditions deferred                                                                                                                       |
| **7B.3**  | Multiattack variants, Hydra Multiple Heads, recharge procedure, NPC tactical policy                                                               | Done (with bugs)       | Split-target fallback & save-step scoring bugs (P1-2)                                                                                                                                                                                                     |
| **7C.1**  | Narration grounding, display-name outcomes, `Fact.source`/`targetIds` attribution, `--hp` flag                                                    | Done (with edge cases) | `nearby` omitted from narration scene; 0-damage immunity marks hero harmed (P1-3)                                                                                                                                                                         |
| **7C.2**  | Mixed-group 3-slot spawn schema, stored clarify queue, candidate matching                                                                         | Done (with bugs)       | Half-filled slot validation bypass (P0-2); stale `pending` queue across commands (P0-5)                                                                                                                                                                   |
| **7C.3**  | `proximity: engaged \| nearby \| gone`, reinforcements (`joinEncounter`), `engageNearby`, Hide/Search/Surprise                                    | Partially Done         | No `.present` property remains on `Entity`, but `engageNearby` breaks `nearby` waiting & dead/suspended guards (P0-1); reinforcement init drops Exhaustion (P1-1); `eval:7c` suite (33 cases) + 4 live runs added (`eval-stage7c.json` stale — see below) |

---

## P0 — Bugs / Broken Invariants / Blockers

### P0-1: `engageNearby` runs unconditionally before `combatPhase` checks

- **Files:** `packages/system-dnd5e-2024/src/rules/combat.ts` (`dndNextCombatStep`, lines 95–106), `packages/system-dnd5e-2024/src/rules/join-encounter.ts` (`engageNearbyHostiles`, lines 167–186), `packages/orchestrator/src/combat.ts` (`runPlayerTurn`, lines 160–161).
- **Issue:**
  - `dndNextCombatStep` checks `nearbyHostile` (line 95) and `!hasLivingHostiles` (line 102) **before** `combatPhase(state, playerId)` (line 105). A `dead` or `suspended` hero can still trigger `engageNearby` or `endEncounter`, violating the terminal `dead` invariant.
  - Immediately after `openEncounter` rolls initiative for `engaged` creatures only, `runPlayerTurn` calls `advanceCombatUntilPlayer`, which immediately invokes `engageNearby` on Turn 1 before the hero acts. As a result, `nearby` hostiles never wait; they always join immediately (and violate the `initiative` audit check in `apps/cli/eval/stage-7a/lib/audit.mjs` lines 78–88 when a `nearby` hostile exists at combat start).
- **Fix direction:** Move the `phase === 'dead' || phase === 'suspended'` early return above `engageNearby` and `endEncounter`. Define explicit escalation rules for when `nearby` hostiles join (rather than unconditional auto-pull on every `nextCombatStep`).

### P0-2: Half-filled spawn slots bypass `buildIntentSchema` validation

- **Files:** `packages/orchestrator/src/schemas.ts` (`refineSpawnSlots`, lines 96–111), `packages/orchestrator/src/spawn-turn.ts` (`filledSlots`, lines 77–107).
- **Issue:** `refineSpawnSlots` sets `filled = slot.query !== null` and `complete = slot.count !== null && slot.attitude !== null`, then checks `filled !== complete`. If the model returns `{ spawn1Query: null, spawn1Count: 2, spawn1Attitude: null }`, `{ spawn1Query: null, spawn1Count: null, spawn1Attitude: 'hostile' }`, or non-null `proximity` on an empty slot, both flags are `false` and Zod accepts it. `filledSlots` then throws an unhandled `EngineError('invalid_amount')`, aborting the turn instead of triggering `generateObject`'s one repair retry.
- **Fix direction:** Compute `anySet = query !== null || count !== null || attitude !== null || proximity !== null`, require `query !== null && count !== null && attitude !== null` whenever `anySet` is true, and reject non-null `proximity` on empty slots.

### P0-3: Downed allies (0 HP) cannot be targeted by healing spells via the action menu

- **Files:** `packages/system-dnd5e-2024/src/rules/menu.ts` (`targetsOf`, lines 18–30), `packages/system-dnd5e-2024/src/rules/spells.ts` (`resolveHeal`, lines 82–97).
- **Issue:** `targetsOf` filters `entity.hp.current > 0`. Although `healEvents` implements waking a creature at 0 HP, downed allies never receive a `T#` alias, so healing them is unreachable through `engine.perform()`.
- **Fix direction:** Support action-scoped target eligibility, or include living (`!isDead`) unconscious allies when a healing action is on the menu (while guarding damage/attack actions appropriately).

### P0-4: Slash commands bypass `isActorDefeated`, and `/init` overwrites active encounters & ignores Hide/Surprise

- **Files:** `packages/orchestrator/src/orchestrator.ts` (`runAction`, `runSpawn`, `runProcedureTurn`, lines 241–276), `apps/cli/src/session.ts` (lines 246–254), `packages/system-dnd5e-2024/src/rules/initiative.ts` (`rollInitiative`, lines 69–116).
- **Issue:**
  - `runTurn` returns `none` when `isActorDefeated` is true, but `runAction`, `runSpawn`, and `runProcedureTurn` never check it (e.g., `/act A1 T1` on a dead hero runs `runPlayerTurn` and throws `unknown_alias`; `/init` and `/spawn` still mutate state after terminal death).
  - `/init` hardcodes `{ kind: 'initiative', surprised: [] }` (ignoring Hide / `unawareOf`), and `rollInitiative` has no guard against overwriting an active `state.system.encounter`, allowing a mid-combat reset to round 1.
- **Fix direction:** Guard `runAction`, `runSpawn`, and `runProcedureTurn` against `isActorDefeated`; reject `rollInitiative` when an encounter is already active (`invalid_combat_state`); delegate `/init` to `system.encounterStart` or compute `surprised` via the rules system.

### P0-5: Stored clarification queue (`pending`) is not cleared by undo/redo or slash commands

- **Files:** `packages/orchestrator/src/orchestrator.ts` (`pending`, line 50; `runAction`, `runSpawn`, `runProcedureTurn`, `undoTurn`, `redoTurn`, lines 241–290).
- **Issue:** `pending.matched` caches pre-constructed `Entity` instances with generated IDs (e.g. `wolf_1`). If a player receives a clarification prompt, then runs `/undo` or `/spawn wolf`, and then replies with a candidate name, `commitSpawn` can replay stale entities and fail with `duplicate_entity` or commit unexpected state.
- **Fix direction:** Reset `pending = null` in `undoTurn`, `redoTurn`, `runAction`, `runSpawn`, and `runProcedureTurn`.

---

## P1 — Rules Gaps / Architectural Debt / Edge Cases

### P1-1: Reinforcement initiative drops Exhaustion penalty

- **Files:** `packages/system-dnd5e-2024/src/rules/join-encounter.ts` (lines 103–104) vs. `packages/system-dnd5e-2024/src/rules/initiative.ts` (line 56).
- **Issue:** `rollInitiative` subtracts `effects.penalty` (`2 * exhaustion`) from `initiativeBonus`, while `joinEncounter` uses `readCreature(entity, catalog).initiativeBonus` directly.
- **Fix direction:** Extract and share the initiative modifier/roll helper between `initiative.ts` and `join-encounter.ts`.

### P1-2: Multi-target Multiattack fallback bug and NPC policy mis-scoring

- **Files:** `packages/system-dnd5e-2024/src/rules/resolve-multiattack.ts` (lines 66–68), `packages/system-dnd5e-2024/src/rules/npc-policy.ts` (lines 122, 138–140), `packages/system-dnd5e-2024/src/rules/menu.ts` (line 90).
- **Issue:**
  - When `chooseNpcAction` splits a 3+ step Multiattack into `[primary, second]` because `primary` would fall on step 0, `resolveMultiattack` resolves `step >= 2` via `request.targets[step] ?? first`, routing remaining steps back to the dead `primary` where they are skipped instead of hitting `second`.
  - `menu.ts` hardcodes `maxTargets: 3` on every Multiattack variant regardless of `variant.length` (2-step accepts and ignores a 3rd target; 5-head Hydra caps at 3).
  - `npc-policy.ts` multiplies a save step inside Multiattack by `areaTargets` (up to 3), even though `resolveMultiattack` calls `resolveMonsterSave` on only `[targetId]` (1 target).
- **Fix direction:** Fallback to `targets.at(-1)` (or pad `targetAliases` per step in `npc-policy`); set `maxTargets` from `Math.min(3, variant.length)`; pass `1` for `areaTargets` when scoring Multiattack steps.

### P1-3: Narration grounding gaps for `nearby` spawns and 0-damage immunity hits

- **Files:** `packages/orchestrator/src/prompts.ts` (lines 98–108), `packages/system-dnd5e-2024/src/rules/spawn-intent.ts` (line 134), `packages/system-dnd5e-2024/src/rules/deal-damage.ts` (lines 44–49), `packages/orchestrator/src/outcomes.ts` (lines 27–39, 83–85).
- **Issue:**
  - Spawning a `nearby` creature emits a `spawn:` fact (which omits `nearby`), while `buildNarrationPrompt` puts only `engaged` entities in `Creatures in scene:` and forbids mentioning unlisted creatures.
  - `dealDamage` emits `damage` (`0 fire (immunity)`) and `hp` (`hero 10/10`) even when `total === 0`. `heroUnharmed` treats any hostile `hp` fact starting with `${actorId} ` as a wound, and `hurt` treats any `damage`/`hp` fact as someone wounded.
- **Fix direction:** Add a `Nearby (in the distance, not engaged):` section to narration prompts and include `nearby` in the spawn fact; omit the `hp` fact in `dealDamage` when `total === 0` (or check actual HP loss in `outcomes.ts`).

### P1-4: Orchestrator boundary leak reading `entity.system['attitude']`

- **Files:** `packages/orchestrator/src/outcomes.ts` (`hostileStep`, lines 23–25).
- **Issue:** The orchestrator reads a D&D-specific key (`entity.system['attitude'] === 'hostile'`) directly instead of going through `RuleSystem`.
- **Fix direction:** Expose a ruleset-neutral predicate on `RuleSystem` or tag `hostile` on `CombatStep` / `Fact`.

### P1-5: Hide / Awareness edge cases

- **Files:** `packages/system-dnd5e-2024/src/rules/hide.ts`, `packages/system-dnd5e-2024/src/rules/procedures.ts` (lines 125–131), `packages/system-dnd5e-2024/src/rules/death-saves.ts` (lines 91–98).
- **Issue:**
  - `opponents()` uses `isInScene` (`engaged` + `nearby`), so a `nearby` hostile can spot a pre-combat Hide with Passive Perception, whereas `surprisedBy()` only surprises `engaged` opponents.
  - `surprisedBy()` copies `unawareOf` verbatim without filtering out removed/stale IDs (which throw `unknown_entity` in `rollInitiative`) and never clears `unawareOf` when combat starts.
  - Dropping to 0 HP (Unconscious) does not call `breakHideEvents`, leaving an unconscious character `invisible` with `hiddenStealthDc` set.
  - Every `perception` check procedure is hijacked into `resolveSearch` whenever any opponent is hidden (ignoring `input.dc` and preventing ordinary Perception checks), while NPCs never invoke Search.
- **Fix direction:** Scope `resolveHide` Passive Perception checks to `engaged` opponents; validate and clear `unawareOf` on `initiative`; break Hide on unconsciousness; make Search an explicit action/procedure.

### P1-6: Hydra `damageThisTurn` never resets outside combat & inconsistent fact format

- **Files:** `packages/system-dnd5e-2024/src/rules/hydra.ts` (lines 55–108), `packages/system-dnd5e-2024/src/rules/combat.ts` (line 177).
- **Issue:** `hydraTurnEnd` only runs inside `advanceTurn`, so damage to a neutral Hydra (no encounter) accumulates indefinitely. Head loss emits `hydra.id` (`hydra_1 loses a head`) while regrowth emits `hydra.name` (`Hydra grows 2 heads`) without an `hp` fact.
- **Fix direction:** Reset or scope turn damage outside combat (or trigger encounters when attacking neutral creatures) and standardize Hydra fact formatting.

### P1-7: Deferred Stage 7B rules

- **Files:** `packages/system-dnd5e-2024/src/rules/menu.ts`, `packages/system-dnd5e-2024/src/rules/resolve-save.ts`, `packages/system-dnd5e-2024/src/rules/spells.ts` (lines 45–50).
- **Issue:** Monster Spellcasting (including Multiattack choices naming a spell), save-induced conditions (Grappled, Restrained, Poisoned, Frightened), upcasting, and remaining class features (Innate Sorcery; **Sneak Attack is now implemented** in `packages/system-dnd5e-2024/src/rules/sneak-attack.ts` with `Character.rogueLevel` wired to `1` in `apps/cli/src/archetypes.ts`) are not yet implemented. Note `dartAllocation` produces `''` if `darts > 3` with 3 targets (relevant once Magic Missile upcasting is added).

### P1-8: Stage 8 Readiness (Core Rules & Action Economy)

High-friction assumptions to address before building a Web UI:

- **Single-action turn assumption:** `runPlayerTurn` unconditionally calls `system.turnEnd` after one `engine.perform()`. There is no per-turn budget (`action`, `bonusAction`, `reaction`, `movement`, `freeInteraction`), no `End Turn` action, and no action-cost metadata on `MenuAction`.
- **Untimed conditions:** `ConditionState` is `{ ids: string[], exhaustion: number }` with no duration, source entity, concentration tracking, or start/end-of-turn expiry/save hooks.
- **No Reaction / interrupt pipeline:** `nextCombatStep` is strictly sequential; reactions (`Shield`, `Counterspell`, Opportunity Attacks, Hydra `Reactive Heads`) need a trigger/interception phase before damage or movement commits.
- **No Rest / recovery lifecycle:** `spellSlotsUsed`, `usage.ts` (per-rest/per-day), Hit Dice, and Exhaustion reduction lack Short/Long Rest procedures.
- **Theater-of-the-mind range shortcuts:** Melee = 5 ft / ranged > 5 ft is hardcoded in `conditions.ts` (lines 155–160), and `canHide` stands in for cover/obscurement; `proximity` tracks encounter participation, not spatial distance.
- **Flat 3-target decision cap:** `ActionDecision` hardcodes `targetAlias`, `secondaryTargetAlias`, `tertiaryTargetAlias`, constraining larger AoE spells and upcast multi-projectile spells.

---

## P2 — Cleanup / File Size / Minor Test & Eval Gaps

### P2-1: Files over or near the 300-line limit

- Over 300 total lines (passes ESLint only because blank lines and comments are skipped):
  - `packages/orchestrator/src/orchestrator.test.ts` (307 lines)
  - `packages/llm/bin/eval-advanced.mjs` (373 lines; `.mjs` exempt from `max-lines`)
- Close to limit (further edits risk tripping ESLint `max-lines: 300`):
  - `packages/orchestrator/src/orchestrator.ts` (292)
  - `packages/orchestrator/src/schemas.test.ts` (291)
  - `apps/cli/src/session.ts` (286)
  - `packages/orchestrator/src/spawn-turn.test.ts` (284)
  - `packages/system-dnd5e-2024/src/rules/spells.test.ts` (281)
  - `packages/system-dnd5e-2024/src/rules/death-saves.test.ts` (280)

### P2-2: Test & Eval Coverage Gaps

- **Stage 7C eval suite & integration tests:** `apps/cli/eval/stage-7c/` (33 cases) and 4 live-model runs now cover `nearby` proximity spawns, Hide -> Surprise -> attack-breaks-Hide, Search, and multi-slot clarification chains end to end (oracle 100%, 0 invariant violations). Still missing: deterministic Vitest CLI/orchestrator integration tests for those flows, and `narr-unspawned-creature-ignored` currently skips across all 4 live models because prose creatures are read as new spawns.
- **Eval harness bugs:**
  - `apps/cli/eval/stage-7a/lib/soft.mjs` (lines 30–34, 88) checks every turn's narration against the **final** `ctx.state()` and includes `nearby`/`gone` entities, masking early hallucinations.
  - `apps/cli/eval/stage-7b/lib/audit.mjs` (line 44) flags any `npc_attack` during a dying hero's turn as `'a hostile attacked a dying hero'`, even when a hostile legally attacks a conscious friendly ally.
- **Missing unit tests:** Half-filled spawn slots with `query: null`; `runAction`/`runSpawn`/`runProcedureTurn` when `isActorDefeated`; `/undo` clearing `pending`; `joinEncounter` with Exhaustion; `heroUnharmed` on 0-damage immunity; `runAction` with `targetAlias: null` and non-empty `targetAliases` (`orchestrator.ts` line 256).
- **Minor state-sync nit:** `ctx.memory.lastTargetId` (`orchestrator.ts` line 45) is not reverted on `undoTurn`, `redoTurn`, or error rollback.

---

## Stage 7C Live Eval Audit — `eval-stage7c.json` Invariant Violations

- **Observation:** `eval-stage7c.json` (`koboldcpp/gemma-4-26B-A4B-it-qat-uncensored-heretic-UDmerge-Q4_K_XXL`, 3 runs, 95 counted, 4 skipped) reports `pass: 96.8%`, `goalPass: 100%`, `invariantViolations: 3`, and `casesWithViolations: 3`. The only failing case is `spawn-garbled-reply-not-guessed` (`runs: 3, pass: 0`).
  - Note on metric naming: in `apps/cli/eval/stage-7a/lib/report.mjs` (line 49), `casesWithViolations` counts **runs** with violations (`rows.filter((r) => r.invariants.length).length`), not distinct case IDs. All 3 violations occurred in the 3 runs of `spawn-garbled-reply-not-guessed` (1 violation per run); every other case passed 100%.
- **Verification against current code & timestamps:**
  - `behavior.restraint` in `eval-stage7c.json` is `18/18` (`100%`), which includes all 3 runs of `spawn-garbled-reply-not-guessed` (7 restraint checks/run × 3 runs − 3 skipped `narr-unspawned-creature-ignored` = 18). That confirms on all 3 runs `kindsInScene` stayed empty and Turn 2 had `commits.length === 0`.
  - File timestamps show `eval-stage7c.json` was written at `2026-11-08 11:19:29`, **3 minutes before** `apps/cli/eval/stage-7c/lib/audit.mjs` (`11:22:57`) and `apps/cli/eval/stage-7c/cases/spawn.mjs` (`11:22:58`) were last modified.
  - All subsequent runs against the updated `audit.mjs` and `spawn.mjs` — `eval-stage7c-qwen.json`, `eval-stage7c-mistral.json`, `eval-stage7c-ms3_2.json`, and `eval:7c -- --provider oracle` — report **0 invariant violations** and **100% pass** on `spawn-garbled-reply-not-guessed`.
  - Auditing the current `audit.mjs` (7A + 7B + 7C) and `packages/orchestrator/src/orchestrator.ts` confirms no invariant check can fire on a 2-turn `spawn-garbled-reply-not-guessed` run where Turn 1 returns `clarify` and Turn 2 has `commits.length === 0`, empty scene, and no narration (barring `turn.calls > 8`, which contradicts `callsPerTurn: 2.67`, `repairsPerTurn: 0.01`, `schemaErrors: 0`).
- **Status:** Because `eval-stage7c.json` is a `--summary` JSON without an `--out` `.jsonl` trace, the exact 11:19 violation message is not preserved on disk. The evidence indicates `eval-stage7c.json` is a **stale pre-11:22 artifact**, not an active engine invariant bug. **Confirmed:** post-hardening rerun `apps/cli/eval-stage7c-after-audit.json` (Gemma, 3 runs, 95 counted, 4 skipped) passed **100%** with **0 invariant violations** (`spawn-garbled-reply-not-guessed` 3/3). Note soft-probe shifts vs. `eval-stage7c.json`: `grounding` 99.6% → 100%, `attackers` 99.2% → 100%, `innerState` 96.5% → 98.3%, `hideTruth` 96.2% → 88.5%, `nearbyAbsent` 70% → 66.7%, `outcome` 64.9% → 60.4%; behavior `restraint` 100% (18/18) → 83.3% (15/18). Latency improved from p50 4.3 s / p95 5.2 s to p50 2.9 s / p95 3.5 s.

---

## Recommended Next Action

Before starting Stage 8 (Core Rules & Action Economy), execute a short Stage 7 hardening pass:

1. Fix **P0-1 through P0-5** with regression tests.
2. Fix **P1-1 through P1-5** (especially reinforcement Exhaustion, split-target Multiattack fallback, `dealDamage` 0-damage `hp` fact / `nearby` narration, and `hide.ts` `engaged` scoping).
3. Rerun `eval:7c` on Gemma to replace the stale `eval-stage7c.json`, and re-baseline live evals after the hardening fixes.
