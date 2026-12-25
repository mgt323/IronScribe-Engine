import { applyEvents, createInitialState, type Entity } from '@iron-scribe/engine-core';
import { describe, expect, it } from 'vitest';

import { loadCatalog } from '../catalog/catalog.js';
import { monsterToEntity, readMonsterSnapshot } from '../catalog/spawn.js';
import { characterToEntity } from './character.js';
import { dndCanRest } from './rest.js';
import { sampleCharacter } from './testing/sample.js';
import { readUsage, resetUsageEvents } from './usage.js';

const catalog = loadCatalog();
const wyrmling = catalog.monsters.get('black-dragon-wyrmling');
if (!wyrmling) throw new Error('missing wyrmling');

const FEATURE_CADENCE = {
  'feature:short-demo': 'short',
  'feature:innate-sorcery': 'long',
} as const;

function limitedMonster(): Entity {
  const entity = monsterToEntity(wyrmling, 'wyrm');
  const snapshot = readMonsterSnapshot(entity);
  const [first, second, third] = snapshot.actions;
  if (!first || !second || !third) throw new Error('wyrmling needs three actions');
  return {
    ...entity,
    system: {
      ...entity.system,
      monster: {
        ...snapshot,
        actions: [
          { ...first, id: 'rest-burst', usage: { type: 'perRest', min: null, times: null } },
          { ...second, id: 'daily-burst', usage: { type: 'perDay', min: null, times: 2 } },
          { ...third, id: 'recharge-burst', usage: { type: 'recharge', min: 5, times: null } },
        ],
      },
      usage: {
        expended: ['rest-burst', 'recharge-burst', 'mystery-expended'],
        counts: { 'daily-burst': 2, 'mystery-count': 1 },
      },
    },
  };
}

function spentSorcerer(): Entity {
  const entity = characterToEntity(sampleCharacter({ sorcererLevel: 1, hpMax: 8 }), 'hero', {
    name: 'Sorcerer',
  });
  return {
    ...entity,
    system: {
      ...entity.system,
      usage: {
        expended: ['mystery-expended'],
        counts: {
          'feature:short-demo': 1,
          'feature:innate-sorcery': 2,
          'mystery-count': 3,
        },
      },
    },
  };
}

describe('resetUsageEvents (8D.03)', () => {
  it('clears only short-cadence keys on a Short Rest and leaves inputs unchanged', () => {
    const monster = limitedMonster();
    const beforeMonster = structuredClone(monster);
    const shortMonster = resetUsageEvents(monster, 'short', FEATURE_CADENCE);
    expect(monster).toEqual(beforeMonster);
    expect(shortMonster).toHaveLength(1);
    expect(shortMonster[0]).toMatchObject({
      type: 'entity.systemDataSet',
      entityId: 'wyrm',
      key: 'usage',
      value: {
        expended: ['recharge-burst', 'mystery-expended'],
        counts: { 'daily-burst': 2, 'mystery-count': 1 },
      },
    });

    const hero = spentSorcerer();
    const beforeHero = structuredClone(hero);
    const shortHero = resetUsageEvents(hero, 'short', FEATURE_CADENCE);
    expect(hero).toEqual(beforeHero);
    expect(shortHero[0]).toMatchObject({
      value: {
        expended: ['mystery-expended'],
        counts: { 'feature:innate-sorcery': 2, 'mystery-count': 3 },
      },
    });
  });

  it('clears short and long cadence keys on a Long Rest, including short features', () => {
    const monster = limitedMonster();
    expect(resetUsageEvents(monster, 'long', FEATURE_CADENCE)[0]).toMatchObject({
      value: {
        expended: ['recharge-burst', 'mystery-expended'],
        counts: { 'mystery-count': 1 },
      },
    });

    const hero = spentSorcerer();
    expect(resetUsageEvents(hero, 'long', FEATURE_CADENCE)[0]).toMatchObject({
      value: {
        expended: ['mystery-expended'],
        counts: { 'mystery-count': 3 },
      },
    });
  });

  it('returns no events on a second identical reset and does not let monsters rest', () => {
    const monster = limitedMonster();
    const first = resetUsageEvents(monster, 'short', FEATURE_CADENCE);
    const after = applyEvents(
      applyEvents(createInitialState({ seed: 1 }), [{ type: 'entity.spawned', entity: monster }]),
      first,
    );
    const rested = after.entities['wyrm'];
    if (!rested) throw new Error('missing wyrm');
    expect(resetUsageEvents(rested, 'short', FEATURE_CADENCE)).toEqual([]);
    expect(readUsage(rested).expended).toEqual(['recharge-burst', 'mystery-expended']);
    expect(dndCanRest(after, 'wyrm')).toEqual({ canShortRest: false, canLongRest: false });
  });
});
