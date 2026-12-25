import { createScriptedRng } from '@iron-scribe/dice';
import {
  applyEvents,
  createInitialState,
  EngineError,
  type Entity,
  type GameState,
  type ResolvedRequest,
} from '@iron-scribe/engine-core';
import { describe, expect, it } from 'vitest';

import { loadCatalog } from '../catalog/catalog.js';
import { monsterToEntity } from '../catalog/spawn.js';
import { characterToEntity } from './character.js';
import { readDeathSaves } from './death-saves.js';
import { concentratingEffect, hasEffect, readEffects } from './effects.js';
import { EFFECT_SPELLS, readSlotsUsed } from './spell-data.js';
import { dartAllocation } from './spells.js';
import { createDnd5eSystem } from './system.js';
import { clericSheet, sorcererSheet } from './testing/sample.js';

const catalog = loadCatalog();
const system = createDnd5eSystem({ catalog });

function monster(templateId: string, id: string): Entity {
  const template = catalog.monsters.get(templateId);
  if (!template) throw new Error(`missing ${templateId}`);
  return monsterToEntity(template, id);
}

function scene(...entities: Entity[]): GameState {
  return applyEvents(
    createInitialState({ seed: 1 }),
    entities.map((entity) => ({ type: 'entity.spawned' as const, entity })),
  );
}

const sorcerer = () => characterToEntity(sorcererSheet(), 'hero', { name: 'Hero' });
const ogres = () => [
  monster('ogre', 'ogre_1'),
  monster('ogre', 'ogre_2'),
  monster('ogre', 'ogre_3'),
];

function labels(state: GameState, actorId = 'hero') {
  return system.availableActions(state, actorId).actions.map((a) => a.label);
}

/** Run a menu action through the real menu, with scripted dice. */
function run(state: GameState, actionId: string, targetIds: string[], values: number[]) {
  const menu = system.availableActions(state, 'hero');
  const action = menu.actions.find((a) => a.actionId === actionId);
  if (!action) throw new Error(`not on the menu: ${actionId}`);
  const targets = targetIds.map((id) => {
    const found = menu.targets.find((t) => t.entityId === id);
    if (!found) throw new Error(`not a target: ${id}`);
    return found;
  });
  const request: ResolvedRequest = {
    actorId: 'hero',
    action,
    target: targets[0] ?? null,
    targets,
  };
  const resolution = system.resolve(state, request, createScriptedRng(values));
  return { resolution, next: applyEvents(state, resolution.events, system) };
}

const hp = (state: GameState, id: string) => state.entities[id]?.hp.current ?? -1;
const texts = (r: { facts: readonly { text: string }[] }) => r.facts.map((f) => f.text);

describe('spell menu (Sorcerer)', () => {
  it('lists weapons, then spells with a rules effect; text-only cantrips stay off', () => {
    expect(labels(scene(sorcerer(), ...ogres()))).toEqual([
      'Dagger',
      'Light Crossbow',
      'Fire Bolt',
      'Ray of Frost',
      'Burning Hands',
      'Magic Missile',
    ]);
  });

  it('offers up to 3 targets for an area save spell and for Magic Missile, one for attacks', () => {
    const { actions } = system.availableActions(scene(sorcerer(), ...ogres()), 'hero');
    const max = (label: string) => actions.find((a) => a.label === label)?.maxTargets;
    expect(max('Burning Hands')).toBe(3);
    expect(max('Magic Missile')).toBe(3);
    expect(max('Fire Bolt')).toBeUndefined();
  });

  it('drops leveled spells once the slots are spent, keeping cantrips', () => {
    const base = scene(sorcerer(), ...ogres());
    const spent = applyEvents(base, [
      { type: 'entity.systemDataSet', entityId: 'hero', key: 'spellSlotsUsed', value: { '1': 2 } },
    ]);
    expect(labels(spent)).toEqual(['Dagger', 'Light Crossbow', 'Fire Bolt', 'Ray of Frost']);
  });
});

describe('spell attacks and slots', () => {
  it('Fire Bolt rolls to hit with proficiency + Charisma, then 1d10 fire; no slot is spent', () => {
    const state = scene(sorcerer(), monster('goblin-warrior', 'goblin_1'));
    const { resolution, next } = run(state, 'spell:fire-bolt', ['goblin_1'], [15, 4]);
    expect(texts(resolution).slice(0, 3)).toEqual([
      'hero casts Fire Bolt',
      '20 vs AC 15, hit',
      '4 fire',
    ]);
    expect(hp(next, 'goblin_1')).toBe(hp(state, 'goblin_1') - 4);
    expect(readSlotsUsed(next.entities['hero'] as Entity)).toEqual({});
  });

  it('a critical hit doubles the spell dice', () => {
    const state = scene(sorcerer(), monster('ogre', 'ogre_1'));
    const { resolution } = run(state, 'spell:fire-bolt', ['ogre_1'], [20, 3, 9]);
    expect(texts(resolution)).toContain('12 fire');
  });

  it('Ray of Frost is a ranged spell attack for 1d8 cold', () => {
    const state = scene(sorcerer(), monster('ogre', 'ogre_1'));
    const { resolution } = run(state, 'spell:ray-of-frost', ['ogre_1'], [18, 6]);
    expect(texts(resolution)).toContain('6 cold');
  });

  it('a leveled spell spends one slot as an event, and a third cast is refused', () => {
    const state = scene(sorcerer(), ...ogres());
    const one = run(state, 'spell:magic-missile', ['ogre_1'], [1, 1, 1]);
    expect(one.resolution.events).toContainEqual({
      type: 'entity.systemDataSet',
      entityId: 'hero',
      key: 'spellSlotsUsed',
      value: { '1': 1 },
    });
    const two = run(one.next, 'spell:magic-missile', ['ogre_1'], [1, 1, 1]);
    expect(readSlotsUsed(two.next.entities['hero'] as Entity)).toEqual({ '1': 2 });
    expect(() => run(two.next, 'spell:magic-missile', ['ogre_1'], [1, 1, 1])).toThrow(
      /not on the menu/,
    );
  });
});

describe('save spells share one damage roll', () => {
  it('Burning Hands: 3d6 once, a failed save takes it all, a success takes half rounded down', () => {
    const state = scene(sorcerer(), ...ogres());
    // 3d6 = 6+5+4 = 15, then each target's d20: 1 fails, 20 succeeds.
    const { resolution, next } = run(
      state,
      'spell:burning-hands',
      ['ogre_1', 'ogre_2'],
      [6, 5, 4, 1, 20],
    );
    expect(texts(resolution)).toContain('ogre_1 Dexterity save 0 vs DC 13, failure');
    expect(hp(next, 'ogre_1')).toBe(hp(state, 'ogre_1') - 15);
    expect(hp(next, 'ogre_2')).toBe(hp(state, 'ogre_2') - 7);
    expect(hp(next, 'ogre_3')).toBe(hp(state, 'ogre_3'));
    expect(readSlotsUsed(next.entities['hero'] as Entity)).toEqual({ '1': 1 });
  });

  it('deduplicates targets, so a creature saves and takes damage once', () => {
    const state = scene(sorcerer(), monster('ogre', 'ogre_1'));
    const { resolution } = run(state, 'spell:burning-hands', ['ogre_1', 'ogre_1'], [1, 1, 1, 1]);
    expect(texts(resolution).filter((t) => t.includes('save'))).toHaveLength(1);
  });

  it('Sacred Flame (Cleric fixture): Wisdom DC, no damage on a success', () => {
    const cleric = characterToEntity(clericSheet(), 'hero', { name: 'Cleric' });
    const state = scene(cleric, monster('ogre', 'ogre_1'));
    const { resolution, next } = run(state, 'spell:sacred-flame', ['ogre_1'], [4, 20]);
    expect(texts(resolution)).toContain('ogre_1 Dexterity save 19 vs DC 13, success');
    expect(hp(next, 'ogre_1')).toBe(hp(state, 'ogre_1'));
  });
});

describe('Magic Missile darts', () => {
  const dart = (id: string, state: GameState, values: number[], targets: string[]) =>
    run(state, 'spell:magic-missile', targets, values).next.entities[id]?.hp.current;

  it('three targets take one dart each (1d4+1 force)', () => {
    const state = scene(sorcerer(), ...ogres());
    const targets = ['ogre_1', 'ogre_2', 'ogre_3'];
    const after = (id: string) => dart(id, state, [1, 2, 3], targets);
    expect(after('ogre_1')).toBe(hp(state, 'ogre_1') - 2);
    expect(after('ogre_2')).toBe(hp(state, 'ogre_2') - 3);
    expect(after('ogre_3')).toBe(hp(state, 'ogre_3') - 4);
  });

  it('slots are darts in order: [T1, T1, T2] and [T1, T2, T2] split two and one', () => {
    const state = scene(sorcerer(), ...ogres());
    const first = (id: string) => dart(id, state, [1, 2, 3], ['ogre_1', 'ogre_1', 'ogre_2']);
    expect(first('ogre_1')).toBe(hp(state, 'ogre_1') - (2 + 3));
    expect(first('ogre_2')).toBe(hp(state, 'ogre_2') - 4);
    const second = (id: string) => dart(id, state, [1, 2, 3], ['ogre_1', 'ogre_2', 'ogre_2']);
    expect(second('ogre_1')).toBe(hp(state, 'ogre_1') - 2);
    expect(second('ogre_2')).toBe(hp(state, 'ogre_2') - (3 + 4));
  });

  it('dartAllocation: one slot takes all, two fall back to [a, b, a], three are exact', () => {
    expect(dartAllocation(['a'], 3)).toEqual(['a', 'a', 'a']);
    expect(dartAllocation(['a', 'b'], 3)).toEqual(['a', 'b', 'a']);
    expect(dartAllocation(['a', 'a', 'b'], 3)).toEqual(['a', 'a', 'b']);
    expect(dartAllocation(['a', 'b', 'b'], 3)).toEqual(['a', 'b', 'b']);
    expect(dartAllocation([], 3)).toEqual([]);
  });

  it('dartAllocation cycles through every supplied slot when there are more darts than targets', () => {
    expect(dartAllocation(['a', 'b', 'c'], 5)).toEqual(['a', 'b', 'c', 'a', 'b']);
    expect(dartAllocation(['a', 'a', 'b'], 5)).toEqual(['a', 'a', 'b', 'a', 'a']);
    expect(dartAllocation(['a', 'b', 'c'], 0)).toEqual([]);
    expect(dartAllocation([], 0)).toEqual([]);
    expect(dartAllocation([], 5)).toEqual([]);
  });

  it('two targets take darts one and three, and two', () => {
    const state = scene(sorcerer(), ...ogres());
    const after = (id: string) => dart(id, state, [1, 2, 3], ['ogre_1', 'ogre_2']);
    expect(after('ogre_1')).toBe(hp(state, 'ogre_1') - (2 + 4));
    expect(after('ogre_2')).toBe(hp(state, 'ogre_2') - 3);
  });

  it('one target takes all three', () => {
    const state = scene(sorcerer(), ...ogres());
    expect(dart('ogre_1', state, [1, 1, 1], ['ogre_1'])).toBe(hp(state, 'ogre_1') - 6);
  });

  it('a dart never moves to an unchosen creature when its target is already down', () => {
    const rat = monster('rat', 'rat_1');
    const state = scene(sorcerer(), rat, monster('ogre', 'ogre_1'), monster('ogre', 'ogre_2'));
    const { next } = run(state, 'spell:magic-missile', ['rat_1', 'ogre_1'], [4, 1]);
    expect(hp(next, 'rat_1')).toBe(0);
    expect(hp(next, 'ogre_1')).toBe(hp(state, 'ogre_1') - 2);
    expect(hp(next, 'ogre_2')).toBe(hp(state, 'ogre_2'));
  });
});

describe('healing spells (Cleric fixture)', () => {
  const cleric = () => characterToEntity(clericSheet(), 'hero', { name: 'Cleric' });
  const wounded = (hpNow: number) => ({ ...cleric(), hp: { current: hpNow, max: 10 } });

  it('Cure Wounds on self is a no-target menu entry and heals 2d8 + Wisdom', () => {
    const state = scene(wounded(2), monster('ogre', 'ogre_1'));
    expect(labels(state)).toContain('Cure Wounds (self)');
    const menu = system.availableActions(state, 'hero');
    expect(menu.actions.find((a) => a.label === 'Cure Wounds (self)')?.needsTarget).toBe(false);
    const { resolution, next } = run(state, 'spell:cure-wounds:self', [], [2, 3]);
    expect(texts(resolution)).toContain('hero regains 8 HP');
    expect(hp(next, 'hero')).toBe(10);
  });

  it('wakes an ally at 0 HP and clears the death save tally', () => {
    const ally = characterToEntity(sorcererSheet(), 'ally', { name: 'Ally' });
    const downed = {
      ...ally,
      hp: { current: 0, max: 8 },
      system: {
        ...ally.system,
        conditions: { ids: ['unconscious'], exhaustion: 0 },
        deathSaves: { successes: 0, failures: 2, stable: false, dead: false },
      },
    } as Entity;
    const state = scene(cleric(), downed);
    const request: ResolvedRequest = {
      actorId: 'hero',
      action: {
        alias: 'A3',
        actionId: 'spell:cure-wounds',
        label: 'Cure Wounds',
        needsTarget: true,
      },
      target: { alias: 'T1', entityId: 'ally', label: 'Ally' },
      targets: [{ alias: 'T1', entityId: 'ally', label: 'Ally' }],
    };
    const resolution = system.resolve(state, request, createScriptedRng([1, 1]));
    const next = applyEvents(state, resolution.events, system);
    expect(next.entities['ally']?.hp.current).toBe(5);
    expect(readDeathSaves(next.entities['ally'])).toBeNull();
    expect(next.entities['ally']?.system['conditions']).toEqual({ ids: [], exhaustion: 0 });
  });

  it('refuses a spell that is not on the sheet', () => {
    const state = scene(sorcerer(), monster('ogre', 'ogre_1'));
    const request: ResolvedRequest = {
      actorId: 'hero',
      action: { alias: 'A9', actionId: 'spell:cure-wounds:self', label: 'x', needsTarget: false },
      target: null,
      targets: [],
    };
    expect(() => system.resolve(state, request, createScriptedRng([1, 1]))).toThrow(EngineError);
  });
});

describe('Bless spell (8C.11)', () => {
  const blessCaster = (extra: Partial<Parameters<typeof clericSheet>[0]> = {}) =>
    characterToEntity(
      clericSheet({
        preparedSpells: ['bless', 'cure-wounds', 'mage-hand'],
        spellSlots: { '1': 2 },
        ...extra,
      }),
      'hero',
      { name: 'Cleric' },
    );

  it('every EFFECT_SPELLS id exists in the catalog, reaches the menu, and unrelated text-only spells stay blocked', () => {
    for (const id of EFFECT_SPELLS) {
      expect(catalog.spells.get(id)).toBeDefined();
    }
    const state = scene(blessCaster());
    const menu = system.availableActions(state, 'hero');
    expect(menu.actions.some((a) => a.actionId === 'spell:bless')).toBe(true);
    expect(menu.actions.some((a) => a.actionId === 'spell:mage-hand')).toBe(false);
    // Solo caster: self is appended last and is the only Bless target
    expect(menu.targets.map((t) => t.entityId)).toEqual(['hero']);
    const bless = menu.actions.find((a) => a.actionId === 'spell:bless');
    expect(bless?.maxTargets).toBe(3);
    expect(bless?.validTargets).toEqual(['T1']);
    // Non-Bless targeted moves must NOT include self
    expect(menu.actions.some((a) => a.actionId === 'weapon:mace')).toBe(false);
    expect(menu.actions.some((a) => a.actionId === 'spell:cure-wounds')).toBe(false);
  });

  it('restricts Bless validTargets to standing engaged allies and self', () => {
    const ally = characterToEntity(sorcererSheet(), 'ally', { name: 'Ally' });
    const friendly = {
      ...monster('goblin-warrior', 'guard'),
      name: 'Guard',
      system: { ...monster('goblin-warrior', 'guard').system, attitude: 'friendly' },
    };
    const hostile = {
      ...monster('ogre', 'ogre_1'),
      system: { ...monster('ogre', 'ogre_1').system, attitude: 'hostile' },
    };
    const neutral = {
      ...monster('ogre', 'neutral_1'),
      system: { ...monster('ogre', 'neutral_1').system, attitude: 'neutral' },
    };
    const downed: Entity = {
      ...characterToEntity(sorcererSheet(), 'downed', { name: 'Downed' }),
      hp: { current: 0, max: 8 },
      system: {
        ...characterToEntity(sorcererSheet(), 'downed', { name: 'Downed' }).system,
        conditions: { ids: ['unconscious'], exhaustion: 0 },
        deathSaves: { successes: 0, failures: 0, stable: false, dead: false },
      },
    };
    const nearby: Entity = {
      ...characterToEntity(sorcererSheet(), 'near', { name: 'Nearby' }),
      proximity: 'nearby',
    };
    const state = scene(blessCaster(), ally, friendly, hostile, neutral, downed, nearby);
    const menu = system.availableActions(state, 'hero');
    // Self is appended last
    expect(menu.targets.at(-1)?.entityId).toBe('hero');
    const bless = menu.actions.find((a) => a.actionId === 'spell:bless')!;
    const blessTargetIds = (bless.validTargets ?? []).map(
      (alias) => menu.targets.find((t) => t.alias === alias)?.entityId,
    );
    expect(blessTargetIds).toEqual(['ally', 'guard', 'hero']);

    // Targeted Cure Wounds excludes self
    const cw = menu.actions.find((a) => a.actionId === 'spell:cure-wounds')!;
    const cwTargetIds = (cw.validTargets ?? []).map(
      (alias) => menu.targets.find((t) => t.alias === alias)?.entityId,
    );
    expect(cwTargetIds).not.toContain('hero');
  });

  it('spends a slot, breaks Hide, stores 1-3 distinct targets with Concentration, and replaces on recast', () => {
    const ally1 = characterToEntity(sorcererSheet(), 'ally1', { name: 'Ally 1' });
    const ally2 = characterToEntity(sorcererSheet(), 'ally2', { name: 'Ally 2' });
    const hiddenCaster: Entity = {
      ...blessCaster(),
      system: {
        ...blessCaster().system,
        conditions: { ids: ['invisible'], exhaustion: 0 },
        hiddenStealthDc: 15,
      },
    };
    const state = scene(hiddenCaster, ally1, ally2);
    const menu = system.availableActions(state, 'hero');
    const bless = menu.actions.find((a) => a.actionId === 'spell:bless')!;
    const targets = menu.targets;
    const res1 = system.resolve(
      state,
      {
        actorId: 'hero',
        action: bless,
        target: targets[0]!,
        targets: [targets[0]!, targets[1]!, targets[2]!],
      },
      createScriptedRng([]),
    );
    const s1 = applyEvents(state, res1.events, system);
    expect(readSlotsUsed(s1.entities['hero']!)).toEqual({ '1': 1 });
    expect(s1.entities['hero']?.system['hiddenStealthDc']).toBeNull();
    expect(hasEffect(s1, 'hero', 'bless')).toBe(true);
    expect(hasEffect(s1, 'ally1', 'bless')).toBe(true);
    expect(hasEffect(s1, 'ally2', 'bless')).toBe(true);
    expect(concentratingEffect(s1, 'hero')?.expires).toEqual({
      on: 'startOfTurn',
      actorId: 'hero',
      rounds: 10,
    });

    // Recast replaces previous Bless with deduplicated targets
    const res2 = system.resolve(
      s1,
      {
        actorId: 'hero',
        action: bless,
        target: targets[2]!,
        targets: [targets[2]!, targets[2]!],
      },
      createScriptedRng([]),
    );
    expect(res2.facts.some((f) => f.key === 'concentration')).toBe(true);
    const s2 = applyEvents(s1, res2.events, system);
    expect(readEffects(s2)).toHaveLength(1);
    expect(readEffects(s2)[0]?.targetIds).toEqual(['hero']);
    expect(hasEffect(s2, 'ally1', 'bless')).toBe(false);
  });
});
