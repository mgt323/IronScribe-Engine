import {
  applyEvents,
  createEngine,
  createInitialState,
  EngineError,
  type Entity,
  type GameState,
} from '@iron-scribe/engine-core';
import { describe, expect, it } from 'vitest';

import { loadCatalog } from '../catalog/catalog.js';
import { monsterToEntity } from '../catalog/spawn.js';
import { characterToEntity } from './character.js';
import { combatPhase, dndTurnEnd, readEncounter } from './combat.js';
import { addEffect, hasEffect, readEffects } from './effects.js';
import { createDnd5eSystem } from './system.js';
import { sampleCharacter } from './testing/sample.js';

const catalog = loadCatalog();
const system = createDnd5eSystem({ catalog });
const goblin = catalog.monsters.get('goblin-warrior');
if (!goblin) throw new Error('missing goblin');

const hero = () => characterToEntity(sampleCharacter(), 'hero', { name: 'Hero' });
const gob = (id: string, patch: Partial<Entity> = {}): Entity => {
  const base = monsterToEntity(goblin, id);
  return { ...base, system: { ...base.system, attitude: 'hostile' }, ...patch };
};

function scene(order: string[], entities: Entity[], turnIndex = 0): GameState {
  const base = applyEvents(
    createInitialState({ seed: 1 }),
    entities.map((entity) => ({ type: 'entity.spawned' as const, entity })),
  );
  return applyEvents(base, [
    {
      type: 'state.systemDataSet',
      key: 'encounter',
      value: {
        round: 1,
        turnIndex,
        acted: [],
        order: order.map((entityId) => ({ entityId, total: 10 })),
      },
    },
  ]);
}

describe('combat steps', () => {
  it('an NPC ahead of the player acts first, aimed at the player', () => {
    const state = scene(['goblin_1', 'hero'], [hero(), gob('goblin_1')]);
    const step = system.nextCombatStep?.(state, 'hero');
    expect(step).toEqual({
      kind: 'action',
      request: { actorId: 'goblin_1', actionAlias: 'A1', targetAlias: 'T1' },
    });
  });

  it('hands control to the player on their turn', () => {
    const state = scene(['hero', 'goblin_1'], [hero(), gob('goblin_1')]);
    expect(system.nextCombatStep?.(state, 'hero')).toBeNull();
    expect(system.turnEnd?.(state, 'hero')).toBeNull();
  });

  it('ends a spent Rogue Action, an explicit end, incapacitation, and an NPC turn', () => {
    const fresh = scene(['hero', 'goblin_1'], [hero(), gob('goblin_1')]);
    const engine = createEngine({ system, initialState: fresh });
    const dagger = engine
      .menu('hero')
      .actions.find((action) => action.actionId === 'weapon:dagger');
    if (!dagger) throw new Error('missing dagger');
    engine.perform({ actorId: 'hero', actionAlias: dagger.alias, targetAlias: 'T1' });
    expect(system.turnEnd?.(engine.state, 'hero')).toEqual({ kind: 'advanceTurn' });

    const ended = createEngine({ system, initialState: fresh });
    const end = ended.menu('hero').actions.find((action) => action.actionId === 'combat:end-turn');
    if (!end) throw new Error('missing End Turn');
    ended.perform({ actorId: 'hero', actionAlias: end.alias, targetAlias: null });
    expect(system.turnEnd?.(ended.state, 'hero')).toEqual({ kind: 'advanceTurn' });

    const stunned = {
      ...hero(),
      system: { ...hero().system, conditions: { ids: ['incapacitated'], exhaustion: 0 } },
    };
    expect(
      system.turnEnd?.(scene(['hero', 'goblin_1'], [stunned, gob('goblin_1')]), 'hero'),
    ).toEqual({ kind: 'advanceTurn' });

    const npcTurn = scene(['goblin_1', 'hero'], [hero(), gob('goblin_1')]);
    expect(system.turnEnd?.(npcTurn, 'goblin_1')).toEqual({ kind: 'advanceTurn' });
  });

  it('returns null for a noncurrent actor or when no encounter is active', () => {
    const npcTurn = scene(['goblin_1', 'hero'], [hero(), gob('goblin_1')]);
    expect(system.turnEnd?.(npcTurn, 'hero')).toBeNull();
    const open = applyEvents(createInitialState({ seed: 1 }), [
      { type: 'entity.spawned', entity: hero() },
      { type: 'entity.spawned', entity: gob('goblin_1') },
    ]);
    expect(system.turnEnd?.(open, 'hero')).toBeNull();
  });

  it('keeps two-argument dndTurnEnd compatible by advancing when catalog is omitted', () => {
    const state = scene(['hero', 'goblin_1'], [hero(), gob('goblin_1')]);
    expect(dndTurnEnd(state, 'hero')).toEqual({ kind: 'advanceTurn' });
    expect(dndTurnEnd(state, 'hero', catalog)).toBeNull();
  });

  it('an NPC with no legal action still ends its turn', () => {
    const stunned = gob('goblin_1', {
      system: { ...gob('goblin_1').system, conditions: { ids: ['incapacitated'], exhaustion: 0 } },
    });
    const state = scene(['goblin_1', 'hero'], [hero(), stunned]);
    const step = system.nextCombatStep?.(state, 'hero');
    expect(step).toMatchObject({ kind: 'procedure', procedure: { kind: 'advanceTurn' } });
  });

  it('advances turn by turn, then the round once everyone has acted', () => {
    const engine = createEngine({
      system,
      initialState: scene(['hero', 'goblin_1'], [hero(), gob('goblin_1')]),
    });
    engine.runProcedure('t', { kind: 'advanceTurn' });
    expect(readEncounter(engine.state)).toMatchObject({ turnIndex: 1, acted: ['hero'] });
    expect(() => engine.runProcedure('t', { kind: 'advanceRound' })).toThrow(EngineError);
    engine.runProcedure('t', { kind: 'advanceTurn' });
    expect(system.nextCombatStep?.(engine.state, 'hero')).toMatchObject({
      procedure: { kind: 'advanceRound' },
    });
    engine.runProcedure('t', { kind: 'advanceRound' });
    expect(readEncounter(engine.state)).toMatchObject({ round: 2, turnIndex: 0, acted: [] });
  });

  it('clears turn spending flags on advanceTurn and advanceRound, keeping the rest', () => {
    const flags = {
      turnActionUsed: true,
      turnBonusUsed: true,
      turnEnded: true,
      turnSpellSlotUsed: true,
      recharged: ['goblin_1'],
    };
    const turnEngine = createEngine({
      system,
      initialState: scene(['hero', 'goblin_1'], [hero(), gob('goblin_1')]),
    });
    turnEngine.commit('seed flags', [
      {
        type: 'state.systemDataSet',
        key: 'encounter',
        value: { ...readEncounter(turnEngine.state), ...flags } as never,
      },
    ]);
    turnEngine.runProcedure('t', { kind: 'advanceTurn' });
    expect(readEncounter(turnEngine.state)).toEqual({
      round: 1,
      turnIndex: 1,
      acted: ['hero'],
      order: [
        { entityId: 'hero', total: 10 },
        { entityId: 'goblin_1', total: 10 },
      ],
    });

    const roundEngine = createEngine({
      system,
      initialState: scene(['hero', 'goblin_1'], [hero(), gob('goblin_1')], 2),
    });
    roundEngine.commit('seed flags', [
      {
        type: 'state.systemDataSet',
        key: 'encounter',
        value: { ...readEncounter(roundEngine.state), ...flags } as never,
      },
    ]);
    roundEngine.runProcedure('t', { kind: 'advanceRound' });
    expect(readEncounter(roundEngine.state)).toEqual({
      round: 2,
      turnIndex: 0,
      acted: [],
      order: [
        { entityId: 'hero', total: 10 },
        { entityId: 'goblin_1', total: 10 },
      ],
    });
  });

  it('is suspended, not ended, while the player is down and hostiles live', () => {
    const down = { ...hero(), hp: { current: 0, max: 10, temp: 0 } } as Entity;
    const state = scene(['goblin_1', 'hero'], [down, gob('goblin_1')]);
    expect(system.nextCombatStep?.(state, 'hero')).toBeNull();
    expect(readEncounter(state)).not.toBeNull();
    const engine = createEngine({ system, initialState: state });
    expect(() => engine.runProcedure('t', { kind: 'endEncounter' })).toThrow(EngineError);
  });

  describe('a dying hero', () => {
    const dying = (tally = { successes: 0, failures: 0, stable: false, dead: false }) =>
      ({
        ...hero(),
        hp: { current: 0, max: 10 },
        system: {
          ...hero().system,
          conditions: { ids: ['unconscious'], exhaustion: 0 },
          deathSaves: tally,
        },
      }) as Entity;

    it('hostiles hold their turn (tactical policy, not SRD); the hero is up on their own turn', () => {
      const state = scene(['goblin_1', 'hero'], [dying(), gob('goblin_1')]);
      expect(system.nextCombatStep?.(state, 'hero')).toMatchObject({
        kind: 'procedure',
        label: 'Goblin Warrior holds',
        procedure: { kind: 'advanceTurn' },
      });
      const mine = scene(['hero', 'goblin_1'], [dying(), gob('goblin_1')]);
      expect(system.nextCombatStep?.(mine, 'hero')).toBeNull();
      expect(system.playerTurnProcedure?.(mine, 'hero')).toEqual({
        kind: 'deathSave',
        actorId: 'hero',
      });
    });

    it('the round still turns over while the hero is dying', () => {
      const state = scene(['hero', 'goblin_1'], [dying(), gob('goblin_1')], 2);
      expect(system.nextCombatStep?.(state, 'hero')).toMatchObject({
        procedure: { kind: 'advanceRound' },
      });
    });

    it('phases: dying, suspended (stable), dead, active, none', () => {
      const order = ['hero', 'goblin_1'];
      expect(combatPhase(scene(order, [dying(), gob('goblin_1')]), 'hero')).toBe('dying');
      const stable = dying({ successes: 0, failures: 0, stable: true, dead: false });
      expect(combatPhase(scene(order, [stable, gob('goblin_1')]), 'hero')).toBe('suspended');
      const dead = dying({ successes: 0, failures: 3, stable: false, dead: true });
      const deadState = scene(order, [dead, gob('goblin_1')]);
      expect(combatPhase(deadState, 'hero')).toBe('dead');
      expect(system.isActorDefeated?.(deadState, 'hero')).toBe(true);
      expect(system.playerTurnProcedure?.(deadState, 'hero')).toBeNull();
      expect(system.nextCombatStep?.(deadState, 'hero')).toBeNull();
      expect(readEncounter(deadState)).not.toBeNull();
      expect(combatPhase(scene(order, [hero(), gob('goblin_1')]), 'hero')).toBe('active');
      expect(
        combatPhase(
          applyEvents(createInitialState({ seed: 1 }), [
            { type: 'entity.spawned', entity: hero() },
          ]),
          'hero',
        ),
      ).toBe('none');
    });
  });

  it('ends the encounter only when no living hostile is present', () => {
    const dead = gob('goblin_1', { hp: { current: 0, max: 10, temp: 0 } } as Partial<Entity>);
    const engine = createEngine({
      system,
      initialState: scene(['hero', 'goblin_1'], [hero(), dead]),
    });
    expect(system.nextCombatStep?.(engine.state, 'hero')).toMatchObject({
      procedure: { kind: 'endEncounter' },
    });
    engine.runProcedure('t', { kind: 'endEncounter' });
    expect(readEncounter(engine.state)).toBeNull();
    expect(system.nextCombatStep?.(engine.state, 'hero')).toBeNull();
  });

  describe('timed effects at combat turn and round boundaries (8C.03)', () => {
    const dodgeOn = (actorId: string, on: 'startOfTurn' | 'endOfTurn', rounds = 1) => ({
      kind: 'dodge' as const,
      label: 'Dodge',
      sourceId: actorId,
      targetIds: [actorId],
      concentration: false,
      expires: { on, actorId, rounds },
      clearsOnEncounterEnd: true,
      clearsOnIncapacitated: true,
      clearsOnRest: true,
    });

    it('ticks outgoing endOfTurn and incoming startOfTurn in order with undo/redo', () => {
      let state = scene(['hero', 'goblin_1'], [hero(), gob('goblin_1')]);
      state = applyEvents(state, addEffect(state, dodgeOn('hero', 'endOfTurn', 1)).events);
      state = applyEvents(state, addEffect(state, dodgeOn('goblin_1', 'startOfTurn', 1)).events);

      const engine = createEngine({ system, initialState: state });
      const res = engine.runProcedure('advance', { kind: 'advanceTurn' });
      expect(res.facts.some((f) => f.text.includes('Hero'))).toBe(true);
      expect(res.facts.some((f) => f.text.includes('Goblin Warrior'))).toBe(true);
      expect(readEffects(engine.state)).toEqual([]);

      expect(engine.undo()).not.toBeNull();
      expect(hasEffect(engine.state, 'hero', 'dodge')).toBe(true);
      expect(hasEffect(engine.state, 'goblin_1', 'dodge')).toBe(true);

      expect(engine.redo()).not.toBeNull();
      expect(readEffects(engine.state)).toEqual([]);
    });

    it('ticks outgoing endOfTurn for the final actor and round wrap ticks index-0 once', () => {
      let state = scene(['hero', 'goblin_1'], [hero(), gob('goblin_1')], 1);
      state = applyEvents(state, addEffect(state, dodgeOn('goblin_1', 'endOfTurn', 1)).events);
      state = applyEvents(state, addEffect(state, dodgeOn('hero', 'startOfTurn', 1)).events);

      const engine = createEngine({ system, initialState: state });
      engine.runProcedure('end-gob', { kind: 'advanceTurn' });
      expect(hasEffect(engine.state, 'goblin_1', 'dodge')).toBe(false);
      // Still at sentinel index 2; hero has not started yet.
      expect(hasEffect(engine.state, 'hero', 'dodge')).toBe(true);

      engine.runProcedure('next-round', { kind: 'advanceRound' });
      expect(hasEffect(engine.state, 'hero', 'dodge')).toBe(false);
    });

    it('does not tick startOfTurn for gone or dead characters, but does tick dying 0-HP actors', () => {
      const deadHero = characterToEntity(sampleCharacter(), 'hero', { name: 'Hero' });
      const deadState = applyEvents(
        scene(
          ['goblin_1', 'hero'],
          [
            gob('goblin_1'),
            {
              ...deadHero,
              hp: { current: 0, max: 10 },
              system: {
                ...deadHero.system,
                deathSaves: { successes: 0, failures: 3, stable: false, dead: true },
              },
            },
          ],
        ),
        [],
      );
      const withDeadBuff = applyEvents(
        deadState,
        addEffect(deadState, dodgeOn('hero', 'startOfTurn', 1)).events,
      );
      const eDead = createEngine({ system, initialState: withDeadBuff });
      eDead.runProcedure('adv', { kind: 'advanceTurn' });
      expect(hasEffect(eDead.state, 'hero', 'dodge')).toBe(true);

      const goneState = scene(
        ['goblin_1', 'hero'],
        [gob('goblin_1'), { ...hero(), proximity: 'gone' }],
      );
      const withGoneBuff = applyEvents(
        goneState,
        addEffect(goneState, dodgeOn('hero', 'startOfTurn', 1)).events,
      );
      const eGone = createEngine({ system, initialState: withGoneBuff });
      eGone.runProcedure('adv', { kind: 'advanceTurn' });
      expect(hasEffect(eGone.state, 'hero', 'dodge')).toBe(true);

      const dyingHero: Entity = {
        ...hero(),
        hp: { current: 0, max: 10 },
        system: {
          ...hero().system,
          conditions: { ids: ['unconscious'], exhaustion: 0 },
          deathSaves: { successes: 0, failures: 0, stable: false, dead: false },
        },
      };
      const dyingState = scene(['goblin_1', 'hero'], [gob('goblin_1'), dyingHero]);
      const withDyingBuff = applyEvents(
        dyingState,
        addEffect(dyingState, dodgeOn('hero', 'startOfTurn', 1)).events,
      );
      const eDying = createEngine({ system, initialState: withDyingBuff });
      eDying.runProcedure('adv', { kind: 'advanceTurn' });
      expect(hasEffect(eDying.state, 'hero', 'dodge')).toBe(false);
    });

    it('clears only clearsOnEncounterEnd effects on endEncounter; minute buffs persist', () => {
      const deadGob = gob('goblin_1', { hp: { current: 0, max: 10 } });
      let state = scene(['hero', 'goblin_1'], [hero(), deadGob]);
      state = applyEvents(state, addEffect(state, dodgeOn('hero', 'startOfTurn', 1)).events);
      state = applyEvents(
        state,
        addEffect(state, {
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

      const engine = createEngine({ system, initialState: state });
      const res = engine.runProcedure('end', { kind: 'endEncounter' });
      expect(res.facts.some((f) => f.key === 'effect' && f.text.includes('Dodge'))).toBe(true);
      expect(hasEffect(engine.state, 'hero', 'dodge')).toBe(false);
      expect(hasEffect(engine.state, 'hero', 'innate-sorcery')).toBe(true);
    });
  });
});
