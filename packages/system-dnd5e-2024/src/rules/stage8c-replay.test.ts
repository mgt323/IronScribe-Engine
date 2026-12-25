import { restoreRng, rollD20, type RngState } from '@iron-scribe/dice';
import {
  applyEvents,
  createEngine,
  createInitialState,
  replay,
  type Engine,
  type Entity,
  type GameState,
} from '@iron-scribe/engine-core';
import { describe, expect, it } from 'vitest';

import { loadCatalog } from '../catalog/catalog.js';
import { monsterToEntity } from '../catalog/spawn.js';
import { characterToEntity } from './character.js';
import { readEncounter } from './combat.js';
import { exhaustionOutcome } from './death-saves.js';
import { addEffect, concentratingEffect, hasEffect, readEffects } from './effects.js';
import { createDnd5eSystem } from './system.js';
import { clericSheet, sampleCharacter } from './testing/sample.js';
import { readUsage } from './usage.js';

const catalog = loadCatalog();
const system = createDnd5eSystem({ catalog });
const ogreTemplate = catalog.monsters.get('ogre');
if (!ogreTemplate) throw new Error('missing ogre');

function sorc(id = 'hero'): Entity {
  return characterToEntity(
    sampleCharacter({
      hpMax: 40,
      sorcererLevel: 1,
      abilities: { str: 10, dex: 12, con: 10, int: 10, wis: 10, cha: 16 },
      weapons: ['dagger'],
      spellcastingAbility: 'cha',
      cantrips: ['fire-bolt'],
      preparedSpells: ['burning-hands'],
      spellSlots: { '1': 2 },
    }),
    id,
    { name: 'Sorcerer' },
  );
}

function cleric(id = 'hero', hpMax = 40): Entity {
  return characterToEntity(
    clericSheet({
      hpMax,
      abilities: { str: 10, dex: 10, con: 10, int: 10, wis: 16, cha: 10 },
      saveProficiencies: [],
      preparedSpells: ['bless'],
      spellSlots: { '1': 2 },
    }),
    id,
    { name: 'Cleric' },
  );
}

function ogre(id = 'ogre_1', hp?: number): Entity {
  const base = monsterToEntity(ogreTemplate, id);
  return {
    ...base,
    ...(hp !== undefined ? { hp: { current: hp, max: base.hp.max } } : {}),
    system: { ...base.system, attitude: 'hostile' },
  };
}

function fight(seed: string | number, entities: Entity[], turnIndex = 0): GameState {
  return applyEvents(createInitialState({ seed }), [
    ...entities.map((entity) => ({ type: 'entity.spawned' as const, entity })),
    {
      type: 'state.systemDataSet' as const,
      key: 'encounter',
      value: {
        round: 1,
        turnIndex,
        acted: [],
        order: entities.map((e) => ({ entityId: e.id, total: 10 })),
      },
    },
  ]);
}

function nextRoll(rngState: RngState): number {
  return rollD20(restoreRng(rngState), { mode: 'normal', modifier: 0 }).total;
}

function checkStep(
  initial: GameState,
  engine: Engine,
  before: GameState,
  step: () => void,
): GameState {
  step();
  const after = structuredClone(engine.state);
  const replayed = replay(initial, engine.commits, system);
  expect(replayed).toEqual(after);
  expect(replayed.rng).toEqual(after.rng);
  expect(nextRoll(replayed.rng)).toBe(nextRoll(after.rng));

  expect(engine.undo()).not.toBeNull();
  expect(engine.state).toEqual(before);
  expect(engine.state.rng).toEqual(before.rng);

  expect(engine.redo()).not.toBeNull();
  expect(engine.state).toEqual(after);
  expect(engine.state.rng).toEqual(after.rng);
  return after;
}

function perform(engine: Engine, actorId: string, actionId: string, targetIds: string[] = []) {
  const menu = engine.menu(actorId);
  const action = menu.actions.find((a) => a.actionId === actionId);
  if (!action) throw new Error(`missing action ${actionId}`);
  const aliases = targetIds.map((id) => {
    const found = menu.targets.find((t) => t.entityId === id);
    if (!found) throw new Error(`missing target ${id}`);
    return found.alias;
  });
  return engine.perform({
    actorId,
    actionAlias: action.alias,
    targetAlias: aliases[0] ?? null,
    ...(aliases.length > 1 ? { targetAliases: aliases } : {}),
  });
}

function findSeedForConcentration(outcome: 'success' | 'failure'): {
  seed: number;
  initial: GameState;
} {
  for (let seed = 1; seed < 400; seed += 1) {
    const ally = characterToEntity(sampleCharacter({ hpMax: 20 }), 'ally', { name: 'Ally' });
    const base = fight(seed, [ogre('ogre_1'), cleric('hero', 60), ally], 0);
    const blessed = applyEvents(
      base,
      addEffect(base, {
        kind: 'bless',
        label: 'Bless',
        sourceId: 'hero',
        targetIds: ['hero', 'ally'],
        concentration: true,
        expires: { on: 'startOfTurn', actorId: 'hero', rounds: 10 },
        clearsOnEncounterEnd: false,
        clearsOnIncapacitated: false,
        clearsOnRest: true,
      }).events,
    );
    const probe = createEngine({ system, initialState: blessed });
    const commit = perform(probe, 'ogre_1', 'monster:greatclub', ['hero']);
    const conc = commit.facts.find(
      (f) => f.key === 'concentration' && f.text.includes('Concentration save'),
    );
    if (conc?.text.includes(outcome)) return { seed, initial: blessed };
  }
  throw new Error(`no seed produced Concentration ${outcome}`);
}

describe('Stage 8C undo/redo and seeded RNG replay', () => {
  it('replays and undoes/redoes Innate Sorcery activation and Dodge', () => {
    const initial = fight('8c-replay-sorc', [sorc(), ogre()]);
    const engine = createEngine({ system, initialState: initial });

    const afterInnate = checkStep(initial, engine, structuredClone(engine.state), () => {
      perform(engine, 'hero', 'feature:innate-sorcery');
    });
    expect(hasEffect(afterInnate, 'hero', 'innate-sorcery')).toBe(true);
    expect(readUsage(afterInnate.entities['hero']!).counts['feature:innate-sorcery']).toBe(1);

    const afterDodge = checkStep(initial, engine, afterInnate, () => {
      perform(engine, 'hero', 'combat:dodge');
    });
    expect(hasEffect(afterDodge, 'hero', 'dodge')).toBe(true);
  });

  it('replays and undoes/redoes Dodge expiry at the next startOfTurn', () => {
    const initial = fight('8c-replay-dodge-expiry', [sorc(), ogre()]);
    const engine = createEngine({ system, initialState: initial });

    const afterDodge = checkStep(initial, engine, structuredClone(engine.state), () => {
      perform(engine, 'hero', 'combat:dodge');
    });
    expect(hasEffect(afterDodge, 'hero', 'dodge')).toBe(true);

    const afterHeroTurn = checkStep(initial, engine, afterDodge, () => {
      engine.runProcedure('t', { kind: 'advanceTurn' });
    });
    expect(hasEffect(afterHeroTurn, 'hero', 'dodge')).toBe(true);

    const afterOgreTurn = checkStep(initial, engine, afterHeroTurn, () => {
      engine.runProcedure('t', { kind: 'advanceTurn' });
    });
    expect(hasEffect(afterOgreTurn, 'hero', 'dodge')).toBe(true);

    const afterNextStart = checkStep(initial, engine, afterOgreTurn, () => {
      engine.runProcedure('t', { kind: 'advanceRound' });
    });
    expect(hasEffect(afterNextStart, 'hero', 'dodge')).toBe(false);
    expect(readEffects(afterNextStart)).toEqual([]);
  });

  it('replays and undoes/redoes Bless cast and recast replacement', () => {
    const ally = characterToEntity(sampleCharacter({ hpMax: 20 }), 'ally', { name: 'Ally' });
    const initial = fight('8c-replay-bless', [cleric(), ally, ogre()]);
    const engine = createEngine({ system, initialState: initial });

    const afterCast = checkStep(initial, engine, structuredClone(engine.state), () => {
      perform(engine, 'hero', 'spell:bless', ['hero', 'ally']);
    });
    expect(hasEffect(afterCast, 'hero', 'bless')).toBe(true);
    expect(hasEffect(afterCast, 'ally', 'bless')).toBe(true);

    const afterEndTurn = checkStep(initial, engine, afterCast, () => {
      engine.runProcedure('t', { kind: 'advanceTurn' });
    });
    const afterOgre = checkStep(initial, engine, afterEndTurn, () => {
      engine.runProcedure('t', { kind: 'advanceTurn' });
    });
    const afterAlly = checkStep(initial, engine, afterOgre, () => {
      engine.runProcedure('t', { kind: 'advanceTurn' });
    });
    const afterRound = checkStep(initial, engine, afterAlly, () => {
      engine.runProcedure('t', { kind: 'advanceRound' });
    });
    expect(concentratingEffect(afterRound, 'hero')?.expires.rounds).toBe(9);

    const afterRecast = checkStep(initial, engine, afterRound, () => {
      perform(engine, 'hero', 'spell:bless', ['hero']);
    });
    expect(readEffects(afterRecast)).toHaveLength(1);
    expect(hasEffect(afterRecast, 'ally', 'bless')).toBe(false);
    expect(hasEffect(afterRecast, 'hero', 'bless')).toBe(true);
  });

  it('replays and undoes/redoes Concentration save success and break on damage', () => {
    const successCase = findSeedForConcentration('success');
    const sEngine = createEngine({ system, initialState: successCase.initial });
    const afterSuccess = checkStep(
      successCase.initial,
      sEngine,
      structuredClone(sEngine.state),
      () => {
        perform(sEngine, 'ogre_1', 'monster:greatclub', ['hero']);
      },
    );
    expect(concentratingEffect(afterSuccess, 'hero')).not.toBeNull();
    expect(hasEffect(afterSuccess, 'ally', 'bless')).toBe(true);

    const failCase = findSeedForConcentration('failure');
    const fEngine = createEngine({ system, initialState: failCase.initial });
    const afterFail = checkStep(failCase.initial, fEngine, structuredClone(fEngine.state), () => {
      perform(fEngine, 'ogre_1', 'monster:greatclub', ['hero']);
    });
    expect(concentratingEffect(afterFail, 'hero')).toBeNull();
    expect(hasEffect(afterFail, 'ally', 'bless')).toBe(false);
  });

  it('replays and undoes/redoes automatic cleanup, expiry, and encounter end', () => {
    // 1. Damage dropping a concentrating caster to 0 HP clears Concentration without rolling
    const ally = characterToEntity(sampleCharacter({ hpMax: 20 }), 'ally', { name: 'Ally' });
    let hitSeed = 1;
    let koState: GameState | null = null;
    for (; hitSeed < 200; hitSeed += 1) {
      const base = fight(hitSeed, [ogre('ogre_1'), cleric('hero', 1), ally], 0);
      const withBuff = applyEvents(
        base,
        addEffect(base, {
          kind: 'bless',
          label: 'Bless',
          sourceId: 'hero',
          targetIds: ['hero', 'ally'],
          concentration: true,
          expires: { on: 'startOfTurn', actorId: 'hero', rounds: 10 },
          clearsOnEncounterEnd: false,
          clearsOnIncapacitated: false,
          clearsOnRest: true,
        }).events,
      );
      const probe = createEngine({ system, initialState: withBuff });
      perform(probe, 'ogre_1', 'monster:greatclub', ['hero']);
      if ((probe.state.entities['hero']?.hp.current ?? 1) === 0) {
        koState = withBuff;
        break;
      }
    }
    if (!koState) throw new Error('no seed knocked hero to 0 HP');
    const koEngine = createEngine({ system, initialState: koState });
    const afterKo = checkStep(koState, koEngine, structuredClone(koEngine.state), () => {
      perform(koEngine, 'ogre_1', 'monster:greatclub', ['hero']);
    });
    expect(concentratingEffect(afterKo, 'hero')).toBeNull();

    // 2. Exhaustion 6 clears owned Concentration and Dodge
    const exBase = fight('8c-replay-ex', [cleric('hero', 20), ogre('ogre_1', 0)]);
    const exWithBless = applyEvents(
      exBase,
      addEffect(exBase, {
        kind: 'bless',
        label: 'Bless',
        sourceId: 'hero',
        targetIds: ['hero'],
        concentration: true,
        expires: { on: 'startOfTurn', actorId: 'hero', rounds: 10 },
        clearsOnEncounterEnd: false,
        clearsOnIncapacitated: false,
        clearsOnRest: true,
      }).events,
    );
    const exWithBoth = applyEvents(
      exWithBless,
      addEffect(exWithBless, {
        kind: 'dodge',
        label: 'Dodge',
        sourceId: 'hero',
        targetIds: ['hero'],
        concentration: false,
        expires: { on: 'startOfTurn', actorId: 'hero', rounds: 1 },
        clearsOnEncounterEnd: true,
        clearsOnIncapacitated: true,
        clearsOnRest: true,
      }).events,
    );
    const exEngine = createEngine({ system, initialState: exWithBoth });
    const afterEx = checkStep(exWithBoth, exEngine, structuredClone(exEngine.state), () => {
      const hero = exEngine.state.entities['hero']!;
      exEngine.commit('exhaustion 6', exhaustionOutcome(hero, 6, [], exEngine.state).events);
    });
    expect(readEffects(afterEx)).toEqual([]);

    // 3. Encounter end clears Dodge and keeps minute buff (Innate Sorcery)
    const endBase = fight('8c-replay-end', [sorc(), ogre('ogre_1', 0)]);
    const endWithInnate = applyEvents(
      endBase,
      addEffect(endBase, {
        kind: 'innate-sorcery',
        label: 'Innate Sorcery',
        sourceId: 'hero',
        targetIds: ['hero'],
        concentration: false,
        expires: { on: 'startOfTurn', actorId: 'hero', rounds: 10 },
        clearsOnEncounterEnd: false,
        clearsOnIncapacitated: false,
        clearsOnRest: true,
      }).events,
    );
    const endWithBoth = applyEvents(
      endWithInnate,
      addEffect(endWithInnate, {
        kind: 'dodge',
        label: 'Dodge',
        sourceId: 'hero',
        targetIds: ['hero'],
        concentration: false,
        expires: { on: 'startOfTurn', actorId: 'hero', rounds: 1 },
        clearsOnEncounterEnd: true,
        clearsOnIncapacitated: true,
        clearsOnRest: true,
      }).events,
    );
    const endEngine = createEngine({ system, initialState: endWithBoth });
    const afterEnd = checkStep(endWithBoth, endEngine, structuredClone(endEngine.state), () => {
      endEngine.runProcedure('end encounter', { kind: 'endEncounter' });
    });
    expect(readEncounter(afterEnd)).toBeNull();
    expect(readEffects(afterEnd).map((e) => e.kind)).toEqual(['innate-sorcery']);
  });
});
