import {
  applyEvents,
  createInitialState,
  type Entity,
  type GameState,
} from '@iron-scribe/engine-core';
import { describe, expect, it } from 'vitest';

import { loadCatalog } from '../catalog/catalog.js';
import { monsterToEntity } from '../catalog/spawn.js';
import { Character, characterToEntity, readCharacter } from './character.js';
import { FRESH_DEATH_SAVES } from './death-saves.js';
import { dndCanRest, hitDiceRemaining, readHitDiceUsed } from './rest.js';
import { sampleCharacter } from './testing/sample.js';

const catalog = loadCatalog();
const goblin = catalog.monsters.get('goblin-warrior');
if (!goblin) throw new Error('missing goblin');

function hero(
  id = 'hero',
  patch: Partial<Entity> = {},
  sheet = sampleCharacter({ level: 3 }),
): Entity {
  const base = characterToEntity(sheet, id, { name: 'Hero' });
  return { ...base, ...patch, system: { ...base.system, ...patch.system } };
}

function scene(entities: Entity[], encounter?: Record<string, unknown>): GameState {
  const spawned = applyEvents(
    createInitialState({ seed: 1 }),
    entities.map((entity) => ({ type: 'entity.spawned' as const, entity })),
  );
  if (!encounter) return spawned;
  return applyEvents(spawned, [
    { type: 'state.systemDataSet', key: 'encounter', value: encounter },
  ]);
}

function withHitDiceUsed(entity: Entity, value: unknown): Entity {
  return { ...entity, system: { ...entity.system, hitDiceUsed: value } };
}

describe('character Hit Die (8D.01)', () => {
  it('parses a legacy sheet with no hitDie as 8', () => {
    const { hitDie: _ignored, ...legacy } = sampleCharacter();
    expect(Character.parse(legacy).hitDie).toBe(8);
  });

  it('round-trips 6, 8, 10 and 12 through characterToEntity and readCharacter', () => {
    for (const hitDie of [6, 8, 10, 12] as const) {
      const sheet = sampleCharacter({ hitDie });
      expect(sheet.hitDie).toBe(hitDie);
      const entity = characterToEntity(sheet, 'hero', { name: 'Hero' });
      expect(readCharacter(entity).hitDie).toBe(hitDie);
    }
  });

  it('rejects 7 and "d8"', () => {
    expect(Character.safeParse({ ...sampleCharacter(), hitDie: 7 }).success).toBe(false);
    expect(Character.safeParse({ ...sampleCharacter(), hitDie: 'd8' }).success).toBe(false);
  });
});

describe('spent Hit Dice and rest eligibility (8D.02)', () => {
  it('defaults missing used dice to 0 and reports remaining from level', () => {
    const fresh = hero();
    expect(readHitDiceUsed(fresh)).toBe(0);
    expect(hitDiceRemaining(fresh)).toBe(3);
    expect(hitDiceRemaining(withHitDiceUsed(fresh, 2))).toBe(1);
    expect(hitDiceRemaining(withHitDiceUsed(fresh, 3))).toBe(0);
  });

  it('rejects negative, fractional, string and above-level counters', () => {
    const fresh = hero();
    expect(() => readHitDiceUsed(withHitDiceUsed(fresh, -1))).toThrow();
    expect(() => readHitDiceUsed(withHitDiceUsed(fresh, 1.5))).toThrow();
    expect(() => readHitDiceUsed(withHitDiceUsed(fresh, '2'))).toThrow();
    expect(() => readHitDiceUsed(withHitDiceUsed(fresh, 4))).toThrow();
  });

  it('allows rest for a healthy hero, a stable 0 HP hero, and a hero with no dice left', () => {
    const healthy = scene([hero()]);
    expect(dndCanRest(healthy, 'hero')).toEqual({ canShortRest: true, canLongRest: true });

    const stable = scene([
      hero('hero', {
        hp: { current: 0, max: 10 },
        system: {
          conditions: { ids: ['unconscious'], exhaustion: 0 },
          deathSaves: { successes: 3, failures: 0, stable: true, dead: false },
        },
      }),
    ]);
    expect(dndCanRest(stable, 'hero')).toEqual({ canShortRest: true, canLongRest: true });

    const spent = scene([withHitDiceUsed(hero(), 3)]);
    expect(dndCanRest(spent, 'hero')).toEqual({ canShortRest: true, canLongRest: true });
  });

  it('refuses a missing id, a monster, dying, dead, and an active encounter', () => {
    const open = scene([hero()]);
    expect(dndCanRest(open, 'missing')).toEqual({ canShortRest: false, canLongRest: false });

    const monster = monsterToEntity(goblin, 'goblin_1');
    expect(dndCanRest(scene([hero(), monster]), 'goblin_1')).toEqual({
      canShortRest: false,
      canLongRest: false,
    });

    const dying = scene([
      hero('hero', {
        hp: { current: 0, max: 10 },
        system: {
          conditions: { ids: ['unconscious'], exhaustion: 0 },
          deathSaves: FRESH_DEATH_SAVES,
        },
      }),
    ]);
    expect(dndCanRest(dying, 'hero')).toEqual({ canShortRest: false, canLongRest: false });

    const dead = scene([
      hero('hero', {
        hp: { current: 0, max: 10 },
        system: {
          conditions: { ids: ['unconscious'], exhaustion: 0 },
          deathSaves: { successes: 0, failures: 3, stable: false, dead: true },
        },
      }),
    ]);
    expect(dndCanRest(dead, 'hero')).toEqual({ canShortRest: false, canLongRest: false });

    const combat = scene([hero()], {
      round: 1,
      turnIndex: 0,
      acted: [],
      order: [{ entityId: 'hero', total: 10 }],
    });
    expect(dndCanRest(combat, 'hero')).toEqual({ canShortRest: false, canLongRest: false });
  });
});
