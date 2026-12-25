import { restoreRng, rollD20, type RngState } from '@iron-scribe/dice';
import {
  createEngine,
  createInitialState,
  EngineError,
  replay,
  type Engine,
  type GameState,
} from '@iron-scribe/engine-core';
import { describe, expect, it } from 'vitest';

import { loadCatalog } from '../catalog/catalog.js';
import { characterToEntity } from './character.js';
import { addEffect } from './effects.js';
import { INNATE_SORCERY_ID } from './features.js';
import { readHitDiceUsed } from './rest.js';
import { createDnd5eSystem } from './system.js';
import { sampleCharacter } from './testing/sample.js';

const catalog = loadCatalog();
const system = createDnd5eSystem({ catalog });
const SEED = '8d-rest-replay';

function caster() {
  return characterToEntity(
    sampleCharacter({
      level: 3,
      hpMax: 20,
      hitDie: 8,
      sorcererLevel: 1,
      spellcastingAbility: 'cha',
      preparedSpells: ['magic-missile'],
      spellSlots: { '1': 2 },
    }),
    'hero',
    { name: 'Sorcerer' },
  );
}

function nextCheck(engine: Engine) {
  return engine.runProcedure('check', {
    kind: 'check',
    actorId: 'hero',
    ability: 'con',
    skill: null,
    dc: 10,
  });
}

function nextRoll(rngState: RngState): number {
  return rollD20(restoreRng(rngState), { mode: 'normal', modifier: 0 }).total;
}

function setupEngine(): { initial: GameState; engine: Engine } {
  const initial = createInitialState({ seed: SEED });
  const engine = createEngine({ system, initialState: initial });
  engine.commit('spawn', [{ type: 'entity.spawned', entity: caster() }]);
  engine.commit('injure', [{ type: 'entity.damaged', entityId: 'hero', amount: 8 }]);
  engine.commit('spend', [
    { type: 'entity.systemDataSet', entityId: 'hero', key: 'hitDiceUsed', value: 1 },
    { type: 'entity.systemDataSet', entityId: 'hero', key: 'spellSlotsUsed', value: { '1': 1 } },
    {
      type: 'entity.systemDataSet',
      entityId: 'hero',
      key: 'usage',
      value: { expended: [], counts: { [INNATE_SORCERY_ID]: 2 } },
    },
    {
      type: 'entity.systemDataSet',
      entityId: 'hero',
      key: 'conditions',
      value: { ids: [], exhaustion: 2 },
    },
  ]);
  engine.commit(
    'bless',
    addEffect(engine.state, {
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
  return { initial, engine };
}

describe('rest undo, redo and seeded replay (8D.06)', () => {
  it('logs one commit per rest, advances RNG once for dice, and round-trips undo/redo', () => {
    const { initial, engine } = setupEngine();
    const before = structuredClone(engine.state);

    const short = engine.runProcedure('short rest', {
      kind: 'shortRest',
      actorId: 'hero',
      hitDiceToSpend: 2,
    });
    const between = structuredClone(engine.state);
    expect(engine.commits).toHaveLength(5);
    expect(short.request).toBeNull();
    expect(short.procedure).toEqual({
      kind: 'shortRest',
      actorId: 'hero',
      hitDiceToSpend: 2,
    });
    expect(short.facts.some((fact) => fact.key === 'rest')).toBe(true);
    expect(short.events.filter((event) => event.type === 'rng.advanced')).toHaveLength(1);
    expect(readHitDiceUsed(engine.state.entities['hero']!)).toBe(3);

    const long = engine.runProcedure('long rest', { kind: 'longRest', actorId: 'hero' });
    const after = structuredClone(engine.state);
    expect(engine.commits).toHaveLength(6);
    expect(long.request).toBeNull();
    expect(long.procedure).toEqual({ kind: 'longRest', actorId: 'hero' });
    expect(long.facts.some((fact) => fact.key === 'rest')).toBe(true);
    expect(long.events.filter((event) => event.type === 'rng.advanced')).toHaveLength(0);
    expect(engine.state.entities['hero']?.hp.current).toBe(20);
    expect(readHitDiceUsed(engine.state.entities['hero']!)).toBe(0);

    engine.undo();
    expect(engine.state).toEqual(between);
    expect(engine.state.rng).toEqual(between.rng);
    engine.undo();
    expect(engine.state).toEqual(before);
    expect(engine.state.rng).toEqual(before.rng);
    engine.redo();
    expect(engine.state).toEqual(between);
    engine.redo();
    expect(engine.state).toEqual(after);
    expect(engine.state.rng).toEqual(after.rng);

    const replayed = replay(initial, engine.commits, system);
    expect(replayed).toEqual(after);
    expect(replayed.rng).toEqual(after.rng);

    const restored = createEngine({ system, initialState: initial });
    restored.restore({ commits: engine.commits, redo: [] });
    expect(restored.state).toEqual(after);
    const originalCheck = nextCheck(engine);
    const restoredCheck = nextCheck(restored);
    expect(restoredCheck.facts).toEqual(originalCheck.facts);
    expect(restored.state.rng).toEqual(engine.state.rng);
    expect(nextRoll(restored.state.rng)).toBe(nextRoll(engine.state.rng));
  });

  it('keeps a zero-die rest undoable and leaves redo intact after a refused rest', () => {
    const { engine } = setupEngine();
    const before = structuredClone(engine.state);
    const zero = engine.runProcedure('short rest', {
      kind: 'shortRest',
      actorId: 'hero',
      hitDiceToSpend: 0,
    });
    expect(zero.events.filter((event) => event.type === 'rng.advanced')).toHaveLength(0);
    expect(zero.facts.some((fact) => fact.key === 'rest')).toBe(true);
    const afterZero = structuredClone(engine.state);
    engine.undo();
    expect(engine.state).toEqual(before);
    engine.redo();
    expect(engine.state).toEqual(afterZero);

    engine.undo();
    expect(engine.canRedo).toBe(true);
    const snap = engine.snapshot();
    const refused = structuredClone(engine.state);
    expect(() =>
      engine.runProcedure('short rest', {
        kind: 'shortRest',
        actorId: 'hero',
        hitDiceToSpend: 9,
      }),
    ).toThrow(EngineError);
    expect(engine.state).toEqual(refused);
    expect(engine.snapshot()).toEqual(snap);
    expect(engine.canRedo).toBe(true);
    engine.redo();
    expect(engine.state).toEqual(afterZero);
  });
});
