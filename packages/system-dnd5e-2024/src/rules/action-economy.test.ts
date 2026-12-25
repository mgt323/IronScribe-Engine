import { createScriptedRng } from '@iron-scribe/dice';
import {
  applyEvents,
  createEngine,
  createInitialState,
  EngineError,
  replay,
  type Entity,
  type GameState,
} from '@iron-scribe/engine-core';
import { describe, expect, it } from 'vitest';

import { loadCatalog } from '../catalog/catalog.js';
import { monsterToEntity } from '../catalog/spawn.js';
import { characterToEntity } from './character.js';
import { readEncounter } from './combat.js';
import { FRESH_DEATH_SAVES } from './death-saves.js';
import { addEffect, hasEffect } from './effects.js';
import { runDndProcedure } from './procedures.js';
import { attackOnce } from './resolve-attack.js';
import { resolveSaveEffect } from './resolve-save.js';
import { createDnd5eSystem } from './system.js';
import { clericSheet, sampleCharacter } from './testing/sample.js';

const catalog = loadCatalog();
const system = createDnd5eSystem({ catalog });
const goblin = catalog.monsters.get('goblin-warrior');
const ogreTemplate = catalog.monsters.get('ogre');
if (!goblin) throw new Error('missing goblin');
if (!ogreTemplate) throw new Error('missing ogre');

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

const ogre = (id: string): Entity => {
  const base = monsterToEntity(ogreTemplate, id);
  return { ...base, system: { ...base.system, attitude: 'hostile' } };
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

function fight(entities: Entity[], extra: Record<string, unknown> = {}): GameState {
  return scene(entities, {
    round: 1,
    turnIndex: 0,
    acted: [],
    order: entities.map((entity) => ({ entityId: entity.id, total: 10 })),
    ...extra,
  });
}

function perform(engine: ReturnType<typeof createEngine>, actionId: string, targetId?: string) {
  const menu = engine.menu('hero');
  const action = menu.actions.find((entry) => entry.actionId === actionId);
  if (!action) throw new Error(`not on the menu: ${actionId}`);
  const target = targetId ? menu.targets.find((entry) => entry.entityId === targetId) : undefined;
  if (action.needsTarget && !target) throw new Error(`not a target: ${targetId ?? ''}`);
  return engine.perform({
    actorId: 'hero',
    actionAlias: action.alias,
    targetAlias: action.needsTarget ? (target?.alias ?? null) : null,
  });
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

describe('action economy spending (8B.03)', () => {
  it('marks Action even on a miss, and leaves the input encounter untouched', () => {
    const state = fight([healer(10), gob('goblin_1')]);
    const before = readEncounter(state);
    const menu = system.availableActions(state, 'hero');
    const action = menu.actions.find((entry) => entry.actionId === 'weapon:dagger');
    const target = menu.targets[0];
    if (!action || !target) throw new Error('missing menu');
    const resolution = system.resolve(
      state,
      { actorId: 'hero', action, target, targets: [target] },
      createScriptedRng([1, 1]),
    );
    expect(readEncounter(state)).toEqual(before);
    const next = applyEvents(state, resolution.events, system);
    expect(readEncounter(next)).toMatchObject({
      round: 1,
      turnIndex: 0,
      acted: [],
      turnActionUsed: true,
    });
    expect(readEncounter(next)?.turnBonusUsed).toBeUndefined();
    expect(readEncounter(next)?.turnSpellSlotUsed).toBeUndefined();
  });

  it('records a slot spell and leaves a cantrip without turnSpellSlotUsed', () => {
    const slotEngine = createEngine({
      system,
      initialState: fight([healer(4), gob('goblin_1')]),
    });
    perform(slotEngine, 'spell:healing-word', 'goblin_1');
    expect(readEncounter(slotEngine.state)).toMatchObject({
      turnBonusUsed: true,
      turnSpellSlotUsed: true,
    });
    expect(readEncounter(slotEngine.state)?.turnActionUsed).toBeUndefined();

    const cantripEngine = createEngine({
      system,
      initialState: fight([healer(10), gob('goblin_1')]),
    });
    perform(cantripEngine, 'spell:fire-bolt', 'goblin_1');
    expect(readEncounter(cantripEngine.state)?.turnActionUsed).toBe(true);
    expect(readEncounter(cantripEngine.state)?.turnSpellSlotUsed).toBeUndefined();
  });

  it('accumulates Action, Bonus, and slot flags across two steps', () => {
    const engine = createEngine({
      system,
      initialState: fight([healer(4), gob('goblin_1')]),
    });
    perform(engine, 'spell:healing-word:self');
    perform(engine, 'weapon:dagger', 'goblin_1');
    expect(readEncounter(engine.state)).toMatchObject({
      turnActionUsed: true,
      turnBonusUsed: true,
      turnSpellSlotUsed: true,
      round: 1,
      turnIndex: 0,
    });
  });

  it('does not mark flags for out-of-combat or off-turn resolution', () => {
    const open = scene([healer(10), gob('goblin_1')]);
    const openEngine = createEngine({ system, initialState: open });
    perform(openEngine, 'weapon:dagger', 'goblin_1');
    expect(readEncounter(openEngine.state)).toBeNull();

    const offTurn = fight([healer(10), gob('goblin_1')], { turnIndex: 1 });
    const offEngine = createEngine({ system, initialState: offTurn });
    perform(offEngine, 'weapon:dagger', 'goblin_1');
    expect(readEncounter(offEngine.state)).toEqual(readEncounter(offTurn));
  });

  it('a free cost spends neither Action nor Bonus', () => {
    const state = fight([healer(10), gob('goblin_1')]);
    const menu = system.availableActions(state, 'hero');
    const action = menu.actions.find((entry) => entry.actionId === 'weapon:dagger');
    const target = menu.targets[0];
    if (!action || !target) throw new Error('missing menu');
    const resolution = system.resolve(
      state,
      {
        actorId: 'hero',
        action: { ...action, cost: 'free' },
        target,
        targets: [target],
      },
      createScriptedRng([15, 2]),
    );
    const next = applyEvents(state, resolution.events, system);
    expect(readEncounter(next)?.turnActionUsed).toBeUndefined();
    expect(readEncounter(next)?.turnBonusUsed).toBeUndefined();
  });

  it('replays spending including RNG', () => {
    const initial = fight([healer(4), gob('goblin_1')]);
    const engine = createEngine({ system, initialState: initial });
    perform(engine, 'spell:healing-word:self');
    expect(replay(initial, engine.commits, system)).toEqual(engine.state);
  });
});

describe('action economy remaining budget (8B.04)', () => {
  const rogue = (): Entity =>
    characterToEntity(sampleCharacter({ rogueLevel: 1 }), 'hero', { name: 'Rogue' });

  it('Healing Word leaves Action options and hides remaining slot spells', () => {
    const engine = createEngine({
      system,
      initialState: fight([healer(4), ogre('ogre_1')]),
    });
    perform(engine, 'spell:healing-word:self');
    const menu = engine.menu('hero');
    expect(menu.actions.map((action) => action.actionId)).toEqual([
      'weapon:dagger',
      'spell:fire-bolt',
      'combat:dodge',
      'combat:end-turn',
    ]);
    expect(menu.turnBudget).toEqual({ action: true, bonus: false, canEndTurn: true });
  });

  it('Fire Bolt first leaves Healing Word', () => {
    const engine = createEngine({
      system,
      initialState: fight([healer(4), ogre('ogre_1')]),
    });
    perform(engine, 'spell:fire-bolt', 'ogre_1');
    const menu = engine.menu('hero');
    expect(menu.actions.map((action) => action.actionId)).toEqual([
      'spell:healing-word:self',
      'spell:healing-word',
      'combat:end-turn',
    ]);
    expect(menu.turnBudget).toEqual({ action: false, bonus: true, canEndTurn: true });
  });

  it('Magic Missile first blocks Healing Word even with a slot left', () => {
    const engine = createEngine({
      system,
      initialState: fight([healer(4), ogre('ogre_1')]),
    });
    perform(engine, 'spell:magic-missile', 'ogre_1');
    const menu = engine.menu('hero');
    expect(menu.actions.map((action) => action.actionId)).toEqual(['combat:end-turn']);
    expect(menu.turnBudget).toEqual({ action: false, bonus: false, canEndTurn: true });
  });

  it('a Rogue never has a usable Bonus Action', () => {
    const menu = menuOf(fight([rogue(), gob('goblin_1')]));
    expect(menu.actions.map((action) => action.actionId)).toEqual([
      'weapon:dagger',
      'combat:dodge',
      'combat:end-turn',
    ]);
    expect(menu.turnBudget).toEqual({ action: true, bonus: false, canEndTurn: true });
  });

  it('does not count a targeted attack with no legal target, but keeps Dodge as an Action', () => {
    const engine = createEngine({
      system,
      initialState: fight([rogue(), downedAlly('goblin_1')]),
    });
    const menu = engine.menu('hero');
    expect(menu.targets).toEqual([]);
    expect(menu.actions.map((action) => action.actionId)).toEqual([
      'combat:dodge',
      'combat:end-turn',
    ]);
    expect(menu.turnBudget).toEqual({ action: true, bonus: false, canEndTurn: true });
    perform(engine, 'combat:dodge');
    expect(engine.menu('hero').actions.map((action) => action.actionId)).toEqual([
      'combat:end-turn',
    ]);
    expect(system.turnEnd?.(engine.state, 'hero')).toEqual({ kind: 'advanceTurn' });
  });

  it('omits the budget on NPC, off-turn, out-of-combat, and incapacitated menus', () => {
    const combat = fight([healer(4), gob('goblin_1')]);
    expect(menuOf(combat, 'goblin_1').turnBudget).toBeUndefined();
    expect(
      menuOf(fight([healer(4), gob('goblin_1')], { turnIndex: 1 })).turnBudget,
    ).toBeUndefined();
    expect(menuOf(scene([healer(4), gob('goblin_1')])).turnBudget).toBeUndefined();

    const stunned = healer(4);
    const down = {
      ...stunned,
      system: { ...stunned.system, conditions: { ids: ['incapacitated'], exhaustion: 0 } },
    };
    const menu = menuOf(fight([down, gob('goblin_1')]));
    expect(menu.actions).toEqual([]);
    expect(menu.turnBudget).toBeUndefined();
  });

  it('an unavailable heal does not keep a downed ally on the target list', () => {
    const engine = createEngine({
      system,
      initialState: fight([healer(10), downedAlly(), ogre('ogre_1')]),
    });
    expect(engine.menu('hero').targets.map((target) => target.entityId)).toEqual([
      'ally',
      'ogre_1',
    ]);
    perform(engine, 'spell:magic-missile', 'ogre_1');
    const menu = engine.menu('hero');
    expect(menu.targets.map((target) => target.entityId)).toEqual(['ogre_1']);
    expect(menu.actions.map((action) => action.actionId)).toEqual(['combat:end-turn']);
  });
});

describe('End Turn (8B.05)', () => {
  it('offers End Turn last on a fresh and a partially spent turn', () => {
    const fresh = menuOf(fight([healer(4), ogre('ogre_1')]));
    expect(fresh.actions.at(-1)).toMatchObject({
      actionId: 'combat:end-turn',
      label: 'End Turn',
      needsTarget: false,
      cost: 'endTurn',
    });
    expect(fresh.turnBudget?.canEndTurn).toBe(true);
    expect(fresh.actions.map((action) => action.alias)).toEqual(
      fresh.actions.map((_, index) => `A${String(index + 1)}`),
    );

    const engine = createEngine({
      system,
      initialState: fight([healer(4), ogre('ogre_1')]),
    });
    perform(engine, 'spell:healing-word:self');
    const partial = engine.menu('hero');
    expect(partial.actions.at(-1)?.actionId).toBe('combat:end-turn');
    expect(partial.actions.at(-1)?.alias).toBe(`A${String(partial.actions.length)}`);
    expect(partial.turnBudget?.canEndTurn).toBe(true);
  });

  it('accepts a null target, rejects a supplied target, and draws no RNG', () => {
    const engine = createEngine({
      system,
      initialState: fight([healer(4), ogre('ogre_1')]),
    });
    const end = engine.menu('hero').actions.find((action) => action.actionId === 'combat:end-turn');
    if (!end) throw new Error('missing End Turn');
    const before = engine.state;
    expect(() =>
      engine.perform({ actorId: 'hero', actionAlias: end.alias, targetAlias: 'T1' }),
    ).toThrow(EngineError);
    expect(engine.state).toEqual(before);

    const commit = engine.perform({
      actorId: 'hero',
      actionAlias: end.alias,
      targetAlias: null,
    });
    expect(commit.facts).toEqual([{ key: 'turn', text: 'Healer ends their turn' }]);
    expect(commit.events.some((event) => event.type === 'rng.advanced')).toBe(false);
    expect(engine.state.rng).toBe(before.rng);
    expect(readEncounter(engine.state)).toMatchObject({ turnEnded: true, turnIndex: 0 });
    expect(engine.menu('hero')).toEqual({
      actions: [],
      targets: engine.menu('hero').targets,
    });
    expect(engine.menu('hero').turnBudget).toBeUndefined();
  });

  it('preserves spent flags when ending the turn', () => {
    const engine = createEngine({
      system,
      initialState: fight([healer(4), ogre('ogre_1')]),
    });
    perform(engine, 'spell:healing-word:self');
    perform(engine, 'combat:end-turn');
    expect(readEncounter(engine.state)).toMatchObject({
      turnBonusUsed: true,
      turnSpellSlotUsed: true,
      turnEnded: true,
    });
  });

  it('never offers End Turn to an NPC or an incapacitated character', () => {
    expect(
      menuOf(fight([healer(4), gob('goblin_1')]), 'goblin_1').actions.some(
        (action) => action.actionId === 'combat:end-turn',
      ),
    ).toBe(false);
    const stunned = healer(4);
    const down = {
      ...stunned,
      system: { ...stunned.system, conditions: { ids: ['incapacitated'], exhaustion: 0 } },
    };
    expect(menuOf(fight([down, gob('goblin_1')])).actions).toEqual([]);
  });
});

describe('turn continuation (8B.06)', () => {
  const rogue = (): Entity =>
    characterToEntity(sampleCharacter({ rogueLevel: 1 }), 'hero', { name: 'Rogue' });

  it('keeps the turn open after Healing Word or Fire Bolt, then ends after the other', () => {
    const bonusFirst = createEngine({
      system,
      initialState: fight([healer(4), ogre('ogre_1')]),
    });
    perform(bonusFirst, 'spell:healing-word:self');
    expect(system.turnEnd?.(bonusFirst.state, 'hero')).toBeNull();
    perform(bonusFirst, 'spell:fire-bolt', 'ogre_1');
    expect(system.turnEnd?.(bonusFirst.state, 'hero')).toEqual({ kind: 'advanceTurn' });

    const actionFirst = createEngine({
      system,
      initialState: fight([healer(4), ogre('ogre_1')]),
    });
    perform(actionFirst, 'spell:fire-bolt', 'ogre_1');
    expect(system.turnEnd?.(actionFirst.state, 'hero')).toBeNull();
    perform(actionFirst, 'spell:healing-word:self');
    expect(system.turnEnd?.(actionFirst.state, 'hero')).toEqual({ kind: 'advanceTurn' });
  });

  it('auto-ends after one slot spell, a spent Rogue Action, or an explicit end with moves left', () => {
    const slotted = createEngine({
      system,
      initialState: fight([healer(4), ogre('ogre_1')]),
    });
    perform(slotted, 'spell:magic-missile', 'ogre_1');
    expect(system.turnEnd?.(slotted.state, 'hero')).toEqual({ kind: 'advanceTurn' });

    const spent = createEngine({
      system,
      initialState: fight([rogue(), ogre('ogre_1')]),
    });
    perform(spent, 'weapon:dagger', 'ogre_1');
    expect(system.turnEnd?.(spent.state, 'hero')).toEqual({ kind: 'advanceTurn' });

    const ended = createEngine({
      system,
      initialState: fight([healer(4), ogre('ogre_1')]),
    });
    perform(ended, 'combat:end-turn');
    expect(system.turnEnd?.(ended.state, 'hero')).toEqual({ kind: 'advanceTurn' });
  });

  it('still ends an NPC turn in one step', () => {
    const state = fight([healer(10), gob('goblin_1')], { turnIndex: 1 });
    expect(system.turnEnd?.(state, 'goblin_1')).toEqual({ kind: 'advanceTurn' });
    expect(system.nextCombatStep?.(fight([healer(10), gob('goblin_1')]), 'hero')).toBeNull();
  });
});

describe('heal targets match usable spells this turn (8C.07)', () => {
  it('hides downed allies when the only heal costs a spent Bonus Action', () => {
    const ally: Entity = {
      ...characterToEntity(sampleCharacter(), 'ally', { name: 'Ally' }),
      hp: { current: 0, max: 10 },
      system: {
        ...characterToEntity(sampleCharacter(), 'ally', { name: 'Ally' }).system,
        conditions: { ids: ['unconscious'], exhaustion: 0 },
        deathSaves: { successes: 0, failures: 0, stable: false, dead: false },
      },
    };
    const bonusOnly = characterToEntity(
      sampleCharacter({
        hpMax: 10,
        spellcastingAbility: 'cha',
        cantrips: ['fire-bolt'],
        preparedSpells: ['healing-word'],
        spellSlots: { '1': 2 },
      }),
      'hero',
      { name: 'Hero' },
    );
    const state = fight([bonusOnly, ally, gob('goblin_1')], { turnBonusUsed: true });
    const menu = system.availableActions(state, 'hero');
    expect(menu.targets.map((t) => t.entityId)).toEqual(['goblin_1']);
  });

  it('keeps downed allies when an Action heal is still usable, and hides them when Action is spent', () => {
    const ally: Entity = {
      ...characterToEntity(sampleCharacter(), 'ally', { name: 'Ally' }),
      hp: { current: 0, max: 10 },
      system: {
        ...characterToEntity(sampleCharacter(), 'ally', { name: 'Ally' }).system,
        conditions: { ids: ['unconscious'], exhaustion: 0 },
        deathSaves: { successes: 0, failures: 0, stable: false, dead: false },
      },
    };
    const both = characterToEntity(
      sampleCharacter({
        hpMax: 10,
        spellcastingAbility: 'cha',
        cantrips: ['fire-bolt'],
        preparedSpells: ['healing-word', 'cure-wounds'],
        spellSlots: { '1': 2 },
      }),
      'hero',
      { name: 'Hero' },
    );
    // Bonus spent, Action cure-wounds still available -> ally stays
    const actionAvailable = fight([both, ally, gob('goblin_1')], { turnBonusUsed: true });
    expect(system.availableActions(actionAvailable, 'hero').targets.map((t) => t.entityId)).toEqual(
      ['ally', 'goblin_1'],
    );

    // Action spent, only Action cure-wounds -> ally disappears
    const actionOnly = characterToEntity(
      sampleCharacter({
        hpMax: 10,
        spellcastingAbility: 'cha',
        cantrips: ['fire-bolt'],
        preparedSpells: ['cure-wounds'],
        spellSlots: { '1': 2 },
      }),
      'hero',
      { name: 'Hero' },
    );
    const actionSpent = fight([actionOnly, ally, gob('goblin_1')], { turnActionUsed: true });
    expect(system.availableActions(actionSpent, 'hero').targets.map((t) => t.entityId)).toEqual([
      'goblin_1',
    ]);
  });
});

describe('Dodge action (8C.08)', () => {
  const dodgeOn = (state: ReturnType<typeof fight>, actorId: string) =>
    applyEvents(
      state,
      addEffect(state, {
        kind: 'dodge',
        label: 'Dodge',
        sourceId: actorId,
        targetIds: [actorId],
        concentration: false,
        expires: { on: 'startOfTurn', actorId, rounds: 1 },
        clearsOnEncounterEnd: true,
        clearsOnIncapacitated: true,
        clearsOnRest: true,
      }).events,
    );

  it('is omitted off-turn and resolves on-turn as a 1-round self effect', () => {
    const offTurn = menuOf(fight([healer(10), gob('goblin_1')], { turnIndex: 1 }));
    expect(offTurn.actions.some((a) => a.actionId === 'combat:dodge')).toBe(false);

    const engine = createEngine({
      system,
      initialState: fight([healer(10), gob('goblin_1')]),
    });
    const commit = perform(engine, 'combat:dodge');
    expect(commit.facts.some((f) => f.text.includes('Dodge'))).toBe(true);
    expect(hasEffect(engine.state, 'hero', 'dodge')).toBe(true);
    expect(readEncounter(engine.state)?.turnActionUsed).toBe(true);

    // Advance goblin turn then round wrap -> expires at hero's next startOfTurn
    engine.runProcedure('adv1', { kind: 'advanceTurn' });
    engine.runProcedure('adv2', { kind: 'advanceTurn' });
    expect(hasEffect(engine.state, 'hero', 'dodge')).toBe(true);
    engine.runProcedure('next', { kind: 'advanceRound' });
    expect(hasEffect(engine.state, 'hero', 'dodge')).toBe(false);
  });

  it('gives attackers Disadvantage and defender Advantage on DEX saves unless incapacitated', () => {
    const state = dodgeOn(fight([healer(10), gob('goblin_1')]), 'hero');

    // Attack against dodging hero: rolls [18, 4] -> picks lower (4) -> miss
    const atk = attackOnce(
      state,
      state.entities['goblin_1']!,
      {
        bonus: 4,
        attackKind: 'melee',
        rollDamage: () => [{ type: 'slashing', amount: 5 }],
      },
      'hero',
      createScriptedRng([18, 4]),
      catalog,
    );
    expect(atk.facts[0]?.text).toContain('miss');

    // Procedure DEX save: rolls [4, 17] -> picks higher (17) -> success
    const procDex = runDndProcedure(
      state,
      { kind: 'save', actorId: 'hero', ability: 'dex', dc: 15 },
      createScriptedRng([4, 17]),
      catalog,
    );
    expect(procDex.facts[0]?.text).toContain('success');

    // Procedure WIS save: normal roll (single die [4])
    const procWis = runDndProcedure(
      state,
      { kind: 'save', actorId: 'hero', ability: 'wis', dc: 15 },
      createScriptedRng([4]),
      catalog,
    );
    expect(procWis.facts[0]?.text).toContain('failure');

    // resolveSaveEffect DEX save: rolls [4, 17] -> picks higher (17) -> success
    const areaDex = resolveSaveEffect(
      state,
      ['hero'],
      { ability: 'dex', dc: 15, onSuccess: 'none', parts: [{ type: 'fire', amount: 6 }] },
      createScriptedRng([4, 17]),
      catalog,
    );
    expect(areaDex.facts[0]?.text).toContain('success');

    // Incapacitated dodging creature does NOT get Disadvantage against attackers
    const inc = applyEvents(state, [
      {
        type: 'entity.systemDataSet',
        entityId: 'hero',
        key: 'conditions',
        value: { ids: ['incapacitated'], exhaustion: 0 },
      },
    ]);
    const atkInc = attackOnce(
      inc,
      inc.entities['goblin_1']!,
      {
        bonus: 4,
        attackKind: 'melee',
        rollDamage: () => [{ type: 'slashing', amount: 1 }],
      },
      'hero',
      createScriptedRng([15]),
      catalog,
    );
    expect(atkInc.facts[0]?.text).toContain('hit');
  });
});
