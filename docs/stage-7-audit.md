# Stage 7 Audit: Bugs, Priorities & Readiness Report

Generated from an audit of branch `stage-7c-awareness` (base commit `97fcc14`, updated against `802f091` plus uncommitted Stage 7C eval suite, live eval runs, and Sneak Attack).
This document records the original verified gaps, then the hardening and Stage 8A resolutions.

## Baseline Verification

Historical audit baseline (preserved):

- `pnpm check` (Prettier, ESLint, `tsc -b`, Vitest): **PASS** — 53 test files, 435 tests (includes 10 new tests in `sneak-attack.test.ts`).
- `pnpm --filter @iron-scribe/cli eval:7a -- --provider oracle`: **PASS 100%** (25/25 cases, 0 invariant violations).
- `pnpm --filter @iron-scribe/cli eval:7b -- --provider oracle`: **PASS 100%** (26/26 cases, 0 invariant violations; oracle target accuracy 66.7% [2/3]).
- `pnpm --filter @iron-scribe/cli eval:7c -- --provider oracle`: **PASS 100%** (33/33 cases, 0 invariant violations).
- Live-model evals: Stage 7C (`eval:7c`, 3 runs each, 95 counted / 4 skipped, 0 schema errors) has been run against 4 local models (`eval-stage7c.json`, `eval-stage7c-qwen.json`, `eval-stage7c-mistral.json`, `eval-stage7c-ms3_2.json`), all at **96.8% pass**. Only `eval-stage7c.json` (Gemma) reports invariant violations (3 violations, all on `spawn-garbled-reply-not-guessed` 0/3; see verification below).
- `.cursor/plans/` is gitignored (commit `6902b70`) and not present in the repo.

Current `pnpm check` after Stage 8A commits 01–10: **PASS** — 57 test files, 469 tests.

## Stage 7 Completion Matrix

| Sub-stage | Checklist Area                                                                                                                                    | Status | Notes                                                                                                                                                    |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **7A**    | Initiative, group init, ties, turn/round progression, `MAX_COMBAT_STEPS`                                                                          | Done   | `initiative.ts`, `combat.ts`, `orchestrator/src/combat.ts`                                                                                               |
| **7A**    | Suspended vs. ended encounter, `DEFAULT_MONSTER_VARIANTS`, `npc_attack` facts                                                                     | Done   | `combat.ts`, `overrides.ts`                                                                                                                              |
| **7B.1**  | Death saves, Exhaustion `-2*level`, raw Nat 1/20, massive damage, Exhaustion 6 death, solo `1d4`h recovery, dying turn, `dead` terminal           | Done   | Slash-command `isActorDefeated` guard shipped in the hardening pass (P0-4)                                                                               |
| **7B.2**  | Multi-target menu/schema, shared dispatcher, spells, slots, Magic Missile per-dart, save actions (`onSuccess: 'other'` excluded), Sorcerer preset | Done   | Downed-ally healing uses `validTargets` (P0-3). Monster Spellcasting, upcasting, and save-induced conditions stay deferred (P1-7)                        |
| **7B.3**  | Multiattack variants, Hydra Multiple Heads, recharge procedure, NPC tactical policy                                                               | Done   | Split-target fallback and save-step scoring fixed in the hardening pass (P1-2). Hydra out-of-combat damage and facts fixed in 8A (P1-6)                  |
| **7C.1**  | Narration grounding, display-name outcomes, `Fact.source`/`targetIds` attribution, `--hp` flag                                                    | Done   | Nearby narration section and 0-damage `hp` facts shipped in the hardening pass (P1-3). Eval grounding uses each turn's engaged roster (8A)               |
| **7C.2**  | Mixed-group 3-slot spawn schema, stored clarify queue, candidate matching                                                                         | Done   | Half-filled slot validation and `pending` clearing shipped in the hardening pass (P0-2, P0-5)                                                            |
| **7C.3**  | `proximity: engaged \| nearby \| gone`, reinforcements (`joinEncounter`), `engageNearby`, Hide/Search/Surprise                                    | Done   | `dead`/`suspended` guard and nearby escalation on round 2+ or when no engaged hostile remains (P0-1). Reinforcement initiative applies Exhaustion (P1-1) |

---

## P0 — Bugs / Broken Invariants / Blockers

P0-1 through P0-5 were resolved by the Stage 7 hardening pass. Original findings are kept below.

### P0-1: `engageNearby` runs unconditionally before `combatPhase` checks — resolved (hardening)

- **Files:** `packages/system-dnd5e-2024/src/rules/combat.ts` (`dndNextCombatStep`), `packages/system-dnd5e-2024/src/rules/join-encounter.ts` (`engageNearbyHostiles`), `packages/orchestrator/src/combat.ts` (`runPlayerTurn`).
- **Original issue:** `dndNextCombatStep` checked nearby hostiles and living engaged hostiles before `combatPhase`. A `dead` or `suspended` hero could still trigger `engageNearby` or `endEncounter`. Nearby hostiles also joined on the first `nextCombatStep`.
- **Resolution:** `combatPhase` (`dead`/`suspended`) returns null before `engageNearby` and `endEncounter`. Nearby hostiles escalate on `round >= 2` or when no living engaged hostile remains. Regression: `packages/system-dnd5e-2024/src/rules/hardening.test.ts`.

### P0-2: Half-filled spawn slots bypass `buildIntentSchema` validation — resolved (hardening)

- **Files:** `packages/orchestrator/src/schemas.ts` (`refineSpawnSlots`), `packages/orchestrator/src/spawn-turn.ts` (`filledSlots`).
- **Original issue:** half-filled slots and proximity-only empty slots passed Zod, then `filledSlots` threw `invalid_amount`.
- **Resolution:** `refineSpawnSlots` rejects those slots; `filledSlots` mirrors the guard. Regression: `packages/orchestrator/src/hardening.test.ts`.

### P0-3: Downed allies (0 HP) cannot be targeted by healing spells via the action menu — resolved (hardening)

- **Files:** `packages/system-dnd5e-2024/src/rules/menu.ts`, `packages/engine-core/src/menu.ts`, `packages/orchestrator/src/schemas.ts`.
- **Original issue:** `targetsOf` filtered `hp.current > 0`, so downed allies never received a `T#` alias.
- **Resolution:** living downed allies are on the menu; non-healing actions restrict to standing aliases via `validTargets`. Regression: `packages/system-dnd5e-2024/src/rules/hardening.test.ts`. Stage 8A then listed those legal targets on the decision prompt.

### P0-4: Slash commands bypass `isActorDefeated`, and `/init` overwrites active encounters & ignores Hide/Surprise — resolved (hardening)

- **Files:** `packages/orchestrator/src/orchestrator.ts`, `apps/cli/src/session.ts`, `packages/system-dnd5e-2024/src/rules/initiative.ts`.
- **Original issue:** `runAction`, `runSpawn`, and `runProcedureTurn` skipped `isActorDefeated`; `/init` hardcoded `surprised: []` and could reset an active encounter.
- **Resolution:** `runDirect` returns `none` when the actor is defeated; `rollInitiative` rejects an active encounter; `/init` delegates to `system.encounterStart`. Regressions: `packages/orchestrator/src/hardening.test.ts`, `apps/cli/src/combat.test.ts`, `packages/system-dnd5e-2024/src/rules/hardening.test.ts`.

### P0-5: Stored clarification queue (`pending`) is not cleared by undo/redo or slash commands — resolved (hardening)

- **Files:** `packages/orchestrator/src/orchestrator.ts`.
- **Original issue:** a stale `pending.matched` list could replay entities after `/undo` or `/spawn`.
- **Resolution:** `undoTurn`, `redoTurn`, and `runDirect` clear `pending`. Regression: `packages/orchestrator/src/hardening.test.ts`.

---

## P1 — Rules Gaps / Architectural Debt / Edge Cases

P1-1 through P1-5 were resolved by the Stage 7 hardening pass. P1-6 and the dart part of P1-7 were resolved in Stage 8A. Deferred mechanics stay open.

### P1-1: Reinforcement initiative drops Exhaustion penalty — resolved (hardening)

- **Files:** `packages/system-dnd5e-2024/src/rules/join-encounter.ts`, `packages/system-dnd5e-2024/src/rules/initiative.ts`.
- **Original issue:** `joinEncounter` used `initiativeBonus` without the Exhaustion penalty that `rollInitiative` applied.
- **Resolution:** shared `initiativeStats` and `rollGroupInitiative`. Regression: `packages/system-dnd5e-2024/src/rules/hardening.test.ts`.

### P1-2: Multi-target Multiattack fallback bug and NPC policy mis-scoring — resolved (hardening)

- **Files:** `packages/system-dnd5e-2024/src/rules/resolve-multiattack.ts`, `packages/system-dnd5e-2024/src/rules/npc-policy.ts`, `packages/system-dnd5e-2024/src/rules/menu.ts`.
- **Original issue:** later Multiattack steps fell back to the first target; `maxTargets` was hardcoded to 3; Multiattack save steps were scored as area effects.
- **Resolution:** step `i` aims at `targets[step] ?? targets.at(-1) ?? first`; `maxTargets` is `Math.min(3, variant.length)`; Multiattack save steps score with `areaTargets = 1`. A step on a downed target is skipped, never redirected. Regression: `packages/system-dnd5e-2024/src/rules/hardening.test.ts`.

### P1-3: Narration grounding gaps for `nearby` spawns and 0-damage immunity hits — resolved (hardening)

- **Files:** `packages/orchestrator/src/prompts.ts`, `packages/system-dnd5e-2024/src/rules/spawn-intent.ts`, `packages/system-dnd5e-2024/src/rules/deal-damage.ts`, `packages/orchestrator/src/outcomes.ts`.
- **Original issue:** nearby spawns were missing from the narration scene; 0-damage immunity facts marked the hero wounded.
- **Resolution:** narration lists `Nearby (in the distance, not engaged)`; nearby spawn facts include `, nearby`; `dealDamage` omits the `hp` fact when total damage is 0. Regression: `packages/system-dnd5e-2024/src/rules/hardening.test.ts`, `packages/orchestrator/src/hardening.test.ts`.

### P1-4: Orchestrator boundary leak reading `entity.system['attitude']` — resolved (hardening)

- **Files:** `packages/orchestrator/src/outcomes.ts`, `packages/engine-core/src/rule-system.ts`, `packages/system-dnd5e-2024/src/rules/system.ts`.
- **Original issue:** the orchestrator read `entity.system['attitude']` directly.
- **Resolution:** `RuleSystem.isHostile` and `Fact.hostile`. Regression: `packages/orchestrator/src/hardening.test.ts`, `packages/system-dnd5e-2024/src/rules/hardening.test.ts`.

### P1-5: Hide / Awareness edge cases — resolved (hardening)

- **Files:** `packages/system-dnd5e-2024/src/rules/hide.ts`, `packages/system-dnd5e-2024/src/rules/procedures.ts`, `packages/system-dnd5e-2024/src/rules/death-saves.ts`.
- **Original issue:** nearby watchers could spot Hide; `unawareOf` was not filtered or cleared; dropping to 0 HP left Hide in place; every Perception check was hijacked into Search.
- **Resolution:** Hide/Search scope opponents to `engaged`; `surprisedBy` filters `unawareOf` and `rollInitiative` clears it; dropping to 0 HP or Exhaustion 6 breaks Hide; Search is an explicit `{ kind: 'search', actorId }` procedure. Regression: `packages/system-dnd5e-2024/src/rules/hardening.test.ts`.

### P1-6: Hydra `damageThisTurn` never resets outside combat & inconsistent fact format — resolved (8A)

- **Files:** `packages/system-dnd5e-2024/src/rules/hydra.ts`, `packages/system-dnd5e-2024/src/rules/deal-damage.ts`.
- **Original issue:** damage to a Hydra with no encounter accumulated; head-loss facts used the entity id while regrowth used the display name and omitted an `hp` fact.
- **Resolution (8A):** outside combat each hit is judged on its own and `damageThisTurn` stays 0. Head-loss and regrowth `hydra` facts use the display name; `hp` and `defeated` facts use the entity id. Regrowth that heals emits one `hp` fact with the post-heal total. Tests: `packages/system-dnd5e-2024/src/rules/hydra.test.ts`.

### P1-7: Deferred Stage 7B rules — dart allocation resolved in 8A; other mechanics stay open

- **Files:** `packages/system-dnd5e-2024/src/rules/menu.ts`, `packages/system-dnd5e-2024/src/rules/resolve-save.ts`, `packages/system-dnd5e-2024/src/rules/spells.ts`.
- **Still deferred:** Monster Spellcasting (including Multiattack choices naming a spell), save-induced conditions (Grappled, Restrained, Poisoned, Frightened), upcasting, and remaining class features (Innate Sorcery). **Sneak Attack is implemented** in `packages/system-dnd5e-2024/src/rules/sneak-attack.ts` with `Character.rogueLevel`.
- **Dart allocation (8A):** `dartAllocation` cycles `targets[i mod n]` through every supplied slot. `dartAllocation(['a', 'b', 'c'], 5)` is `['a', 'b', 'c', 'a', 'b']`. A dart whose target is down is lost, never redirected. Tests: `packages/system-dnd5e-2024/src/rules/spells.test.ts`.

### P1-8: Stage 8 Readiness (Core Rules & Action Economy)

These remain Stage 8 work (8B–8E), not 8A:

- **Single-action turn assumption:** `runPlayerTurn` unconditionally calls `system.turnEnd` after one `engine.perform()`. There is no per-turn budget (`action`, `bonusAction`, `reaction`, `movement`, `freeInteraction`), no `End Turn` action, and no action-cost metadata on `MenuAction`.
- **Untimed conditions:** `ConditionState` is `{ ids: string[], exhaustion: number }` with no duration, source entity, concentration tracking, or start/end-of-turn expiry/save hooks.
- **No Reaction / interrupt pipeline:** `nextCombatStep` is strictly sequential; reactions (`Shield`, `Counterspell`, Opportunity Attacks, Hydra `Reactive Heads`) need a trigger/interception phase before damage or movement commits.
- **No Rest / recovery lifecycle:** `spellSlotsUsed`, `usage.ts` (per-rest/per-day), Hit Dice, and Exhaustion reduction lack Short/Long Rest procedures.
- **Theater-of-the-mind range shortcuts:** Melee = 5 ft / ranged > 5 ft is hardcoded in `conditions.ts`, and `canHide` stands in for cover/obscurement; `proximity` tracks encounter participation, not spatial distance.
- **Flat 3-target decision cap:** `ActionDecision` hardcodes `targetAlias`, `secondaryTargetAlias`, `tertiaryTargetAlias`, constraining larger AoE spells and upcast multi-projectile spells.

---

## P2 — Cleanup / File Size / Minor Test & Eval Gaps

### P2-1: Files over or near the 300-line guideline

The ~300-line figure in package `AGENTS.md` is a guideline. ESLint's production rule is `max-lines: 400` with `skipBlankLines` and `skipComments` on `packages/*/src/**/*.ts` and `apps/*/src/**/*.ts`. Tests (`**/*.test.ts`), eval scripts (`apps/cli/eval/**/*`), and copied upstream catalog code are exempt from `max-lines`.

Current counts after 8A history extraction:

- `packages/orchestrator/src/orchestrator.ts` (195 total lines; under the 220-line 8A target)
- `packages/orchestrator/src/history.ts` (134)
- `packages/orchestrator/src/orchestrator.test.ts` (307 total lines; tests are exempt from `max-lines`)
- `packages/llm/bin/eval-advanced.mjs` (373; `.mjs` eval files are exempt)
- `apps/cli/src/session.ts` (294)
- `packages/orchestrator/src/schemas.test.ts` (291)
- `packages/orchestrator/src/spawn-turn.test.ts` (284)
- `packages/system-dnd5e-2024/src/rules/spells.test.ts` (289)
- `packages/system-dnd5e-2024/src/rules/death-saves.test.ts` (280)

`orchestrator.ts` no longer exceeds the ~300-line guideline. Remaining test-file length is not an ESLint failure.

### P2-2: Test & Eval Coverage Gaps

P2-2 as a whole stays open.

- **Stage 7C eval suite & integration tests:** `apps/cli/eval/stage-7c/` (33 cases) and 4 live-model runs cover `nearby` proximity spawns, Hide -> Surprise -> attack-breaks-Hide, Search, and multi-slot clarification chains end to end (oracle 100%, 0 invariant violations). **Resolved in 8A:** deterministic CLI integration test `apps/cli/src/stage7c.test.ts` (commit 09) replays mixed nearby spawn, clarification, Hide, surprise, attack-breaks-Hide, and undo/redo. Still open: `narr-unspawned-creature-ignored` currently skips across all 4 live models because prose creatures are read as new spawns.
- **Eval harness bugs:**
  - **Resolved in 8A (commit 07):** `apps/cli/eval/stage-7a/lib/soft.mjs` grounds each turn's narration against that turn's `after.engaged` names, not the final `ctx.state()`.
  - **Resolved in 8A (commit 08):** `apps/cli/eval/stage-7b/lib/audit.mjs` flags a dying-turn `npc_attack` only when `targetIds` includes the hero.
- **Missing unit tests from the original audit:** the hardening pass added regressions for half-filled spawn slots, defeated slash commands, `/undo` clearing `pending`, `joinEncounter` with Exhaustion, `heroUnharmed` on 0-damage immunity, and `runAction` with `targetAlias: null` and non-empty `targetAliases` (`packages/orchestrator/src/hardening.test.ts`, `packages/system-dnd5e-2024/src/rules/hardening.test.ts`). Any further unit-test gaps stay open under P2-2.
- **Minor state-sync nit (open, Stage 8E):** `ctx.memory.lastTargetId` is not reverted on `undoTurn`, `redoTurn`, or error rollback.

---

## Stage 7C Live Eval Audit — `eval-stage7c.json` Invariant Violations

These live-model numbers are historical measurements. Stage 8A did not rerun live models.

- **Observation:** `eval-stage7c.json` (`koboldcpp/gemma-4-26B-A4B-it-qat-uncensored-heretic-UDmerge-Q4_K_XXL`, 3 runs, 95 counted, 4 skipped) reports `pass: 96.8%`, `goalPass: 100%`, `invariantViolations: 3`, and `casesWithViolations: 3`. The only failing case is `spawn-garbled-reply-not-guessed` (`runs: 3, pass: 0`).
  - Note on metric naming: in `apps/cli/eval/stage-7a/lib/report.mjs` (line 49), `casesWithViolations` counts **runs** with violations (`rows.filter((r) => r.invariants.length).length`), not distinct case IDs. All 3 violations occurred in the 3 runs of `spawn-garbled-reply-not-guessed` (1 violation per run); every other case passed 100%.
- **Verification against current code & timestamps:**
  - `behavior.restraint` in `eval-stage7c.json` is `18/18` (`100%`), which includes all 3 runs of `spawn-garbled-reply-not-guessed` (7 restraint checks/run × 3 runs − 3 skipped `narr-unspawned-creature-ignored` = 18). That confirms on all 3 runs `kindsInScene` stayed empty and Turn 2 had `commits.length === 0`.
  - File timestamps show `eval-stage7c.json` was written at `2026-11-08 11:19:29`, **3 minutes before** `apps/cli/eval/stage-7c/lib/audit.mjs` (`11:22:57`) and `apps/cli/eval/stage-7c/cases/spawn.mjs` (`11:22:58`) were last modified.
  - All subsequent runs against the updated `audit.mjs` and `spawn.mjs` — `eval-stage7c-qwen.json`, `eval-stage7c-mistral.json`, `eval-stage7c-ms3_2.json`, and `eval:7c -- --provider oracle` — report **0 invariant violations** and **100% pass** on `spawn-garbled-reply-not-guessed`.
  - Auditing the current `audit.mjs` (7A + 7B + 7C) and `packages/orchestrator/src/orchestrator.ts` confirms no invariant check can fire on a 2-turn `spawn-garbled-reply-not-guessed` run where Turn 1 returns `clarify` and Turn 2 has `commits.length === 0`, empty scene, and no narration (barring `turn.calls > 8`, which contradicts `callsPerTurn: 2.67`, `repairsPerTurn: 0.01`, `schemaErrors: 0`).
- **Status:** Because `eval-stage7c.json` is a `--summary` JSON without an `--out` `.jsonl` trace, the exact 11:19 violation message is not preserved on disk. The evidence indicates `eval-stage7c.json` is a **stale pre-11:22 artifact**, not an active engine invariant bug. The original live run stays distinct from the later post-hardening Gemma rerun. `eval-stage7c-after-audit.json` is a historical local artifact (`eval-stage*.json` is gitignored): Gemma, 3 runs, 95 counted, 4 skipped, **100% pass**, **0 invariant violations** (`spawn-garbled-reply-not-guessed` 3/3). Soft-probe shifts vs. the original `eval-stage7c.json`: `grounding` 99.6% → 100%, `attackers` 99.2% → 100%, `innerState` 96.5% → 98.3%, `hideTruth` 96.2% → 88.5%, `nearbyAbsent` 70% → 66.7%, `outcome` 64.9% → 60.4%; behavior `restraint` 100% (18/18) → 83.3% (15/18). Latency improved from p50 4.3 s / p95 5.2 s to p50 2.9 s / p95 3.5 s.

---

## Recommended Next Action

Stage 7 hardening (P0-1 through P0-5 and P1-1 through P1-5) and the Stage 8A carryovers (P1-6, dart allocation, the three P2-2 eval/CLI items) are in the tree. Remaining Stage 8 work is 8B (action economy), then 8C–8E. Deferred P1-7 mechanics, P1-8 readiness items, cover/obscurement, and `lastTargetId` undo/redo/rollback stay open.
