import {
  createInitialState,
  type Entity,
  type GameState,
  type JsonValue,
} from '@iron-scribe/engine-core';
import { describe, expect, it } from 'vitest';

import { loadCatalog } from '../catalog/catalog.js';
import { monsterToEntity } from '../catalog/spawn.js';
import { characterToEntity } from './character.js';
import { addEffect } from './effects.js';
import { buildMenu } from './menu.js';
import { sampleCharacter, sorcererSheet } from './testing/sample.js';
import { buildCombatView, buildDndUiView, buildSceneEntities } from './ui-view.js';

const catalog = loadCatalog();

function makeState(
  entities: readonly Entity[],
  system: Readonly<Record<string, JsonValue>> = {},
): GameState {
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
      { name: 'Aria' },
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
    const state = { ...base, system: effects !== undefined ? { effects } : {} };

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
    const hero = characterToEntity(sorcererSheet({ sorcererLevel: 1 }), 'hero', { name: 'Aria' });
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

describe('buildDndUiView', () => {
  it('projects a Rogue sheet with all 6 saves, 18 skills, null spellcasting, and empty features', () => {
    const rogue = characterToEntity(
      sampleCharacter({
        rogueLevel: 1,
        abilities: { str: 10, dex: 16, con: 12, int: 14, wis: 10, cha: 8 },
        saveProficiencies: ['dex', 'int'],
        skillProficiencies: [
          { skill: 'stealth', expertise: true },
          { skill: 'perception', expertise: false },
        ],
        weapons: ['dagger', 'shortbow'],
        armor: 'leather-armor',
        hpMax: 9,
      }),
      'hero',
      { name: 'Lyra' },
    );
    const state = makeState([rogue]);
    const view = buildDndUiView(state, 'hero', catalog);

    expect(view.sheet).not.toBeNull();
    expect(view.sheet?.level).toBe(1);
    expect(view.sheet?.hitDie).toBe(8);
    expect(view.sheet?.hitDiceRemaining).toBe(1);
    expect(view.sheet?.hitDiceMax).toBe(1);
    expect(view.sheet?.hp).toEqual({ current: 9, max: 9 });
    expect(view.sheet?.ac).toBe(14);
    expect(view.sheet?.proficiencyBonus).toBe(2);
    expect(view.sheet?.saves).toHaveLength(6);
    expect(view.sheet?.saves.find((s) => s.id === 'dex')).toMatchObject({
      bonus: 5,
      proficient: true,
    });
    expect(view.sheet?.saves.find((s) => s.id === 'str')).toMatchObject({
      bonus: 0,
      proficient: false,
    });
    expect(view.sheet?.skills).toHaveLength(18);
    expect(view.sheet?.skills.find((s) => s.id === 'stealth')).toMatchObject({
      bonus: 7,
      proficient: true,
      expertise: true,
    });
    expect(view.sheet?.skills.find((s) => s.id === 'perception')).toMatchObject({
      bonus: 2,
      proficient: true,
      expertise: false,
    });
    expect(view.sheet?.weapons).toEqual(['dagger', 'shortbow']);
    expect(view.sheet?.armor).toBe('leather-armor');
    expect(view.sheet?.shield).toBe(false);
    expect(view.sheet?.spellcasting).toBeNull();
    expect(view.sheet?.features).toEqual([]);
  });

  it('projects Sorcerer before/after Innate Sorcery, exhausted resources, and rest recovery', () => {
    const hero = characterToEntity(sorcererSheet({ sorcererLevel: 1, hitDie: 6 }), 'hero', {
      name: 'Kael',
    });
    const beforeState = makeState([hero]);
    const beforeView = buildDndUiView(beforeState, 'hero', catalog);
    expect(beforeView.sheet?.hitDie).toBe(6);
    expect(beforeView.sheet?.spellcasting).toMatchObject({
      ability: 'cha',
      attackBonus: 5,
      saveDc: 13,
      slots: [{ level: 1, remaining: 2, max: 2 }],
    });
    expect(beforeView.sheet?.spellcasting?.cantrips.map((c) => c.name)).toContain('Fire Bolt');
    expect(beforeView.sheet?.features).toEqual([
      { id: 'feature:innate-sorcery', label: 'Innate Sorcery', remaining: 2, max: 2 },
    ]);

    // Activate Innate Sorcery + spend 1 slot + spend 1 hit die
    const innate = addEffect(beforeState, {
      kind: 'innate-sorcery',
      label: 'Innate Sorcery',
      sourceId: 'hero',
      targetIds: ['hero'],
      concentration: false,
      expires: { on: 'startOfTurn', actorId: 'hero', rounds: 10 },
      clearsOnEncounterEnd: false,
      clearsOnIncapacitated: false,
      clearsOnRest: true,
    });
    const effects = innate.events.find((e) => e.type === 'state.systemDataSet')?.value;
    const spentHero: Entity = {
      ...hero,
      hp: { current: 4, max: 8 },
      system: {
        ...hero.system,
        hitDiceUsed: 1,
        spellSlotsUsed: { '1': 1 },
        usage: { expended: [], counts: { 'feature:innate-sorcery': 1 } },
      },
    };
    const activeState = makeState([spentHero], effects !== undefined ? { effects } : {});
    const activeView = buildDndUiView(activeState, 'hero', catalog);

    expect(activeView.sheet?.spellcasting?.saveDc).toBe(14);
    expect(activeView.sheet?.spellcasting?.slots).toEqual([{ level: 1, remaining: 1, max: 2 }]);
    expect(activeView.sheet?.hitDiceRemaining).toBe(0);
    // Remaining uses shown even when Innate Sorcery is already active (not on menu).
    expect(activeView.sheet?.features).toEqual([
      { id: 'feature:innate-sorcery', label: 'Innate Sorcery', remaining: 1, max: 2 },
    ]);
    expect(
      buildMenu(activeState, 'hero', catalog).actions.some(
        (a) => a.actionId === 'feature:innate-sorcery',
      ),
    ).toBe(false);

    // Pure read: two reads equal and state/RNG untouched.
    const rngBefore = activeState.rng;
    expect(buildDndUiView(activeState, 'hero', catalog)).toEqual(activeView);
    expect(activeState.rng).toEqual(rngBefore);
  });

  it('projects stable, dying, dead, and monster actors and matches menu turnBudget', () => {
    const hero = characterToEntity(sorcererSheet({ sorcererLevel: 1 }), 'hero', { name: 'Kael' });
    const foe = makeMonster('gob_1', 'Goblin', 'hostile');

    // Stable 0 HP out of combat -> can rest
    const stableHero: Entity = {
      ...hero,
      hp: { current: 0, max: 8 },
      system: {
        ...hero.system,
        conditions: { ids: ['unconscious'], exhaustion: 0 },
        deathSaves: { successes: 3, failures: 0, stable: true, dead: false },
      },
    };
    const stableView = buildDndUiView(makeState([stableHero]), 'hero', catalog);
    expect(stableView.canShortRest).toBe(true);
    expect(stableView.canLongRest).toBe(true);
    expect(stableView.combat.phase).toBe('none');

    // Dying hero in combat -> cannot rest, turnBudget is null
    const dyingHero: Entity = {
      ...hero,
      hp: { current: 0, max: 8 },
      system: {
        ...hero.system,
        conditions: { ids: ['unconscious'], exhaustion: 0 },
        deathSaves: { successes: 1, failures: 1, stable: false, dead: false },
      },
    };
    const encounter = {
      round: 1,
      turnIndex: 0,
      acted: [],
      order: [
        { entityId: 'hero', groupKey: 'hero', initiative: 15, dexScore: 14, isPlayer: true },
        { entityId: 'gob_1', groupKey: 'goblin', initiative: 10, dexScore: 14, isPlayer: false },
      ],
    };
    const dyingState = makeState([dyingHero, foe], { encounter });
    const dyingView = buildDndUiView(dyingState, 'hero', catalog);
    expect(dyingView.canShortRest).toBe(false);
    expect(dyingView.canLongRest).toBe(false);
    expect(dyingView.combat.phase).toBe('dying');
    expect(dyingView.combat.turnBudget).toBeNull();
    expect(dyingView.combat.turnBudget).toBe(
      buildMenu(dyingState, 'hero', catalog).turnBudget ?? null,
    );

    // Dead hero -> cannot rest, phase is dead
    const deadHero: Entity = {
      ...hero,
      hp: { current: 0, max: 8 },
      system: {
        ...hero.system,
        conditions: { ids: ['unconscious'], exhaustion: 0 },
        deathSaves: { successes: 0, failures: 3, stable: false, dead: true },
      },
    };
    const deadView = buildDndUiView(makeState([deadHero, foe], { encounter }), 'hero', catalog);
    expect(deadView.canShortRest).toBe(false);
    expect(deadView.canLongRest).toBe(false);
    expect(deadView.combat.phase).toBe('dead');

    // Monster actor -> sheet is null
    const monsterView = buildDndUiView(makeState([hero, foe]), 'gob_1', catalog);
    expect(monsterView.sheet).toBeNull();
  });
});
