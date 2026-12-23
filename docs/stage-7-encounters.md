# Stage 7: Encounters

Stage 7 is split in three. 7A, 7B and 7C are done, including the hardening
pass. 7C (scene, spawns, narration) is 7C.1, 7C.2 and 7C.3. See
[stage-7-audit.md](stage-7-audit.md) for remaining deferred items and Stage 8
readiness. Day-to-day progress lives in `docs/status.md`; this file is the
scope record.

## 7A: done

Goal: a fight that actually runs. The engine, not the model, owns turn order
and NPC actions.

| Area                | What exists                                                                                                                                                                                                                            |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Initiative order    | NPCs ahead of the player act before the player's action, on a targeted action and after `/init`. A downed or incapacitated player's pending action is skipped                                                                          |
| Turn progression    | `advanceTurn` after every combatant's turn (even an NPC with no action or target). `advanceRound` only after everyone has acted. Encounter is `{round, turnIndex, acted, order}`                                                       |
| Loop safety         | `MAX_COMBAT_STEPS = 32`. Any failure restores the pre-turn snapshot (`combat_loop_exceeded` past the limit)                                                                                                                            |
| Group initiative    | Monsters with the same non-null `templateRef` share one d20. Ties: total, DEX score, player, spawn order. Only living, engaged creatures roll                                                                                          |
| Suspended vs ended  | Player down with hostiles alive: `encounter` stays, `nextCombatStep` returns null. A `dead` or `suspended` hero also returns null before `engageNearby` or `endEncounter`. `endEncounter` only when no living engaged hostile remains  |
| NPC policy          | Deterministic, no model: first menu action against the player. Non-hostile NPCs skip their turn                                                                                                                                        |
| Multiattack         | Conservative `expandMultiattack`: fixed integer counts, no `options`, every step an attack. Offered as `monster:multiattack` (A1). One target, sequential, stops at 0 HP                                                               |
| Spawn rules         | A spawn during an encounter is a reinforcement (7C.3): engaged creatures join the order. `combat_active` remains on the type for a ruleset that still refuses. Resolution: exact id/name, then `DEFAULT_MONSTER_VARIANTS`, then search |
| Facts and narration | NPC attacks are `npc_attack` facts: `Name (Action): <roll text>`. Narration prompt gets an `Outcome:` line per NPC attack                                                                                                              |
| CLI                 | `/status` shows `Combat: round N`, with a suspended note when the hero cannot act                                                                                                                                                      |
| Interface additions | engine-core: `CombatStep`, `RuleSystem.nextCombatStep`, `RuleSystem.turnEnd`, `SpawnResolution.combat_active`, error codes `combat_loop_exceeded` and `invalid_combat_state`                                                           |
| Tests and eval      | Unit tests per package, CLI integration tests (NPC-first, player-first, reinforcement join). Live `eval-play` is 100% with the eval hero at 200 HP (`EVAL_HERO_HP`)                                                                    |

Design decisions worth remembering:

- `turnEnd` is a hook so the orchestrator never reads D&D encounter state.
- `action` steps are followed by `turnEnd`; `procedure` steps end their own turn.
- `DEFAULT_MONSTER_VARIANTS` is not SRD. "goblin" now spawns a Goblin Warrior
  with no question; named variants still win; broad families stay ambiguous.

## 7B: combat rules

Phased. 7B.1, 7B.2 and 7B.3 are done (below).

### 7B.1: done (dying and death saves)

Death saves with Exhaustion on the total (natural 1 and 20 read from the raw die), massive damage,
damage at 0 HP, healing revival, Exhaustion 6 death, a solo-stable 1d4-hour rest (Iron Scribe rule),
explicit `combatPhase` (`none | active | dying | suspended | dead`), a dying turn that skips the model
(player text is narration flavor), natural 20 keeps the turn, and a hero downed before their turn skips
the declared action. Dead keeps the encounter state and ends all play (not `endEncounter`). Hostiles
holding against a dying hero is an Iron Scribe policy, not SRD. Item 1 below is covered; item 6's
orchestrator test lives in `apps/cli/src/dying.test.ts` (a scripted RNG, real D&D rules). Eval:
`loop-hero-down-dying` replaces `loop-hero-down-suspends`; `e2e-hero-falls` now expects death saves.

### 7B.3: done (Multiattack variants, Hydra, recharge, NPC policy)

Pure `expandMultiattackVariants` (options, "Number of Heads", usage-aware), one menu entry per variant,
multi-target Multiattack with no spillover, full Hydra Multiple Heads (`hydra.ts`, no Reactive Heads),
a `recharge` procedure at the start of an NPC's turn, and `chooseNpcAction` (`npc-policy.ts`:
lowest-HP target, expected-damage scoring, area targets, split Multiattack, hold against a dying hero).
Items 2, 3 and 5 below are covered. Left out: monster Spellcasting and per-day spells.

### 7B.2: done (spells, save actions, several targets)

Several targets end to end: `ActionRequest.targetAliases`, `MenuAction.maxTargets`, a flat decision schema
with `secondaryTargetAlias` and `tertiaryTargetAlias`, `/act A# T# T# T#`. One dispatcher
(`resolve-action.ts`) for weapon and monster attacks, Multiattack, monster save actions and character
spells. Character spellcasting fields, `validateCharacterSpells`, `spellSlotsUsed` as events, a Level 1
Sorcerer preset (`--archetype sorcerer`), `ray-of-frost` override. Save effects roll damage once and
each target saves; Magic Missile darts follow the chosen targets with no spillover; healing wakes a
creature at 0 HP. Monster limited actions are tracked in `entity.system.usage`. Not done (deferred on
purpose): upcasting, Innate Sorcery and other class features, monster Spellcasting, conditions added by a
failed save (Grappled and the like), and recharge rolls (7B.3). Items 4 below is covered for characters and
for monster save actions; monster spells remain.

### Original 7B backlog (resolved by 7B.1–7B.3 above)

Historical scope list; see 7B.1–7B.3 above for what shipped and [stage-7-audit.md](stage-7-audit.md)
for remaining gaps and deferred items.

1. **Death saves** and the dying state for the player. Today a character at 0 HP
   is just Unconscious and the encounter is suspended with no way out.
   Exhaustion level 6 death belongs here too.
2. **Dynamic Multiattack.** Hydra heads ("Number of Heads"), `options` /
   "choose N" lists, and non-attack steps. Currently not offered at all.
3. **Multi-target Multiattack.** Splitting sub-attacks across targets.
4. **Save actions and spells on the menu** (monster and player), including
   spellcasting data already in the catalog.
5. **NPC policy beyond "first action".** Pick a sensible action (ranged vs
   melee, save actions, recharge), and allow non-player targets once allies exist.
6. Test follow-up: an orchestrator-level test for "player downed before their
   action", using a system wrapper that feeds `createScriptedRng` to `resolve`.
   Decide whether the eval hero keeps 200 HP, or cases get controlled dice.

## 7C: scene, spawns and narration

Phased. 7C.1, 7C.2 and 7C.3 are done. Proximity is `engaged | nearby | gone` (`engaged` means encounter
participant, not melee reach). Reinforcements keep `turnIndex`. Hide is a Dexterity (Stealth) check
at DC 15; surprise is Disadvantage on initiative and Invisible is Advantage.

### 7C.1: done (narration grounding)

Items 1 to 3 below. Creatures in scene are present ones only; off-screen or backstory mentions stay allowed as
memory, never as someone here; the player line is tone only; hero and NPC outcomes are labelled apart with
display names; "unharmed" needs explicit hostile targeting plus no applied damage (NPC-step facts carry
`source` and `targetIds`); inner states need a fact, visible reactions to facts are fine. Eval: `grounding`
probe no longer excuses creatures only the player named (memory sentences are excused), and case
`e2e-narration-ignores-unspawned-creature`. Oracle 100%. Later Stage 7C live runs
are recorded in `docs/status.md` and [stage-7-audit.md](stage-7-audit.md); those
metrics are historical, not new measurements.

Who is in the scene, how they get there, and how it is told. Order is a
suggestion. Narration grounding (item 1) is small and can be done first, on its
own.

### Narration

1. **Narration grounded in facts.** The player's text stays in the narration
   call, because the model needs it to continue the story. Constrain it instead:
   label it as context for tone and intent only, state that the facts are the
   only events, and list the creatures that exist and forbid mentioning others.
   Add an eval case: a creature the player names but the engine did not spawn
   must not appear in the narration. A later hard check could scan the narration
   for catalog creature names that are not in the scene (eval report, Open 2,
   option 1).
2. Label the player's outcome line ("Your attack MISSES") so it cannot be
   confused with `Wolf's attack MISSES`.
3. Do not state what a creature notices, feels or intends unless a fact says so.

### Awareness and presence

4. **Engagement, Hide, surprise** (done, 7C.3). Hide is Dexterity (Stealth) vs DC 15
   before combat, or when `canHide` / `unawareOf` says the scene allows it. Cover and
   heavy obscurement stay deferred; `canHide` and `unawareOf` are the current
   stand-ins. Success grants Invisible and stores the total as the
   Search DC. An attack roll, a verbal spell, or a Perception check that meets the
   total ends it. Passive Perception spots a Hide immediately. Surprised creatures
   roll initiative at Disadvantage; Invisible creatures roll it at Advantage; both
   cancel. `unawareOf` is a list of ids the engine puts on the surprised list.
5. **Proximity** (done, 7C.3). `engaged | nearby | gone` replaces `present`.
   Only engaged creatures are in the narration scene list, are valid targets, and
   roll initiative. Nearby creatures are on the intent prompt's
   `Nearby (not engaged)` line and the narration prompt's
   `Nearby (in the distance, not engaged)` line. A nearby hostile joins a fight
   already under way (`engageNearby`) on round 2+ or when no living engaged
   hostile remains, and never while the hero is `dead` or `suspended`: they roll,
   slot into the existing order, the current turn stays put, and anyone inserted
   earlier this round is marked acted.
6. **Leaving.** `entity.presenceSet` writes `proximity`. A scene or location that
   decides when creatures become `gone` is still Stage 9. The event is what a
   later stage emits.
7. **Mid-combat spawns** (done, 7C.3). An engaged spawn during an encounter joins
   the order (`joinEncounter`, group initiative included): a `templateRef` already
   in the order keeps that roll; newcomers slot into the existing order; the
   current turn stays on the same creature; anyone inserted earlier this round is
   marked acted. A `nearby` spawn waits until the nearby-hostile escalation rule
   above.

### Spawn and intent

8. **Mixed groups** (done, 7C.2). One sentence can name up to three kinds
   (`spawn1` … `spawn3`, each query, count, attitude). Counts are contiguous,
   each 1..10, and total at most 10. An ambiguous slot is stored with the
   original line, the check, `wantsAction`, and the slots already matched;
   the reply is matched on that candidate list (exact name or id, or tokens
   that fit exactly one candidate) and the intent model is not called again.
   Every matched slot is committed together, then the stored check or action
   runs. Each slot also has a proximity (`engaged` or `nearby`, 7C.3). `e2e-spawn-young-red-dragon`
   accepts "the young red dragon" when that variant is among the candidates.

## Later stages

Stage 8 is core rules and action economy (before UI); see
[stage-8-core-rules-and-ui-boundary.md](stage-8-core-rules-and-ui-boundary.md).
Web UI is Stage 9, campaign memory is Stage 10 (encounter definitions from a
GM or scene belong there, not 7C), desktop is Stage 11, Daggerheart is Stage 12.
