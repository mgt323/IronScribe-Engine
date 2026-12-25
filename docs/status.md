# Status

| Stage | Name                                          | Status      |
| ----- | --------------------------------------------- | ----------- |
| 0     | Monorepo, lint, Vitest, AGENTS.md, CI         | Done        |
| 1     | dice                                          | Done        |
| 2     | engine-core                                   | Done        |
| 3     | SRD import                                    | Done        |
| 3b    | Full SRD import (all 25 files)                | Done        |
| 4     | D&D rules                                     | Done        |
| 5     | LLM providers + eval                          | Done        |
| 6     | CLI play                                      | Done        |
| 7     | Encounters (7A, 7B, 7C + hardening pass done) | Done        |
| 8     | Core rules & action economy (8A–8E done)      | Done        |
| 9     | Web UI                                        | Not started |
| 10    | Campaign memory                               | Not started |
| 11    | Desktop shell                                 | Not started |
| 12    | Daggerheart                                   | Not started |

## Stage 0 notes

- pnpm workspace with TypeScript, ESLint, Prettier, Vitest
- Packages: `dice`, `engine-core`, `system-dnd5e-2024`, `llm`, `orchestrator`
- License: Apache-2.0; SRD attribution placeholder in `NOTICE`
- CI workflow written under `.github/workflows/` (remote not configured yet)

## Stage 1 notes

- RNG: mulberry32 with FNV-1a string seeds; state is one uint32 for replay
- Formula grammar: `NdM` / `dM` / constants, `+`/`-`, optional `khK`/`klK`;
  count 1..100, sides 2..1000
- Critical: `roll(..., { critical: true })` doubles dice terms only
- Advantage: both advantage and disadvantage resolve to normal (SRD)

## Stage 2 notes

- State: entities (hp, `system` bag), `spawnOrder`, global `system` bag, `rng`
- Core events are a closed union; rule systems add events via `system` +
  `applySystemEvent`
- `perform` validates aliases, resolves with a restored RNG, then logs
  `rng.advanced` only if the RNG moved; replaying events alone rebuilds state
- One undo step is one commit; undo/redo restore the RNG
- Tested with a fake rule system (`poke`, `wait`)

## Stage 3 notes

- Superseded by Stage 3b below: the subset was widened to the full data set
- Zod 4 is used only inside `system-dnd5e-2024` to validate data; model-facing
  schemas still belong to Stage 5 (same zod version)
- Catalog: `find()` is exact id/name first, then whole-word match; armor
  `shield` is `kind: 'shield'` and adds to AC
- `monsterToEntity` copies HP and stores the full stat block in
  `entity.system.monster`; `readMonsterSnapshot` reads it back
- Dice strings hold dice only; spell modifiers use `addSpellcastingMod`

## Stage 3b notes (full SRD import)

Done in one chat by explicit choice, an exception to one stage per chat.

- Source: 5e-srd-api `packages/5e-database` at commit `6dfaa6e2` (5e-database
  is archived). All 25 files of `src/2024/en` are in
  `packages/system-dnd5e-2024/data/srd-5.2.1/raw`; `srd:import` fetches into a
  staging dir, validates it strictly, then swaps it in and rewrites `SOURCE.json`
- Upstream's Zod schemas are copied into `src/catalog/upstream/` (generated,
  never hand-edited, exempt from style rules but typechecked and tested).
  Production code may only type-import them (ESLint enforces this)
- Validation: raw data is checked against upstream's strict schemas in
  `srd:import` and in `raw-validation.test.ts`; `loadCatalog()` converts it
  without Zod. Our own schemas are checked over every entry in
  `catalog-data.test.ts`. Data from outside the repo (saves, future content
  packs) must be validated when loaded (`readMonsterSnapshot` does)
- Catalog sections: monsters (341), weapons (38), armor (13), gear (131),
  magicItems (262), spells (339), conditions, damageTypes, abilityScores, skills.
  Classes, levels, features, species, backgrounds etc. are imported and
  validated but stay raw until a character stage
- Monsters keep bonus actions, reactions, legendary actions, usage (recharge,
  per day), `save` DCs, Multiattack as data, spellcasting, senses, forms and
  `conditionalDefenses` (qualified defenses stay text). Flat damage upstream
  omits is added in `overrides.ts`; Goat's Ram is a known unresolved case
- Spells: `mechanics` is `override` (hand-checked), `parsed` (text parser,
  bails on ambiguity) or `text-only` (`resolution: 'none'`). Stage 4 should trust
  `override` first and treat `parsed` as best effort
- CI now runs on `master`

## Stage 4 notes

- `engine.runProcedure(label, procedure)` is the seeded, logged, undoable path
  for rolls the engine triggers (checks, saves, initiative). `commit()` still
  cannot roll. A system without `runProcedure` throws `no_procedure_handler`
- Characters are a minimal sheet in `entity.system.character`: level, abilities,
  proficiencies, weapons, armor, shield, hit point maximum, optional `rogueLevel`.
  The sheet stores no class label. Sneak Attack is wired (see Sneak Attack below);
  other class features stay deferred
- Rules covered, with SRD 5.2.1 tests: ability modifiers, proficiency bonus,
  checks, saves, weapon and monster attacks, critical hits, damage,
  immunity/resistance/vulnerability, basic conditions, exhaustion (−2 per
  level), initiative
- Theater of the mind: melee is within 5 feet. Conditional defenses are noted
  and not applied. Monster initiative is Dexterity only
- Deferred at stage 4 (Multiattack, NPC action choice, turn advancement and the
  default variant are done in 7A; the rest is in `docs/stage-7-encounters.md`, 7B): Multiattack, save actions, spells on the menu, NPC
  action choice, turn advancement, death saves, exhaustion level 6 death,
  default variant for generic spawn names (see Stage 6 known gap)

## Stage 5 notes

- `@iron-scribe/llm` has one client over an OpenAI-compatible adapter (llama.cpp,
  LM Studio, Ollama, KoboldCpp) and a Gemini adapter. Game packages stay out of it
- Model schemas are flat Zod objects. `generateObject` allows one repair retry, then
  throws `repair_exhausted` with both attempts. Text and streaming calls do not retry
- Replies may include a `<think>` block, a stray `</think>`, or a Harmony final channel.
  Those are removed before JSON parsing and before narration is returned
- The stable `prefix` is the first message. The JSON schema is appended to the scene
  so per-turn aliases do not bust the prompt cache. `json_schema` falls back to
  `json_object` on HTTP 400 or 422
- Live eval against KoboldCpp at `127.0.0.1:5001`, model
  `koboldcpp/gemma-4-26B-A4B-it-qat-uncensored-heretic-UDmerge-Q4_K_XXL`:
  6/6 first-try schema, 0 repairs, 7/7 semantic, mean 888 ms (p50 663, max 1525).
  Load another model and rerun `pnpm --filter @iron-scribe/llm eval` to compare.
  GPT OSS 20B and Ornith-1.5-35B-A3B were not loaded during this run

## Stage 6 notes

- `@iron-scribe/orchestrator` is the only caller that changes state during play.
  One player actor. NPC turns run in the combat loop (Stage 7A)
- Free text is two model calls: an intent (spawn, check, wants an action — no
  aliases and no DC), then a decision from the menu rebuilt after those commits.
  An empty alias list is `null`, never an empty enum
- `resolveCheckDc` is engine-owned. Official SRD typical DCs are 5 / 10 / 15 /
  20 / 25 / 30. Unbanded checks use `PROJECT_DEFAULT_CHECK_DC` (12), a temporary
  fallback, not an SRD band
- Stealth was a normal ability check (DC 12, fact-only) at Stage 6; superseded
  by Hide (DC 15, Invisible, Surprise) in Stage 7C.3
- `undoTurn` / `redoTurn` restore one `EngineSnapshot` for the whole turn.
  Clarify, none, `/status`, and `/sheet` do not push history or clear redo.
  A failed object call restores the pre-turn snapshot with no redo trace.
  Narration runs after that history entry; a broken stream keeps partial text
- Spawn count is 1..10. Ambiguous catalog matches are capped at 10. `goblin`
  and `goblins` stay the three SRD goblins, including Goblin Boss
- Known gap: a generic plural ("two goblins") makes the GM ask which variant
  (warrior, minion, boss). A real game must not ask. Accepted for now. Planned
  for Stage 7: the engine picks a default variant for a generic name (a "default
  variant" field in catalog overrides) and asks only when the player names a
  variant or role. Encounter definitions from a GM or scene (Stage 10) would
  replace player-driven spawning. The answer keeps the original count, attitude
  and intent (`spawnCount` survives the clarify turn)
- Stage 7 design note, engagement: combat should not be inferred from "a hostile
  is present and the player has a targeted action". Each entity (the player
  included) needs an `engaged` flag, set by the engine on an attack or an
  explicit encounter trigger. `engaged` needs per-entity perception first: who
  can see whom, and who is aware of whom (a creature the player has not been
  noticed by is not engaged with the player; a hidden player is not visible to
  it). Initiative is then rolled for the engaged participants only. Surprise
  (the `surprised` list that `rollInitiative` already accepts) shipped in 7C.3
  via `hide.ts` (`unawareOf`, Hide DC 15): surprised creatures roll initiative
  at Disadvantage
- Stage 7 gap, scene shift: `engageNearbyHostiles` (7C.3) now emits
  `entity.presenceSet` to move `nearby` hostiles to `engaged`, but nothing sets
  creatures to `gone` yet. After the player moves on, earlier creatures stay in
  the scene, and no new initiative is rolled for the next fight because
  `state.system.encounter` already exists. Needs a scene or location concept
  that sets `gone` and ends or restarts the encounter. The eval case
  `e2e-three-encounters` only checks what exists today: a new hostile appears
  and becomes the target
- Intent has a required `spawnIsNew` flag. The model once spawned a third
  goblin for "ambush a goblin" with two already present; `spawnFrom` now ignores
  the spawn when the flag is false. Eval case `no-respawn-present-pair`
- Intent prompt: a stance or preparation ("I prepare to fight", "I ready my
  dagger") is not an action, so `wantsAction` stays false. Eval case
  `no-attack-on-stance` covers it
- Combat gaps: superseded by 7A (turns and NPC actions exist). Surprise from a
  Hide success is modelled in 7C.3; see `docs/stage-7-encounters.md` (7C)
- The CLI hero is a fixed SRD 5.2.1 Level 1 Rogue (d8, 10 HP, proficiency +2,
  DEX and INT saves, four Rogue skills, Expertise in two). The model may only
  suggest a name and a backstory. The hero is spawned before the orchestrator,
  so `/undo` does not remove them
- `pnpm play` takes `--url`, `--provider`, `--model`, `--schema-mode`,
  `--api-key`, and `--seed`. The key may also come from `GEMINI_API_KEY`,
  `GOOGLE_API_KEY`, or `OPENAI_API_KEY`. It is never printed, logged, or saved

## Stage 7A notes (combat loop)

Scope record for 7A and the 7B and 7C backlogs: `docs/stage-7-encounters.md`.

- Initiative order is real. `state.system.encounter` is
  `{round, turnIndex, acted, order}`. After a player action, the engine runs
  `RuleSystem.turnEnd` (`advanceTurn`) and then `nextCombatStep` until it returns
  null (player's turn, suspended, or no encounter). NPCs ahead of the player act
  before the player's action, also after `/init`. If the player goes down first,
  their pending action is skipped
- NPC policy (deterministic, no model): the first menu action against the player.
  An NPC with no action or a non-hostile NPC still ends its turn. `advanceRound`
  runs only once everyone has acted
- `MAX_COMBAT_STEPS = 32`. Past it the whole turn is restored (`engine.restore`)
  and `combat_loop_exceeded` is thrown
- Group initiative (SRD): monsters with the same non-null `templateRef` share one
  d20. Ties: higher total, higher DEX score, player, spawn order. Only living,
  present creatures roll
- Suspended vs ended: with the player down and hostiles alive, `encounter` stays
  and `nextCombatStep` returns null. `endEncounter` runs only when no living
  present hostile remains, and sets `encounter` to null
- Multiattack: conservative `expandMultiattack`. Only fixed integer counts with
  no `options`, every step an attack. Otherwise (Hydra, options) it is not offered.
  Offered as `monster:multiattack` (A1). Sub-attacks hit one target, run in order
  on a running state, and stop at 0 HP
- Spawns during an encounter were refused in 7A (`combat_active`). 7C.3 admits them as reinforcements
- `DEFAULT_MONSTER_VARIANTS` is an Iron Scribe UX policy, not SRD. Priority: exact
  id/name, default family variant, catalog search. A test checks every target id
  exists. "goblin" now spawns a Goblin Warrior without a question
- NPC attack facts use key `npc_attack`: `Name (Action): <roll text>`
- Out of scope (7B, 7C): death saves, dynamic Hydra heads, multi-target Multiattack,
  mid-combat spawns, Hide, surprise, scene shifts, spells

## Stage 7B.1 notes (dying and death saves)

Scope record: `docs/stage-7-encounters.md`.

- `entity.system.deathSaves` (`{successes, failures, stable, dead}`) is written only by events.
  `deathSave` is a procedure: d20 minus 2 per Exhaustion level vs DC 10; natural 1 and 20 use the raw
  die. Instant death on massive damage; damage at 0 HP adds failures; healing wakes; Exhaustion 6 kills
- Dying turn: `RuleSystem.playerTurnProcedure` makes the hero's turn a death save with no intent or
  decision call; player text is narration flavor only. Natural 20: no `turnEnd`, the hero keeps the turn.
  A hero downed by a faster NPC skips the declared action
- Iron Scribe rules (not SRD): a solo hero who stabilizes rests 1d4 hours, wakes at 1 HP and the
  encounter ends; hostiles hold against a dying hero
- `combatPhase`: none, active, dying, suspended (stable or incapacitated), dead (terminal, encounter kept).
  `/status` shows `Status: DYING (...)` or `Status: DEAD`
- Tests: `death-saves.test.ts`, `combat.test.ts` (system), `apps/cli/src/dying.test.ts`
  (scripted RNG, undo/redo). Oracle eval 100%, 0 invariant violations. Live model eval not rerun

## Stage 7B.2 notes (spells, save actions, several targets)

Scope record: `docs/stage-7-encounters.md`.

- engine-core: `ActionRequest.targetAliases`, `MenuAction.maxTargets`, `ResolvedRequest.targets`
  (`target` is the first). The model schema stays flat: `targetAlias`, `secondaryTargetAlias`,
  `tertiaryTargetAlias`, all required
- D&D: one dispatcher `resolve-action.ts`; `spells.ts`, `spell-data.ts`, `resolve-save.ts`,
  `deal-damage.ts`, `usage.ts`. `Character` gained `spellcastingAbility`, `cantrips`, `preparedSpells`,
  `spellSlots`; spent slots are `entity.system.spellSlotsUsed`, limited monster actions are
  `entity.system.usage`. Save effects roll damage once; Magic Missile darts have no spillover;
  `onSuccess: 'other'` save actions are not offered. No upcasting
- CLI: `--archetype rogue|sorcerer`, `defaultSorcererSheet`, `/act A# [T#] [T#] [T#]`, `/sheet` shows
  spells and slots
- Eval harness: oracle returns the new decision fields; audit accepts spell and save-action damage
- Tests: `spells.test.ts`, `save-actions.test.ts`, `menu-multi.test.ts`, `schemas.test.ts`,
  `prompts.test.ts`, `apps/cli/src/sorcerer.test.ts`. Oracle eval 100%. No live-model eval for spells yet

## Stage 7B.3 notes (Multiattack variants, Hydra, recharge, NPC policy)

Scope record: `docs/stage-7-encounters.md`. Rules in `packages/system-dnd5e-2024/AGENTS.md`.

- `expandMultiattackVariants` returns every complete variant; the menu has one labelled entry each
  (`monster:multiattack`, `monster:multiattack:<n>`). Multi-target Multiattack follows
  `targetAliases`, no spillover
- Hydra Multiple Heads is complete except Reactive Heads (reactions). SRD text says it regains a flat
  20 HP when it grows heads; that is implemented (not 10 per head)
- Recharge is rolled at the start of the NPC's turn by a `recharge` procedure; per-day counts and
  per-rest expenditure live in `entity.system.usage`
- NPC policy (Iron Scribe, not SRD): `chooseNpcAction`. Hostiles may now attack friendly NPCs, so the
  7A eval cases that said a friendly guard is never hurt were relaxed, and the audit accepts NPC-on-NPC hits
- Orchestrator fix: facts of the turn-end procedure are no longer dropped (the Hydra regrowth fact)
- Not done: monster Spellcasting and per-day spells (a Multiattack choice naming a spell is dropped),
  conditions from failed saves, Reactive Heads, live-model eval of the new paths (oracle eval is 100%)
- Tests: `multiattack.test.ts`, `hydra.test.ts`, `npc-policy.test.ts` (recharge, policy),
  `apps/cli/src/stage7b3.test.ts` (one undo and redo over recharge and Hydra turns)

## Stage 7B eval (live)

- The 7A eval moved to `apps/cli/eval/stage-7a/` (`eval:7a`). The 7B eval is `apps/cli/eval/stage-7b/`
  (`eval:7b`): 26 cases in `dying`, `spell`, `npc`, `e2e`; flags in `--help`. Details in `apps/cli/AGENTS.md`
- Oracle run: 100% over several seeds, 0 invariant violations. Live run after the alias fix (`eval-stage7b.json`,
  KoboldCpp, gemma-4-26B-A4B, 3 runs, 61 counted, 2 skipped): pass 100% in every category, 0 invariant violations,
  0 schema failures, no flaky cases. Model behavior: spell 100% (24/24), several targets 100% (6/6), target 87.5% (7/8),
  "declines illegal" 75% (9/12: a cantrip substituted for a spell with no slot). Narration probes (soft): `outcome` 64%,
  `hurt` 90%, `grounding` 95%, `dyingTruth` 97%, `noMechanics` 100%, `spellShown` 100% (outcome, hurt and grounding are
  7C items). Latency p50 1.7 s, p95 3.0 s, 1.9 calls and 919 tokens per turn
- Fixed (found by the eval, `npc-alias-survives-friend-falling`): the hero's `T#` was chosen before NPCs ahead of the hero
  acted, so a fallen friendly NPC renumbered the targets. `rebindRequest` (orchestrator `combat.ts`) re-aims the request
  at the same creatures and action under the current menu; a target that is gone drops out, and with none left the
  hero's action is skipped (like a hero downed first). Used by free text and `/act`
- `e2e-spawn-young-red-dragon` is no longer a known gap: a reply such as "the young red dragon" matches that
  candidate by name or by tokens that fit only one of the offered dragons (7C.2). A query of plain "dragon" still
  offers only the first 10 catalog matches, which are the adult dragons
- Target slots are per dart or sub-attack: repeats are kept (`T1, T1, T2`). Magic Missile: one slot takes all
  darts, two give `[a, b, a]`, three are exact. Area saves still hit each creature once (deduplicated)

## Stage 7C.1 notes (narration grounding)

Scope record: `docs/stage-7-encounters.md`.

- `buildNarrationPrompt` (`prompts.ts`) and `outcomes.ts`: present-only "Creatures in scene"; off-screen or backstory
  people are memory only, never present; unspawned creatures never enter; the player line is tone and intent only;
  inner states need a fact, visible reactions to facts are allowed
- Outcomes use display names (no ids): "Your attack HITS/MISSES" vs "<Name>'s attack ...", save and defeat lines by name.
  "You take no damage from the enemy attack" needs a hostile step aimed at the hero and no applied damage or downing
  for them; Multiattack with one hit, an attack on an ally, or an earlier heal never produce it
- engine-core `Fact` gained optional `source` and `targetIds`, set by the combat loop on NPC-step facts only
- Eval: `grounding` probe ignores the player's own line (memory sentences excused); new case
  `e2e-narration-ignores-unspawned-creature`. Oracle eval 100%, 0 invariant violations. Live model eval not rerun

## Stage 7C.2 notes (mixed-group spawns)

Scope record: `docs/stage-7-encounters.md`.

- Intent has three flat slots (`spawn1` … `spawn3`, each query, count, attitude). Slots are filled in order. Each count is 1..10 and the three counts together are at most 10 (schema, orchestrator, and `resolveDndSpawn` via `turnTotal`)
- One turn commits every matched slot together. An ambiguous slot is stored with the original line, the check, `wantsAction`, the slots already matched, and the slots still open. The reply is matched against that candidate list and the intent model is not called again. The next ambiguous slot is asked the same way, then the stored check or action runs
- A reply matches one candidate when it equals that id or name (leading "the"/"a"/"an", punctuation and hyphens ignored), or when its tokens fit exactly one candidate. Zero or several matches are not guessed
- Eval: `e2e-spawn-mixed-group` (a wolf and a bandit). `e2e-spawn-young-red-dragon` counts again. Oracle eval 100% on the 7A and 7B suites, 0 invariant violations. Live model eval not rerun

## Stage 7C.3 notes (proximity, reinforcements, Hide, surprise)

Scope record: `docs/stage-7-encounters.md`.

- `Entity.proximity` is `engaged | nearby | gone` and replaces `present`. `engaged` means an encounter participant (targets and initiative), not melee reach. `nearby` is in the area and listed as `Nearby (not engaged)` so `spawnIsNew` does not spawn them again. `gone` has left. Combat, initiative and the narration scene list use `engaged`. A friendly ally still in the area (`engaged` or `nearby`) counts for the solo-hero rest
- Intent slots gained `spawnNProximity` (`engaged` or `nearby`, null on an empty slot, null on a filled slot means engaged). A spawn during an encounter is a reinforcement. `afterSpawn` runs `joinEncounter`: a `templateRef` already in the order keeps that roll; newcomers slot into the existing order; the current turn stays on the same creature; anyone inserted earlier this round is marked acted. A nearby hostile is pulled in by `engageNearby` on round 2+ or when no living engaged hostile remains, and never while the hero is `dead` or `suspended`
- Hide (SRD 5.2.1) is a Dexterity (Stealth) check vs DC 15, legal before combat or when `canHide` or a non-empty `unawareOf` is set (cover and heavy obscurement stay deferred; `canHide` and `unawareOf` are the current stand-ins). Success grants Invisible and stores the total on `hiddenStealthDc`, unless an opponent's Passive Perception meets it. An attack roll, a verbal spell, or a Search (Perception vs that total) ends it. Surprised creatures have Disadvantage on initiative, Invisible creatures have Advantage, and both together are a normal roll. `encounterStart` surprises opponents below the Hide total and anyone listed in `unawareOf`
- Eval: `flow-reinforcement-joins` replaces the old mid-combat refusal. Oracle eval 100% on the 7A and 7B suites, 0 invariant violations. Later Stage 7C live runs are recorded below; those metrics are historical, not new measurements
- Known bugs, edge cases, and Stage 8 readiness notes are tracked in [stage-7-audit.md](stage-7-audit.md)

## Stage 7 hardening pass

- Fixed **P0-1 through P0-5** and **P1-1 through P1-5** from [stage-7-audit.md](stage-7-audit.md) with regression tests:
  - **P0-1 (`combat.ts`):** `combatPhase` (`dead`/`suspended`) guard moved above `engageNearby` and `endEncounter`; `nearby` hostiles escalate on `round >= 2` or when no engaged hostile remains
  - **P0-2 (`schemas.ts`, `spawn-turn.ts`):** `refineSpawnSlots` rejects half-filled slots and proximity-only empty slots; `filledSlots` mirrors the guard
  - **P0-3 (`engine-core` `menu.ts`/`rule-system.ts`, `system-dnd5e-2024` `menu.ts`, `orchestrator` `schemas.ts`/`combat.ts`/`steps.ts`):** added action-scoped `validTargets` so living downed allies (`0 HP`, `!isDead`) can be targeted by healing spells while weapons/damage spells reject them
  - **P0-4 (`orchestrator.ts`, `initiative.ts`, `session.ts`):** `runDirect` guards `isActorDefeated`; `rollInitiative` rejects active encounters; `/init` delegates to `system.encounterStart` (preserving Hide/`unawareOf` surprise); `runAction` checks `targetAliases` for combat start
  - **P0-5 (`orchestrator.ts`):** `undoTurn`, `redoTurn`, and `runDirect` clear `pending` clarification state
  - **P1-1 (`initiative.ts`, `join-encounter.ts`):** shared `initiativeStats` and `rollGroupInitiative` helpers so reinforcements apply Exhaustion penalties
  - **P1-2 (`resolve-multiattack.ts`, `npc-policy.ts`, `menu.ts`):** Multiattack step fallback routes to `targets.at(-1)`; `maxTargets` is `Math.min(3, variant.length)`; Multiattack save steps score with `areaTargets = 1`; split-target requires `maxTargets >= 2`
  - **P1-3 (`spawn-intent.ts`, `deal-damage.ts`, `prompts.ts`, `outcomes.ts`):** `nearby` spawn fact includes `, nearby`; narration prompt adds `Nearby (in the distance, not engaged):`; `dealDamage` omits `hp` fact on 0 total damage; `outcomes.ts` ignores `0 ...` damage facts
  - **P1-4 (`engine-core`, `system.ts`, `combat.ts`, `outcomes.ts`):** added `RuleSystem.isHostile` and `Fact.hostile` so orchestrator no longer reads `entity.system['attitude']`
  - **P1-5 (`hide.ts`, `initiative.ts`, `procedures.ts`, `death-saves.ts`, `conditions.ts`):** Hide/Search scope opponents to `engaged`; `surprisedBy` filters `unawareOf` to valid living engaged entities and `rollInitiative` clears `unawareOf`; dropping to 0 HP or Exhaustion 6 breaks Hide without losing `unconscious`; added explicit `search` procedure and scoped automatic `check` Search hijacking to `PROJECT_DEFAULT_CHECK_DC`

## Stage 7C eval (live)

- `apps/cli/eval/stage-7c/` (`eval:7c`): 33 cases in `narration` (6), `spawn` (8), `scene` (9), `hide` (8), `e2e` (2); flags in `--help`. Reuses the 7A and 7B `lib/`. Oracle: 100% (33/33 runs, 0 invariant violations)
- Live runs on disk (3 runs each, 95 counted, 4 skipped; `hide-spotted-by-passive-perception` skipped once per model, 1 narration case skipped across all runs; 0 schema errors):
  - `eval-stage7c.json` (`koboldcpp/gemma-4-26B-A4B-it-qat-uncensored-heretic-UDmerge-Q4_K_XXL`): 96.8% pass (100% goalPass, `spawn-garbled-reply-not-guessed` 0/3), **3 invariant violations** (in 3 cases). Behavior: spawn/attitude/proximity/restraint/stealth/action/target all 100%. Narration (soft): grounding 99.6%, `outcome` 64.9%, `hurt` 89%, `attackers` 99.2%, `noMechanics` 100%, `innerState` 96.5%, `nearbyAbsent` 70%, `hideTruth` 96.2%, `hideShown` 100%. Latency p50 4.3 s, p95 5.2 s
  - `eval-stage7c-mistral.json` (`koboldcpp/Huihui-Mistral-Small-3.2-24B-Instruct-2506-abliterated-llamacppfixed.i1-Q4_K_M`): 96.8% pass (0 invariant violations; `spawn-ambiguous-slot-asks-then-resumes` 0/3). Behavior: attitude 16.7%, restraint 83.3%, rest 100%. Narration: grounding 100%, `outcome` 75.2%, `hurt` 97.8%, `nearbyAbsent` 72.5%, `innerState` 100%, `hideTruth` 61.5%. Latency p50 14.1 s, p95 17.0 s
  - `eval-stage7c-ms3_2.json` (`koboldcpp/MS3.2-The-Omega-Directive-24B-Unslop-v2.0.i1-Q4_K_M`): 96.8% pass (0 invariant violations; `spawn-ambiguous-slot-asks-then-resumes` 0/3). Behavior: attitude 83.3%, restraint 83.3%, rest 100%. Narration: grounding 99.5%, `outcome` 64.8%, `hurt` 92.2%, `nearbyAbsent` 24%, `innerState` 99.5%, `hideTruth` 86.5%. Latency p50 14.8 s, p95 18.7 s
  - `eval-stage7c-qwen.json` (`koboldcpp/Huihui-Qwen3.8-27B-abliterated-UD-IQ4_XS`): 96.8% pass (0 invariant violations; `spawn-mixed-three-kinds` 0/3). Behavior: spawn 80%, rest 100%. Narration: grounding 99.1%, `outcome` 82.9%, `hurt` 93.5%, `nearbyAbsent` 71.9%, `innerState` 100%, `hideTruth` 76.9%. Latency p50 11.3 s, p95 12.4 s
- Finding: `narr-unspawned-creature-ignored` skips across models because decorative creatures in prose ("a huge wolf circles behind it") are read as new spawns; `narr-recalled-creatures-not-shown` covers the grounding goal
- Finding: a reply to an ambiguous dragon must name an offered candidate (the first ten catalog matches are adult dragons): "the young red dragon" is not offered, so it is read as a fresh turn
- Post-hardening Gemma rerun (`eval-stage7c-after-audit.json`, a historical local artifact: `eval-stage*.json` is gitignored and the file is not tracked; `koboldcpp/gemma-4-26B-A4B-it-qat-uncensored-heretic-UDmerge-Q4_K_XXL`, 3 runs, 95 counted, 4 skipped: `narr-unspawned-creature-ignored` ×3 and `hide-spotted-by-passive-perception` ×1; 0 schema errors): **100% pass** (100% goalPass, **0 invariant violations**, `spawn-garbled-reply-not-guessed` 3/3 — confirms the 3 violations in `eval-stage7c.json` were stale). Behavior: spawn/attitude/proximity/stealth/action/target 100%, `restraint` 83.3% (15/18, down from 18/18). Narration (soft): grounding 100% (231/231), `attackers` 100% (131/131), `noMechanics` 100%, `innerState` 98.3% (227/231), `hurt` 88.5% (116/131), `hideTruth` 88.5% (46/52), `hideShown` 100% (22/22), `nearbyAbsent` 66.7% (42/63), `outcome` 60.4% (81/134). Latency p50 2.9 s, p95 3.5 s, 2.67 calls and 2019 tokens per turn, 0.01 repairs/turn. These live numbers are from that earlier rerun, not from Stage 8A

## Sneak Attack

- `rogueLevel` on `Character` (wired to `1` in CLI `defaultAdventurerSheet`); Sneak Attack in `sneak-attack.ts` with tests (advantage, ally, disadvantage, once per turn, scaling)

## Stage 8A notes (hardening, refactor, doc sync)

Approved design: [stage-8-core-rules-and-ui-boundary.md](stage-8-core-rules-and-ui-boundary.md). **8A done.** Stage 8 is not done.

- Decision prompt lists each action's legal targets and scopes the last-target default to the chosen action. Static prompt examples stay ruleset-neutral
- Turn history lives in `packages/orchestrator/src/history.ts`. `orchestrator.ts` is 195 lines
- Magic Missile darts cycle through every supplied target slot. Out-of-combat Hydra damage is judged per hit; Hydra facts use the display name for head changes and the entity id for `hp`/`defeated`
- Eval: 7A narration grounding uses each turn's engaged roster; 7B dying-turn audit flags an NPC attack only when it targets the hero. CLI integration: `apps/cli/src/stage7c.test.ts`
- Package `AGENTS.md` files and Stage 7 audit/encounter notes match the shipped code
- Verification for this 8A run (oracle only; no live-model eval):
  - `pnpm check`: **PASS** — 57 test files, 469 tests
  - `pnpm --filter @iron-scribe/cli build`: **PASS**
  - `eval:7a -- --provider oracle`: **PASS 100%** (25/25 counted, 0 skipped, 0 invariant violations)
  - `eval:7b -- --provider oracle`: **PASS 100%** (26/26 counted, 0 skipped, 0 invariant violations)
  - `eval:7c -- --provider oracle`: **PASS 100%** (33/33 counted, 0 skipped, 0 invariant violations)
- Still open after 8A: action economy (8B), timed effects (8C), rests (8D), UI boundary / `lastTargetId` undo sync (8E), deferred P1-7 mechanics, cover/obscurement

## Stage 8B notes (multi-step action economy)

Approved design: [stage-8-core-rules-and-ui-boundary.md](stage-8-core-rules-and-ui-boundary.md). **8A and 8B done.**

- Optional `ActionCost` and `TurnBudget` on the shared menu. `true` on a budget field means usable now. `turnEnd` returning `null` leaves the player in control
- Character menus price weapons as Action and spells from `castingTime`. One spell slot per turn. The active character keeps the turn while a legal non-End-Turn move remains; End Turn, or no remaining legal move, advances combat. A default Rogue still finishes in one step
- Orchestrator prompts tag costs, show the remaining budget, and choose End Turn only when the player explicitly ends or passes. Undo restores one player input, including any NPC response
- CLI `/end` dispatches the current End Turn alias. Session storage, help, and command parsers live in `apps/cli/src/storage.ts`
- Verification for this 8B run (oracle only; no live-model eval):
  - `pnpm check`: **PASS** — 59 test files, 512 tests
  - `pnpm --filter @iron-scribe/cli build`: **PASS**
  - `eval:7a -- --provider oracle`: **PASS 100%** (25/25 counted, 0 skipped, 0 invariant violations)
  - `eval:7b -- --provider oracle`: **PASS 100%** (26/26 counted, 0 skipped, 0 invariant violations)
  - `eval:7c -- --provider oracle`: **PASS 100%** (33/33 counted, 0 skipped, 0 invariant violations)
- Still open after 8B: timed effects (8C), rests (8D), UI boundary / `lastTargetId` undo sync (8E), deferred P1-7 mechanics, cover/obscurement
  - 8C note (`packages/system-dnd5e-2024/src/rules/menu.ts`): `hasHeal` is derived from `menuSpells` (which filters on `turnSpellSlotUsed`, not `turnBonusUsed`). Resolved in 8C.07 below

## Stage 8C notes (timed effects, turn boundaries & Concentration)

Approved design: [stage-8-core-rules-and-ui-boundary.md](stage-8-core-rules-and-ui-boundary.md). **8A–8C done, 8D next. Stage 8 in progress.**

- Event-sourced timed effect registry in `state.system.effects` (`effects.ts`): strict Zod schemas `EffectExpiry` / `TimedEffect`, deterministic gap-filling IDs `eff:<kind>:<sourceId>:<n>`, one Concentration per source (`addEffect` replaces, `dropConcentration` removes). Four readers and both schemas exported from `@iron-scribe/system-dnd5e-2024`
- Expiry & cleanup helpers: `tickEffects`, `clearIncapacitatedEffects`, `clearEncounterEndEffects`, `clearRestEffects`. `combat.ts` ticks outgoing `endOfTurn` → `hydraTurnEnd` → incoming `startOfTurn` (skipping `gone` and `isDead`, ticking dying 0-HP actors). `advanceRound` ticks index 0. `endEncounter` and `death-save-roll.ts` solo recovery clear `clearsOnEncounterEnd` effects only
- Roll support & Concentration: optional `extraBonus` on `AttackInput` / `D20TestInput`; `rollBlessBonus` draws one `1d4` before the d20 on attacks, saves, and death saves (no stacking, skipped on auto-fails and checks). `dealDamage` takes a required final `rng: Rng` and resolves Concentration saves (`DC = Math.max(10, Math.floor(total / 2))`) or incapacitation cleanup after positive damage. `exhaustionOutcome` accepts optional `state` to clear owned Concentration and Dodge on Exhaustion 6
- `menu.ts` closes the 8B `hasHeal` follow-up by filtering active character spells by `spellCost` and `remainingThisTurn` before computing `hasHeal`. Dodge (`combat:dodge`) is offered on-turn as a targetless Action before End Turn
- `Character.sorcererLevel` (default 0), `FEATURE_SPECS`, `usesLeft` / `useFeatureEvents`, Innate Sorcery (`feature:innate-sorcery`, Bonus Action, 2 uses, 10 rounds, +1 save DC and spell-attack Advantage), and Bless (`EFFECT_SPELLS`, 1–3 distinct standing engaged allies including self, Concentration, 10 rounds)
- CLI: `defaultSorcererSheet()` enables `sorcererLevel: 1` with multi-step `/undo` and `/redo` verified in `apps/cli/src/sorcerer.test.ts`. Stage 7B (`apps/cli/eval/stage-7b/lib/driver.mjs`) pins `legacySingleActionSorcererSheet()` (`sorcererLevel: 0`) to keep its frozen round-per-action audit assumption
- Verification for this 8C run (oracle only; no live-model eval):
  - `pnpm check`: **PASS** — 63 test files, 562 tests (includes solo-recovery cleanup, Multiattack Concentration drop, and `stage8c-replay.test.ts` undo/redo + RNG-replay coverage)
  - `pnpm --filter @iron-scribe/cli build`: **PASS**
  - `eval:7a -- --provider oracle`: **PASS 100%** (25/25 counted, 0 skipped, 0 invariant violations)
  - `eval:7b -- --provider oracle`: **PASS 100%** (26/26 counted, 0 skipped, 0 invariant violations)
  - `eval:7c -- --provider oracle`: **PASS 100%** (33/33 counted, 0 skipped, 0 invariant violations)
- Still open after 8C: rests & Hit Dice (8D), UI boundary / `lastTargetId` undo sync (8E), deferred P1-7 mechanics, cover/obscurement

## Stage 8D notes (Short Rest, Long Rest & resource recovery)

Approved design: [stage-8-core-rules-and-ui-boundary.md](stage-8-core-rules-and-ui-boundary.md). **8A–8D done, 8E next. Stage 8 in progress.**

- `Character.hitDie` is `6 | 8 | 10 | 12` (legacy sheets default to 8). CLI presets store Rogue `8` and Sorcerer `6`; display labels stay `d8` / `d6`. Spent dice live in `entity.system.hitDiceUsed` (`0..level`, default 0)
- Readers `readHitDiceUsed`, `hitDiceRemaining`, and `dndCanRest` are exported from the D&D package. Rest is allowed only out of combat for a living, non-dying character. Procedures `shortRest` `{ actorId, hitDiceToSpend }` and `longRest` `{ actorId }` refuse combat, death, dying, missing ids, and monsters with `Cannot rest right now`. Short Rest rejects overspend before rolling
- Short Rest rolls `1d<hitDie> + CON` per die (minimum 1), caps at missing HP, and heals through `healEvents` so a stable 0 HP hero wakes. Zero dice still clean up. Long Rest restores full HP, all Hit Dice, spell slots, long-cadence uses, and lowers Exhaustion by 1 after healing. Both clear `clearsOnRest` effects and leave Hide untouched
- `resetUsageEvents` drops only the usage keys due on that rest. CLI `/rest short [n]` (default 0) and `/rest long` go through `runProcedureTurn`, so each command is one seeded, narrated, undoable step
- Verification for this 8D run (oracle only; no live-model eval):
  - `pnpm check`: **PASS** — 67 test files, 592 tests
  - `pnpm --filter @iron-scribe/cli build`: **PASS**
  - `eval:7a -- --provider oracle`: **PASS 100%** (25/25 counted, 0 skipped, 0 invariant violations)
  - `eval:7b -- --provider oracle`: **PASS 100%** (26/26 counted, 0 skipped, 0 invariant violations)
  - `eval:7c -- --provider oracle`: **PASS 100%** (33/33 counted, 0 skipped, 0 invariant violations)
- Still open after 8D: UI boundary / `lastTargetId` undo sync (8E), deferred P1-7 mechanics, cover/obscurement

## Stage 8E notes (Web-UI boundary contract & Stage 8 eval gate)

Approved design: [stage-8-core-rules-and-ui-boundary.md](stage-8-core-rules-and-ui-boundary.md). **Stage 8 Done (8A–8E complete).**

- Orchestrator (`packages/orchestrator`):
  - `Orchestrator.pendingClarification: TurnClarification | null` exposes resumable ambiguous-spawn progress (`PendingSpawn.clarification`), cleared on fresh input, direct command, `/undo`, and `/redo`
  - `HistoryEntry` captures `lastTargetBefore` / `lastTargetAfter`; `performBound` resolves the rebound target against the live menu only on success, and `undoTurn()`, `redoTurn()`, and both rollback `catch` blocks restore `lastTargetId`
  - `Orchestrator.exportSession(seed)` emits `SessionSnapshot` (`version: 1`, `seed`, `actorId`, `commits`, `logs`, `lastTargetId`) without raw state, RNG cursor, pending state, history stacks, or credentials
  - `hydrateOrchestrator({ system, llm, snapshot })` checks `version === 1` before `SessionSnapshotEnvelope.parse`, replays `commits` from `createInitialState({ seed })` via `engine.restore({ commits, redo: [] })`, verifies `actorId` exists, runs `system.availableActions` sanity check, seeds `logs` and `lastTargetId` (clearing stale targets to `null`), and starts a fresh undo/redo boundary
- D&D UI view (`packages/system-dnd5e-2024`):
  - `buildDndUiView(state, actorId, catalog): DndUiView` (`ui-view.ts`, `ui-sheet.ts`) projects `{ combat, canShortRest, canLongRest, engaged, nearby, sheet }`, including `turnBudget`, separated `effects` vs `concentratingOn`, Hit Dice, all 6 saves, all 18 skills, effective spell DC (including Innate Sorcery `+1`), and `feature:innate-sorcery` uses; `hiddenStealthDc` is exported from `src/index.ts`
- CLI (`apps/cli`):
  - `formatCharacterSheet` and `formatSceneStatus` render exclusively from `buildDndUiView(...)`, `engine.menu(actorId)`, and `pendingClarification`, with zero raw `entity.system[...]` reads in `apps/cli/src/` and `bin/play.mjs::confirmHero` using a throwaway `createCliSession` preview
  - `/save <path>` writes `{ snapshot, characterName, backstory, archetype }` and refuses before opening the file when `pendingClarification !== null`; `hydrateCliSession` and `/load <path>` atomically replace session state behind `CliSession` getters with a fresh undo boundary
- Verification (2026-12-25):
  - `pnpm check`: **PASS** — 70 test files, 613 tests
  - `pnpm --filter @iron-scribe/cli build`: **PASS**
  - Oracle gates:
    - `eval:7a -- --provider oracle`: **PASS 100%** (25/25, 0 skipped, 0 invariant violations)
    - `eval:7b -- --provider oracle`: **PASS 100%** (26/26, 0 skipped, 0 invariant violations)
    - `eval:7c -- --provider oracle`: **PASS 100%** (33/33, 0 skipped, 0 invariant violations)
    - `eval:8 -- --provider oracle`: **PASS 100%** (21/21 across `hardening`, `action-economy`, `effects`, `rest`, `boundary`; 0 skipped, 0 invariant violations)
  - Live `eval:8` (2026-12-25, `koboldcpp/gemma-4-26B-A4B-it-qat-uncensored-heretic-UDmerge-Q4_K_XXL`, `http://127.0.0.1:5001`, seed `eval8`, 3 runs, gitignored artifacts `apps/cli/eval-stage8.jsonl` / `apps/cli/eval-stage8.json`):
    - **PASS 100%** (60/60 runs, 0 skipped, 0 invariant violations, 0 schema errors, 0 repairs/turn)
    - Behavior: `target` 100% (42/42), `action` 100% (63/63), `action-economy-midturn-restraint` 100% (3/3); soft narration probes: `outcome` 97.2% (35/36), `hurt` 88.2% (15/17), `attackers` 100% (17/17), `noMechanics` 100% (63/63), `spellShown` 100% (39/39), `innerState` 100% (63/63), `grounding` 39.7% (25/63 — false positives from missing `engaged` in `stage-8/lib/driver.mjs` snapshot, fixed below)
    - Latency: p50 3481 ms, p95 3743 ms per turn (2.83 calls/turn, 2225 tokens/turn)
  - Live `eval:8` single-run follow-up after adding `engaged` to snapshot, `restraint` to report, and `effects-bless-concentration-save` (2026-12-25, same model, seed `eval8`, 1 run, gitignored artifacts `apps/cli/eval-stage8-check.jsonl` / `apps/cli/eval-stage8-check.json`):
    - **PASS 100%** (21/21 runs, 0 skipped, 0 invariant violations, 0 schema errors, 0 repairs/turn); behavior: `restraint` 100% (1/1), `action` 100% (21/21), `target` 100% (14/14); soft narration: `grounding` 100% (21/21), `attackers` 100% (9/9), `noMechanics` 100% (21/21), `spellShown` 100% (13/13), `innerState` 100% (21/21), `outcome` 91.7% (11/12), `hurt` 77.8% (7/9); latency p50 3602 ms, p95 3851 ms (2.83 calls/turn, 2235 tokens/turn)
  - Live `eval:7c` regression check (2026-12-25, same model `koboldcpp/gemma-4-26B-A4B-it-qat-uncensored-heretic-UDmerge-Q4_K_XXL`, seed `eval7c`, 3 runs, gitignored artifacts `apps/cli/eval-stage7c-8e.jsonl` / `apps/cli/eval-stage7c-8e.json`):
    - **PASS 100%** (95/95 counted, 4 skipped: `narr-unspawned-creature-ignored` ×3 and `hide-spotted-by-passive-perception` ×1; 0 invariant violations, 0 schema errors, 0.02 repairs/turn)
    - Comparison vs post-audit baseline (same model): `spawn kinds/counts` 100% (15/15) vs 100%; `spawn attitude` 100% (18/18) vs 100%; `engaged vs nearby` 100% (6/6) vs 100%; restraint (`does not spawn / act`) 83.3% (15/18) vs 83.3% (15/18); `Hide as a Stealth check` 100% (20/20) vs 100%; `target` 100% (24/24) vs 100%. Soft narration: `grounding` 90.3% (204/226) vs 100%, `outcome` 64.9% (85/131) vs 60.4%, `hurt` 90.5% (124/137) vs 88.5%, `attackers` 99.3% (136/137) vs 100%, `nearbyAbsent` 63.3% (38/60) vs 66.7%, `hideTruth` 92% (46/50) vs 88.5%, `hideShown` 100% (22/22) vs 100%. Latency: p50 3083 ms, p95 3829 ms vs 2.9 s / 3.5 s
- Still open after Stage 8: Stage 9 Web UI, deferred P1-7 mechanics, cover/obscurement
