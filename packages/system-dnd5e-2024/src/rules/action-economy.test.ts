import {
  applyEvents,
  createEngine,
  createInitialState,
  type Entity,
  type GameState,
} from '@iron-scribe/engine-core';
import { describe, expect, it } from 'vitest';

import { loadCatalog } from '../catalog/catalog.js';
import { monsterToEntity } from '../catalog/spawn.js';
import { characterToEntity } from './character.js';
import { FRESH_DEATH_SAVES } from './death-saves.js';
import { createDnd5eSystem } from './system.js';
import { clericSheet, sampleCharacter } from './testing/sample.js';

const catalog = loadCatalog();
const system = createDnd5eSystem({ catalog });
const goblin = catalog.monsters.get('goblin-warrior');
if (!goblin) throw new Error('missing goblin');

/** Test-only mixed sheet: Bonus Action heal, Action cantrip, Action slot spell. */
function healerSheet() {
  return clericSheet({
    preparedSpells: ['healing-word', 'magic-missile'],
    cantrips: ['fire-bolt'],
    weapons: ['dagger'],
    spellSlots: { '1': 2 },
  });
}

const healer = (hpNow = 10): Entity => {
  const base = characterToEntity(healerSheet(), 'hero', { name: 'Healer' });
  return { ...base, hp: { current: hpNow, max: 10 } };
};

const gob = (id: string, patch: Partial<Entity> = {}): Entity => {
  const base = monsterToEntity(goblin, id);
  return {
    ...base,
    system: { ...base.system, attitude: 'hostile' },
    ...patch,
  };
};

function downedAlly(id = 'ally'): Entity {
  const base = characterToEntity(sampleCharacter({ hpMax: 10 }), id, { name: 'Ally' });
  return {
    ...base,
    hp: { current: 0, max: 10 },
    system: {
      ...base.system,
      conditions: { ids: ['unconscious'], exhaustion: 0 },
      deathSaves: FRESH_DEATH_SAVES,
    },
  };
}

function scene(entities: Entity[], encounter?: Record<string, unknown>): GameState {
  const base = applyEvents(
    createInitialState({ seed: 1 }),
    entities.map((entity) => ({ type: 'entity.spawned' as const, entity })),
  );
  if (!encounter) return base;
  return applyEvents(base, [
    { type: 'state.systemDataSet', key: 'encounter', value: encounter as never },
  ]);
}

function menuOf(state: GameState, actorId = 'hero') {
  return createEngine({ system, initialState: state }).menu(actorId);
}

function ids(state: GameState, actorId = 'hero') {
  return menuOf(state, actorId).actions.map((action) => action.actionId);
}

function costOf(state: GameState, actionId: string) {
  return menuOf(state).actions.find((action) => action.actionId === actionId)?.cost;
}

describe('action economy menu (8B.02)', () => {
  it('prices weapons as Action and Bonus Action spells as Bonus, with both heal forms', () => {
    const state = scene([healer(4), gob('goblin_1')]);
    expect(ids(state)).toEqual([
      'weapon:dagger',
      'spell:fire-bolt',
      'spell:healing-word:self',
      'spell:healing-word',
      'spell:magic-missile',
    ]);
    expect(costOf(state, 'weapon:dagger')).toBe('action');
    expect(costOf(state, 'spell:fire-bolt')).toBe('action');
    expect(costOf(state, 'spell:healing-word:self')).toBe('bonus');
    expect(costOf(state, 'spell:healing-word')).toBe('bonus');
    expect(costOf(state, 'spell:magic-missile')).toBe('action');
    expect(menuOf(state).actions.map((action) => action.alias)).toEqual([
      'A1',
      'A2',
      'A3',
      'A4',
      'A5',
    ]);
  });

  it('hides the self heal at full HP but keeps a legal heal on someone else', () => {
    const state = scene([healer(10), gob('goblin_1')]);
    expect(ids(state)).toEqual([
      'weapon:dagger',
      'spell:fire-bolt',
      'spell:healing-word',
      'spell:magic-missile',
    ]);
    expect(ids(state)).not.toContain('spell:healing-word:self');
  });

  it('omits leveled spells when no slots remain', () => {
    const spent = applyEvents(scene([healer(4), gob('goblin_1')]), [
      { type: 'entity.systemDataSet', entityId: 'hero', key: 'spellSlotsUsed', value: { '1': 2 } },
    ]);
    expect(ids(spent)).toEqual(['weapon:dagger', 'spell:fire-bolt']);
  });

  it('drops attacks when the only other creature is a downed ally', () => {
    const state = scene([healer(4), downedAlly()]);
    expect(menuOf(state).targets.map((target) => target.entityId)).toEqual(['ally']);
    expect(ids(state)).toEqual(['spell:healing-word:self', 'spell:healing-word']);
    expect(ids(state).some((id) => id.startsWith('weapon:') || id === 'spell:fire-bolt')).toBe(
      false,
    );
  });

  it('restricts attacks to the standing target when a downed ally is T1', () => {
    const state = scene([healer(4), downedAlly(), gob('goblin_1')]);
    const menu = menuOf(state);
    expect(menu.targets.map((target) => target.entityId)).toEqual(['ally', 'goblin_1']);
    const dagger = menu.actions.find((action) => action.actionId === 'weapon:dagger');
    const bolt = menu.actions.find((action) => action.actionId === 'spell:fire-bolt');
    const heal = menu.actions.find((action) => action.actionId === 'spell:healing-word');
    expect(dagger?.validTargets).toEqual(['T2']);
    expect(bolt?.validTargets).toEqual(['T2']);
    expect(heal?.validTargets).toBeUndefined();
  });

  it('keeps out-of-combat sheet listings when there is nobody to target', () => {
    const state = scene([healer(4)]);
    expect(menuOf(state).targets).toEqual([]);
    expect(ids(state)).toEqual([
      'weapon:dagger',
      'spell:fire-bolt',
      'spell:healing-word:self',
      'spell:magic-missile',
    ]);
    expect(
      menuOf(state).actions.find((action) => action.actionId === 'weapon:dagger')?.validTargets,
    ).toBeUndefined();
  });

  it('leaves monster menus unpriced', () => {
    const state = scene([healer(10), gob('goblin_1')]);
    const menu = menuOf(state, 'goblin_1');
    expect(menu.actions.length).toBeGreaterThan(0);
    expect(menu.actions.every((action) => action.cost === undefined)).toBe(true);
  });
});
