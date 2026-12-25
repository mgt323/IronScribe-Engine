import { createInitialState, type Entity, type GameState } from '@iron-scribe/engine-core';
import { describe, expect, it } from 'vitest';

import { loadCatalog } from '../catalog/catalog.js';
import { monsterToEntity } from '../catalog/spawn.js';
import { characterToEntity } from './character.js';
import { addEffect } from './effects.js';
import { sorcererSheet } from './testing/sample.js';
import { buildCombatView, buildSceneEntities } from './ui-view.js';

const catalog = loadCatalog();

function makeState(entities: readonly Entity[], system: Record<string, unknown> = {}): GameState {
  const base = createInitialState({ seed: 'ui-view' });
  return {
    ...base,
    entities: Object.fromEntries(entities.map((entity) => [entity.id, entity])),
    spawnOrder: entities.map((entity) => entity.id),
    system,
  };
}

function makeMonster(
  id: string,
  name: string,
  attitude: string,
  overrides: Partial<Entity> = {},
): Entity {
  const template = catalog.monsters.get('goblin-warrior') ?? catalog.monsters.list()[0];
  if (!template) throw new Error('catalog missing monster');
  const base = monsterToEntity(template, id, { name });
  return {
    ...base,
    ...overrides,
    system: { ...base.system, attitude, ...(overrides.system ?? {}) },
  };
}

describe('buildSceneEntities and buildCombatView', () => {
  it('projects engaged and nearby entities in spawn order, omits gone, and separates Bless source vs target', () => {
    const hero = characterToEntity(
      sorcererSheet({
        sorcererLevel: 1,
        preparedSpells: ['bless'],
      }),
      'hero',
      'Aria',
    );
    const ally = makeMonster('ally_1', 'Scout', 'friendly');
    const nearbyFoe = makeMonster('wolf_1', 'Wolf', 'hostile', { proximity: 'nearby' });
    const goneFoe = makeMonster('rat_1', 'Rat', 'hostile', { proximity: 'gone' });

    const base = makeState([hero, ally, nearbyFoe, goneFoe]);
    const blessed = addEffect(base, {
      kind: 'bless',
      label: 'Bless',
      sourceId: 'hero',
      targetIds: ['ally_1'],
      concentration: true,
      expires: { on: 'startOfTurn', actorId: 'hero', rounds: 10 },
      clearsOnEncounterEnd: false,
      clearsOnIncapacitated: true,
      clearsOnRest: true,
    });
    const effects = blessed.events.find((e) => e.type === 'state.systemDataSet')?.value;
    const state = { ...base, system: { effects } };

    const scene = buildSceneEntities(state, catalog);
    expect(scene.engaged.map((e) => e.id)).toEqual(['hero', 'ally_1']);
    expect(scene.nearby.map((e) => e.id)).toEqual(['wolf_1']);
    expect(scene.engaged[0]?.attitude).toBeNull();
    expect(scene.engaged[1]?.attitude).toBe('friendly');
    expect(scene.nearby[0]?.attitude).toBe('hostile');

    // Hero concentrates on Bless, but is not a target of Bless.
    expect(scene.engaged[0]?.effects).toEqual([]);
    expect(scene.engaged[0]?.concentratingOn).toEqual({
      id: 'eff:bless:hero:1',
      label: 'Bless',
    });

    // Ally has Bless effect, not concentrating.
    expect(scene.engaged[1]?.effects).toEqual([
      { id: 'eff:bless:hero:1', kind: 'bless', label: 'Bless', roundsRemaining: 10 },
    ]);
    expect(scene.engaged[1]?.concentratingOn).toBeNull();

    // Outside combat: no encounter, rest allowed.
    const combat = buildCombatView(state, 'hero', catalog);
    expect(combat.combat).toEqual({
      active: false,
      round: 0,
      phase: 'none',
      currentActorId: null,
      turnBudget: null,
    });
    expect(combat.canShortRest).toBe(true);
    expect(combat.canLongRest).toBe(true);
  });

  it('projects downed/dead actors, another actor turn, and both partial budgets', () => {
    const hero = characterToEntity(sorcererSheet({ sorcererLevel: 1 }), 'hero', 'Aria');
    const foe = makeMonster('gob_1', 'Goblin', 'hostile');
    const downedAlly = makeMonster('ally_down', 'Fallen Guard', 'friendly', {
      hp: { current: 0, max: 10 },
      system: {
        conditions: { ids: ['unconscious'], exhaustion: 1 },
        deathSaves: { successes: 1, failures: 2, stable: false, dead: false },
      },
    });
    const deadFoe = makeMonster('gob_dead', 'Dead Goblin', 'hostile', {
      hp: { current: 0, max: 7 },
      system: {
        conditions: { ids: ['unconscious'], exhaustion: 0 },
        deathSaves: { successes: 0, failures: 3, stable: false, dead: true },
      },
    });

    const encounterBase = {
      round: 2,
      turnIndex: 0,
      acted: [],
      order: [
        { entityId: 'hero', groupKey: 'hero', initiative: 18, dexScore: 14, isPlayer: true },
        { entityId: 'gob_1', groupKey: 'goblin', initiative: 12, dexScore: 14, isPlayer: false },
      ],
    };

    // Action used -> Bonus Action still available (Innate Sorcery)
    const actionUsedState = makeState([hero, foe, downedAlly, deadFoe], {
      encounter: { ...encounterBase, turnActionUsed: true },
    });
    const scene = buildSceneEntities(actionUsedState, catalog);
    expect(scene.engaged.find((e) => e.id === 'ally_down')).toMatchObject({
      conditions: ['unconscious'],
      exhaustion: 1,
      deathSaves: { successes: 1, failures: 2, stable: false, dead: false },
    });
    expect(scene.engaged.find((e) => e.id === 'gob_dead')).toMatchObject({
      deathSaves: { successes: 0, failures: 3, stable: false, dead: true },
    });

    const actionUsedCombat = buildCombatView(actionUsedState, 'hero', catalog);
    expect(actionUsedCombat.combat).toEqual({
      active: true,
      round: 2,
      phase: 'active',
      currentActorId: 'hero',
      turnBudget: { action: false, bonus: true, canEndTurn: true },
    });
    expect(actionUsedCombat.canShortRest).toBe(false);
    expect(actionUsedCombat.canLongRest).toBe(false);

    // Bonus Action used -> Action still available
    const bonusUsedState = makeState([hero, foe], {
      encounter: { ...encounterBase, turnBonusUsed: true },
    });
    const bonusUsedCombat = buildCombatView(bonusUsedState, 'hero', catalog);
    expect(bonusUsedCombat.combat.turnBudget).toEqual({
      action: true,
      bonus: false,
      canEndTurn: true,
    });

    // Another actor's turn -> turnBudget is null
    const foeTurnState = makeState([hero, foe], {
      encounter: { ...encounterBase, turnIndex: 1 },
    });
    const foeTurnCombat = buildCombatView(foeTurnState, 'hero', catalog);
    expect(foeTurnCombat.combat).toEqual({
      active: true,
      round: 2,
      phase: 'active',
      currentActorId: 'gob_1',
      turnBudget: null,
    });
  });
});
