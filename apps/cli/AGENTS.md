# @iron-scribe/cli

## Purpose

Single-player theater-of-the-mind REPL. Free text and slash commands go through
`@iron-scribe/orchestrator`, which is the only caller of the engine. The
player is one Level 1 Rogue (`defaultAdventurerSheet`, default) or Sorcerer
(`defaultSorcererSheet`, `--archetype sorcerer`). The model may suggest
a name and a backstory. It does not draft scores, hit points, or gear.

## Public interface

- `createCliSession({ seed, character, characterName, backstory?, archetype?, llm, catalog })`
  spawns the hero before the orchestrator exists, so `/undo` cannot remove them. `hydrateCliSession({ snapshot, llm, catalog })` validates `{ snapshot, characterName, backstory, archetype }`, delegates `snapshot` to `hydrateOrchestrator`, verifies `actorId === 'hero'` and the character sheet, and returns a `CliSession` without respawning the hero
- `handleCliLine(session, line, writer)` — `/status`, `/sheet`, `/act`, `/spawn`,
  `/init`, `/rest`, `/end`, `/undo`, `/redo`, `/log`, `/save`, `/load`, `/help`, `/quit`.
  Read-only commands do not touch undo or redo. `/act A# [T#] [T#] [T#]`
  names a current menu alias. `/end` finds `cost === 'endTurn'` on the
  current menu and dispatches that alias through `runAction`, the same path
  as `/act`. If End Turn is absent, print `Not your turn to end` and change
  nothing. `/rest short [n]` (omitted `n` is 0) and `/rest long` parse in
  `storage.ts` and dispatch through `runProcedureTurn`. Invalid syntax prints
  usage and makes no call, commit, or history entry. A refused rest prints the
  engine error and leaves state, RNG, and history unchanged. `/undo` and
  `/redo` restore one player step, including its NPC response. `storage.ts`
  holds save, log, help, and the `/act`, `/spawn`, and `/rest` parsers;
  `session.ts` keeps dispatch and `printTurn`
- `/save <path>` writes `{ snapshot, characterName, backstory, archetype }` using `orchestrator.exportSession(session.seed)`. It refuses to save (before opening the file) while `pendingClarification !== null`, and never writes an API key
- `/load <path>` reads UTF-8 JSON, hydrates via `hydrateCliSession`, and atomically replaces the session's seed, metadata, system, and orchestrator (preserving `CliSession` identity and starting a fresh undo/redo boundary)
- `/status`, `/scene`, and `/sheet` render exclusively from `buildDndUiView(...)`, `engine.menu(actorId)`, and `orchestrator.pendingClarification`, with zero raw `entity.system[...]` reads in `apps/cli/src/`
- `bin/play.mjs` (`pnpm play`) reads `--api-key` or `GEMINI_API_KEY` /
  `GOOGLE_API_KEY` / `OPENAI_API_KEY` and passes the key only to the adapter.
  `--hp <n>` (1-9999) overrides the preset's hit point maximum, for testing only

- `eval/legacy/eval-play.mjs` is a live eval (not run in CI): 53 cases against a real
  model and the real D&D rules, in seven categories (spawn, clarify, action, check,
  narration, command, e2e), positive and negative. Cases live in `eval-play-*cases.mjs`. `e2e-three-encounters` is one long
  session: friendly, neutral and hostile creatures, a target shift, a target
  going down (engine setup step, then real attacks), an attack on the fallen
  target (negative), and a scene shift to a new fight.
  Flags: `--only`, `--kind`, `--runs`, `--seed`, `--out`, `--json`, `--list`,
  `--fail-under` (exit 2). A case with `known:` is a documented gap and is left
  out of the pass rate.

  ```bash
  pnpm --filter @iron-scribe/cli build
  node apps/cli/eval/legacy/eval-play.mjs --url http://127.0.0.1:5001 --runs 3 --out play.jsonl
  ```

- `eval/stage-7a/run.mjs` is the Stage 7A live eval (`pnpm --filter @iron-scribe/cli eval:7a -- <flags>`), replacing
  `eval/legacy/eval-play.mjs` for combat work. It reports three layers apart: **engine invariants** (audited on
  every turn of every case: HP range, one initiative per encounter, round +1 per hero action, order
  respected, nobody acts when down, no mechanics in narration), **case goals**, and **model behavior**
  (target and weapon accuracy, narration probes, latency p50/p95, calls, repairs, tokens). Tiers: `engine`
  (monsters from `/spawn`, dice pinned by setup commits) and `full` (prose spawns, policy-driven
  fights). `--provider oracle` is a rule-based stand-in: it proves the harness with no server and
  gives a ceiling. Dice-dependent cases skip (not fail) when the situation did not occur. `--summary`
  plus `--compare` diff two models. Files: `eval/stage-7a/cases/*` (cases), `eval/stage-7a/lib/*`
  (driver, audit, policy, soft probes, report).

- `eval/stage-7b/run.mjs` is the Stage 7B live eval (`pnpm --filter @iron-scribe/cli eval:7b -- <flags>`). Same
  three layers and flags as 7A, built on the 7A `lib/` (it imports driver, client, report, soft probes). 7B adds
  the Sorcerer archetype per case, a snapshot with death saves, spell slots, limited actions and Hydra heads,
  and its own oracle (spells, several targets). Categories: `dying` (death saves, one narration-only model call,
  terminal death, undo, a real downing), `spell` (cantrips, area and multi-target, Magic Missile spread, slots
  running dry, undo giving a slot back, spells that must not resolve), `npc` (Fire Breath and recharge,
  Multiattack, Hydra heads, lowest-HP target policy), `e2e` (prose spawns, full fights, the dying spell played out,
  a dead hero poked once). 7B audit adds: tally bounds, dead is terminal and costs no model call, a dying turn is one
  call and no hostile attack, slots only fall through one leveled cast, no expended action reused, Hydra heads move
  only with a fact. Model metrics: spell, target, several-target accuracy and "declines illegal". A case with
  `known:` is a documented gap, shown apart and out of every rate. Always use `--provider oracle` first: a failure
  there is the engine or the harness, not the model.

  ```bash
  pnpm --filter @iron-scribe/cli build
  pnpm --filter @iron-scribe/cli eval:7b -- --url http://127.0.0.1:5001 --runs 3 --out 7b.jsonl --summary 7b.json
  ```

- `eval/stage-7c/run.mjs` is the Stage 7C live eval (`pnpm --filter @iron-scribe/cli eval:7c -- <flags>`). Same three
  layers and flags as 7A and 7B, built on their `lib/`. 33 cases in `narration` (7C.1: scene list is engaged only,
  outcome lines labelled apart, "unharmed" needs evidence, memory and unspawned creatures stay out), `spawn` (7C.2:
  mixed groups, cap of 10 all-or-nothing, ambiguous slot asks once and resumes without the intent model, a vague reply
  is never guessed, per-slot nearby), `scene` (7C.3 proximity: nearby not targetable or ordered, gone leaves, nearby
  hostile pulled in, reinforcements keep the turn and share a template roll), `hide` (Hide is a DC 15 Stealth check
  before combat or with `canHide` / `unawareOf`, refused in plain combat, Passive Perception spots, Search ends it,
  surprise and Invisible on initiative, an attack ends Hide) and `e2e` (hide, open the fight, reinforcement, play it
  out). 7C audit adds: only engaged creatures act, are targeted or sit in the order, initiative covers every engaged
  living creature, the narration scene list matches proximity, Outcome lines match the facts, Hide state and Invisible
  move together, a spawn turn adds at most 10. Model metrics: spawn kinds and counts, attitude, engaged vs nearby,
  restraint, Hide as a Stealth check. Soft probes add `nearbyAbsent`, `innerState`, `hideTruth`, `hideShown`. Cases
  that need a particular roll retry and skip when it never comes. Run `--provider oracle` first.

  ```bash
  pnpm --filter @iron-scribe/cli build
  pnpm --filter @iron-scribe/cli eval:7c -- --url http://127.0.0.1:5001 --runs 3 --out 7c.jsonl --summary 7c.json
  ```

- `eval/stage-8/run.mjs` is the Stage 8 eval suite (`pnpm --filter @iron-scribe/cli eval:8 -- <flags>`), verifying 8A–8E across five categories: `hardening` (per-action `validTargets` with downed friendly + standing hostile), `action-economy` (multi-step Sorcerer turns, `/end` and prose end-turn, per-step undo/redo, Rogue auto-end, mid-turn restraint), `effects` (Dodge 1-round expiry, Innate Sorcery 10 rounds, Bless `+1d4` / Concentration replacement / 0-HP break), `rest` (Short Rest capped healing, Long Rest full recovery + Exhaustion `-1`, combat refusal), and `boundary` (mid-turn `/save` + `/load` replay equivalence, `lastTargetId` undo/redo, forced post-action rollback, pending clarification `/save` refusal). Supports `--provider oracle`, `--url`, `--runs`, `--out`, `--summary`, `--only`, `--list`, `--help`.

## Archetypes and spells (7B.2)

`src/archetypes.ts`: `ARCHETYPES`, `defaultSheet(archetype)`, `SORCERER_ALLOWLIST` (fire-bolt,
ray-of-frost, mage-hand, prestidigitation, burning-hands, magic-missile; no Sacred Flame or Cure
Wounds, which are tested with a test-only Cleric fixture in the system package). The Rogue sheet
stores `hitDie: 8` (display label `d8` stays on `ARCHETYPE_LABEL`). The Sorcerer is the
SRD Level 1 sheet: 8 HP, `hitDie: 6`, AC 12, CHA 16, dagger and light crossbow, two level 1 slots, and
`sorcererLevel: 1` enabling Innate Sorcery (Bonus Action, 2 uses, +1 save DC, Advantage on spell
attacks, 10 rounds). Stage 7B (`eval/stage-7b/lib/driver.mjs`) pins `legacySingleActionSorcererSheet()`
(`sorcererLevel: 0`) to preserve its frozen round-per-action audit assumption. `createCliSession`
validates every spell id against the catalog. `/sheet` shows spell attack, save DC, cantrips,
prepared spells, and slots left. `/act A# [T#] [T#] [T#]` names up to three targets (area spells,
Magic Missile); `/undo` restores spent slots, feature uses, effects, budget, Hit Dice, and RNG
with that player step. `/rest short [n]` and `/rest long` are one narrated, undoable procedure
each; tests live in `apps/cli/src/rest.test.ts`.

## Combat

`/status` shows `Combat: round N`, with a suspended note when the hero cannot act, and
`Status: DYING (successes S/3, failures F/3)` or `Status: DEAD`. While dying, any input rolls a death save.

## Test rules

- End-to-end tests use `createScriptedLlmClient` and the real D&D system.
- Pre-combat Stealth is Hide (DC 15). The attack that follows ends it.
- Keep files under about 300 lines. Eval files (everything under `eval/`) are exempt.
