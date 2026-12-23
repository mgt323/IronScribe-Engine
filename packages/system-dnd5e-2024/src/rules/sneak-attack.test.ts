import { createScriptedRng } from '@iron-scribe/dice';
import {
  applyEvents,
  createInitialState,
  type CoreEvent,
  type GameState,
  type JsonValue,
} from '@iron-scribe/engine-core';
import { describe, expect, it } from 'vitest';

import { loadCatalog } from '../catalog/catalog.js';
import { monsterToEntity } from '../catalog/spawn.js';
import { characterToEntity } from './character.js';
import { resolveAttack } from './resolve-attack.js';
import { sneakAttackDice } from './sneak-attack.js';
import { sampleCharacter } from './testing/sample.js';

const catalog = loadCatalog();
const found = catalog.monsters.get('goblin-warrior');
if (!found) throw new Error('missing goblin');
const goblin: NonNullable<typeof found> = found;

const rogue = (weapons: string[]) =>
  characterToEntity(
    sampleCharacter({
      abilities: { str: 8, dex: 16, con: 14, int: 10, wis: 12, cha: 10 },
      rogueLevel: 1,
      weapons,
      weaponProficiencies: ['simple', 'martial'],
    }),
    'hero',
    { name: 'Hero' },
  );

const inTurn = (state: GameState, turnIndex: number): GameState => ({
  ...state,
  system: { ...state.system, encounter: { round: 1, turnIndex, acted: [], order: [] } },
});

function scene(extra: CoreEvent[] = [], withAlly = false, encounter = true): GameState {
  const ally = monsterToEntity(goblin, 'ally_1');
  const events: CoreEvent[] = [
    { type: 'entity.spawned', entity: rogue(['dagger', 'shortbow', 'greatsword']) },
    { type: 'entity.spawned', entity: monsterToEntity(goblin, 'goblin_1') },
    ...(withAlly ? [{ type: 'entity.spawned' as const, entity: ally }] : []),
    ...(withAlly
      ? [
          {
            type: 'entity.systemDataSet' as const,
            entityId: 'ally_1',
            key: 'attitude',
            value: 'friendly',
          },
        ]
      : []),
    ...extra,
  ];
  const state = applyEvents(createInitialState({ seed: 1 }), events);
  return encounter ? inTurn(state, 0) : state;
}

const set = (entityId: string, key: string, value: JsonValue): CoreEvent => ({
  type: 'entity.systemDataSet',
  entityId,
  key,
  value,
});
const conditions = (id: string) =>
  set(id, 'conditions', { ids: [id === 'hero' ? 'poisoned' : 'prone'], exhaustion: 0 });

function attack(state: GameState, weapon: string, dice: number[]) {
  return resolveAttack(
    state,
    {
      actorId: 'hero',
      action: { actionId: `weapon:${weapon}`, label: weapon },
      target: { entityId: 'goblin_1', label: 'Goblin' },
      targets: [{ entityId: 'goblin_1', label: 'Goblin' }],
    } as never,
    createScriptedRng(dice),
    catalog,
  );
}
const texts = (r: ReturnType<typeof attack>) => r.facts.map((f) => f.text);

describe('Sneak Attack dice', () => {
  it('scales 1d6 per two Rogue levels, capped at 10d6', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 19, 20].map(sneakAttackDice)).toEqual([
      0, 1, 1, 2, 2, 3, 3, 10, 10,
    ]);
  });
});

describe('Sneak Attack', () => {
  it('does nothing without advantage or an ally', () => {
    expect(texts(attack(scene(), 'dagger', [15, 2, 4]))).not.toContainEqual(
      expect.stringContaining('Sneak'),
    );
  });

  it('applies with advantage (prone target, melee), once per turn', () => {
    const state = scene([conditions('goblin_1')]);
    const first = attack(state, 'dagger', [15, 10, 2, 4]);
    expect(texts(first)).toContain('Sneak Attack +4 (1d6)');
    expect(texts(first)).toContain('9 piercing');
    const after = applyEvents(state, first.events);
    const second = attack(after, 'dagger', [15, 10, 2, 4]);
    expect(texts(second)).not.toContainEqual(expect.stringContaining('Sneak'));
  });

  it('is available again on the next turn', () => {
    const state = scene([conditions('goblin_1')]);
    const after = applyEvents(state, attack(state, 'dagger', [15, 10, 2, 4]).events);
    expect(texts(attack(inTurn(after, 2), 'dagger', [15, 10, 2, 4]))).toContain(
      'Sneak Attack +4 (1d6)',
    );
  });

  it('applies with an adjacent conscious ally and no disadvantage', () => {
    expect(texts(attack(scene([], true), 'dagger', [15, 2, 4]))).toContain('Sneak Attack +4 (1d6)');
  });

  it('fails with disadvantage even beside an ally', () => {
    const state = scene([conditions('hero')], true);
    expect(texts(attack(state, 'dagger', [15, 3, 2, 4]))).not.toContainEqual(
      expect.stringContaining('Sneak'),
    );
  });

  it('fails when advantage and disadvantage cancel', () => {
    const state = scene([conditions('hero'), conditions('goblin_1')], true);
    expect(texts(attack(state, 'dagger', [15, 2, 4]))).not.toContainEqual(
      expect.stringContaining('Sneak'),
    );
  });

  it('ignores an incapacitated ally', () => {
    const state = scene(
      [set('ally_1', 'conditions', { ids: ['incapacitated'], exhaustion: 0 })],
      true,
    );
    expect(texts(attack(state, 'dagger', [15, 2, 4]))).not.toContainEqual(
      expect.stringContaining('Sneak'),
    );
  });

  it('needs a finesse or ranged weapon', () => {
    const state = scene([conditions('goblin_1')]);
    expect(texts(attack(state, 'greatsword', [15, 10, 3, 3, 4]))).not.toContainEqual(
      expect.stringContaining('Sneak'),
    );
    expect(texts(attack(scene([], true), 'shortbow', [15, 2, 4]))).toContain(
      'Sneak Attack +4 (1d6)',
    );
  });

  it('doubles the dice on a critical hit', () => {
    const result = attack(scene([], true), 'dagger', [20, 1, 1, 3, 4]);
    expect(texts(result)).toContain('Sneak Attack +7 (1d6)');
  });
});
