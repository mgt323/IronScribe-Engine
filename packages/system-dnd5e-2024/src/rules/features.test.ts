import { createScriptedRng } from '@iron-scribe/dice';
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
import { FEATURE_SPECS } from '../index.js';
import { Character, characterToEntity, readCharacter } from './character.js';
import { readEncounter } from './combat.js';
import { addEffect, hasEffect } from './effects.js';
import { INNATE_SORCERY_ID, resolveInnateSorcery } from './features.js';
import { createDnd5eSystem } from './system.js';
import { sampleCharacter } from './testing/sample.js';
import { readUsage, useFeatureEvents, usesLeft } from './usage.js';

const catalog = loadCatalog();
const system = createDnd5eSystem({ catalog });
const ogreTemplate = catalog.monsters.get('ogre');
if (!ogreTemplate) throw new Error('missing ogre');

function sorc(overrides: Parameters<typeof sampleCharacter>[0] = {}): Entity {
  return characterToEntity(
    sampleCharacter({
      hpMax: 20,
      sorcererLevel: 1,
      abilities: { str: 10, dex: 12, con: 12, int: 10, wis: 10, cha: 16 },
      weapons: ['dagger'],
      spellcastingAbility: 'cha',
      cantrips: ['fire-bolt'],
      preparedSpells: ['burning-hands'],
      spellSlots: { '1': 2 },
      ...overrides,
    }),
    'hero',
    { name: 'Sorcerer' },
  );
}

function ogre(id = 'ogre_1'): Entity {
  const base = monsterToEntity(ogreTemplate, id);
  return { ...base, system: { ...base.system, attitude: 'hostile' } };
}

function fight(entities: Entity[]): GameState {
  return applyEvents(createInitialState({ seed: 'innate-test' }), [
    ...entities.map((entity) => ({ type: 'entity.spawned' as const, entity })),
    {
      type: 'state.systemDataSet' as const,
      key: 'encounter',
      value: {
        round: 1,
        turnIndex: 0,
        acted: [],
        order: entities.map((e) => ({ entityId: e.id, total: 10 })),
      },
    },
  ]);
}

function perform(engine: ReturnType<typeof createEngine>, actionId: string, targetId?: string) {
  const menu = engine.menu('hero');
  const action = menu.actions.find((a) => a.actionId === actionId);
  if (!action) throw new Error(`missing action ${actionId}`);
  const target = targetId ? menu.targets.find((t) => t.entityId === targetId) : undefined;
  return engine.perform({
    actorId: 'hero',
    actionAlias: action.alias,
    targetAlias: target?.alias ?? null,
  });
}

describe('Sorcerer levels and limited feature uses (8C.09)', () => {
  it('defaults sorcererLevel to 0 and rejects invalid values', () => {
    const oldSheet = sampleCharacter();
    expect(Character.parse(oldSheet).sorcererLevel).toBe(0);
    expect(Character.safeParse({ ...oldSheet, sorcererLevel: -1 }).success).toBe(false);
    expect(Character.safeParse({ ...oldSheet, sorcererLevel: 21 }).success).toBe(false);
    expect(Character.safeParse({ ...oldSheet, sorcererLevel: 1.5 }).success).toBe(false);
    expect(
      readCharacter(characterToEntity({ ...oldSheet, sorcererLevel: 1 }, 's')).sorcererLevel,
    ).toBe(1);
  });

  it('tracks two Innate Sorcery uses down to zero while preserving other usage state', () => {
    expect(FEATURE_SPECS[INNATE_SORCERY_ID]).toEqual({ maxUses: 2, resetCadence: 'long' });
    const entity = characterToEntity(sampleCharacter({ sorcererLevel: 1 }), 'sorc', {
      name: 'Sorc',
    });
    const base = applyEvents(createInitialState({ seed: 'feat' }), [
      { type: 'entity.spawned', entity },
      {
        type: 'entity.systemDataSet',
        entityId: 'sorc',
        key: 'usage',
        value: { expended: ['breath'], counts: { 'other-feature': 1 } },
      },
    ]);

    const s0 = base.entities['sorc']!;
    expect(usesLeft(s0, INNATE_SORCERY_ID, 2)).toBe(2);

    const s1 = applyEvents(base, useFeatureEvents(s0, INNATE_SORCERY_ID)).entities['sorc']!;
    expect(usesLeft(s1, INNATE_SORCERY_ID, 2)).toBe(1);
    expect(readUsage(s1)).toEqual({
      expended: ['breath'],
      counts: { 'other-feature': 1, [INNATE_SORCERY_ID]: 1 },
    });

    const s2 = applyEvents(base, [
      ...useFeatureEvents(s0, INNATE_SORCERY_ID),
      ...useFeatureEvents(s1, INNATE_SORCERY_ID),
    ]).entities['sorc']!;
    expect(usesLeft(s2, INNATE_SORCERY_ID, 2)).toBe(0);
    expect(readUsage(s2)).toEqual({
      expended: ['breath'],
      counts: { 'other-feature': 1, [INNATE_SORCERY_ID]: 2 },
    });
  });
});

describe('Innate Sorcery activation and spell enhancement (8C.10)', () => {
  it('orders weapons -> spells -> features -> Dodge -> End Turn and supports both action orders', () => {
    const engine = createEngine({ system, initialState: fight([sorc(), ogre()]) });
    expect(engine.menu('hero').actions.map((a) => a.actionId)).toEqual([
      'weapon:dagger',
      'spell:fire-bolt',
      'spell:burning-hands',
      INNATE_SORCERY_ID,
      'combat:dodge',
      'combat:end-turn',
    ]);

    // Innate Sorcery first: no slot spent, Bonus used, Action remains, cannot reactivate
    perform(engine, INNATE_SORCERY_ID);
    expect(hasEffect(engine.state, 'hero', 'innate-sorcery')).toBe(true);
    expect(readEncounter(engine.state)).toMatchObject({ turnBonusUsed: true });
    expect(readEncounter(engine.state)?.turnSpellSlotUsed).toBeUndefined();
    expect(engine.menu('hero').actions.some((a) => a.actionId === INNATE_SORCERY_ID)).toBe(false);
    expect(system.turnEnd?.(engine.state, 'hero')).toBeNull();

    // Fire Bolt then auto-ends turn (Action spent, Bonus already spent)
    perform(engine, 'spell:fire-bolt', 'ogre_1');
    expect(system.turnEnd?.(engine.state, 'hero')).toEqual({ kind: 'advanceTurn' });

    // Reverse order: Fire Bolt first keeps Innate Sorcery available
    const rev = createEngine({ system, initialState: fight([sorc(), ogre()]) });
    perform(rev, 'spell:fire-bolt', 'ogre_1');
    expect(rev.menu('hero').actions.map((a) => a.actionId)).toEqual([
      INNATE_SORCERY_ID,
      'combat:end-turn',
    ]);
    expect(system.turnEnd?.(rev.state, 'hero')).toBeNull();
  });

  it('guards invalid direct resolveInnateSorcery calls with invalid_combat_state', () => {
    const notSorc = fight([sorc({ sorcererLevel: 0 }), ogre()]);
    expect(() => resolveInnateSorcery(notSorc, 'hero')).toThrow(EngineError);

    const active = applyEvents(
      fight([sorc(), ogre()]),
      addEffect(fight([sorc(), ogre()]), {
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
    expect(() => resolveInnateSorcery(active, 'hero')).toThrow(EngineError);

    const exhausted = applyEvents(fight([sorc(), ogre()]), [
      {
        type: 'entity.systemDataSet',
        entityId: 'hero',
        key: 'usage',
        value: { expended: [], counts: { [INNATE_SORCERY_ID]: 2 } },
      },
    ]);
    expect(() => resolveInnateSorcery(exhausted, 'hero')).toThrow(EngineError);
  });

  it('hides downed allies for Bonus Action Healing Word right after Innate Sorcery (8C.07 regression)', () => {
    const ally: Entity = {
      ...characterToEntity(sampleCharacter(), 'ally', { name: 'Ally' }),
      hp: { current: 0, max: 10 },
      system: {
        ...characterToEntity(sampleCharacter(), 'ally', { name: 'Ally' }).system,
        conditions: { ids: ['unconscious'], exhaustion: 0 },
        deathSaves: { successes: 0, failures: 0, stable: false, dead: false },
      },
    };
    const healerSorc = sorc({ preparedSpells: ['healing-word'] });
    const engine = createEngine({ system, initialState: fight([healerSorc, ally, ogre()]) });
    expect(engine.menu('hero').targets.map((t) => t.entityId)).toEqual(['ally', 'ogre_1']);
    perform(engine, INNATE_SORCERY_ID);
    expect(engine.menu('hero').targets.map((t) => t.entityId)).toEqual(['ogre_1']);
  });

  it('adds +1 save DC and spell attack Advantage while active (and cancels against Dodge)', () => {
    const base = fight([sorc(), ogre()]);
    const buffed = applyEvents(base, resolveInnateSorcery(base, 'hero').events);

    // Save spell (Burning Hands): base DC 13 -> buffed DC 14
    const bhMenu = system.availableActions(buffed, 'hero');
    const bh = bhMenu.actions.find((a) => a.actionId === 'spell:burning-hands')!;
    const target = bhMenu.targets[0]!;
    const bhRes = system.resolve(
      buffed,
      { actorId: 'hero', action: bh, target, targets: [target] },
      createScriptedRng([1, 1, 1, 13]), // 3d6 fire, ogre DEX save 13
    );
    expect(bhRes.facts.some((f) => f.key === 'save' && f.text.includes('vs DC 14'))).toBe(true);

    // Spell attack (Fire Bolt): Advantage (rolls [2, 18] -> picks 18 -> hit)
    const fb = bhMenu.actions.find((a) => a.actionId === 'spell:fire-bolt')!;
    const fbRes = system.resolve(
      buffed,
      { actorId: 'hero', action: fb, target, targets: [target] },
      createScriptedRng([2, 18, 5]),
    );
    expect(fbRes.facts.some((f) => f.key === 'attack' && f.text.includes('hit'))).toBe(true);

    // Advantage vs Dodge cancels to normal (1 d20 roll)
    const dodgingOgre = applyEvents(
      buffed,
      addEffect(buffed, {
        kind: 'dodge',
        label: 'Dodge',
        sourceId: 'ogre_1',
        targetIds: ['ogre_1'],
        concentration: false,
        expires: { on: 'startOfTurn', actorId: 'ogre_1', rounds: 1 },
        clearsOnEncounterEnd: true,
        clearsOnIncapacitated: true,
        clearsOnRest: true,
      }).events,
    );
    const fbCancel = system.resolve(
      dodgingOgre,
      { actorId: 'hero', action: fb, target, targets: [target] },
      createScriptedRng([2]),
    );
    expect(fbCancel.facts.some((f) => f.key === 'attack' && f.text.includes('miss'))).toBe(true);

    // Weapon attack is unaffected (1 d20 roll, no advantage)
    const dagger = bhMenu.actions.find((a) => a.actionId === 'weapon:dagger')!;
    const wepRes = system.resolve(
      buffed,
      { actorId: 'hero', action: dagger, target, targets: [target] },
      createScriptedRng([2]),
    );
    expect(wepRes.facts.some((f) => f.key === 'attack' && f.text.includes('miss'))).toBe(true);
  });

  it('persists through being downed and healed, expiring at start of turn 11', () => {
    const engine = createEngine({ system, initialState: fight([sorc(), ogre()]) });
    perform(engine, INNATE_SORCERY_ID);
    expect(hasEffect(engine.state, 'hero', 'innate-sorcery')).toBe(true);

    for (let round = 1; round <= 9; round += 1) {
      engine.runProcedure(`end-hero-${String(round)}`, { kind: 'advanceTurn' });
      engine.runProcedure(`end-ogre-${String(round)}`, { kind: 'advanceTurn' });
      engine.runProcedure(`wrap-${String(round)}`, { kind: 'advanceRound' });
      expect(hasEffect(engine.state, 'hero', 'innate-sorcery')).toBe(true);
    }

    // Round 10 -> turn 11 expires it
    engine.runProcedure('end-hero-10', { kind: 'advanceTurn' });
    engine.runProcedure('end-ogre-10', { kind: 'advanceTurn' });
    engine.runProcedure('wrap-10', { kind: 'advanceRound' });
    expect(hasEffect(engine.state, 'hero', 'innate-sorcery')).toBe(false);
  });
});
