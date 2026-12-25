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
import { characterToEntity } from './character.js';
import { dndNextCombatStep } from './combat.js';
import { dealDamage } from './deal-damage.js';
import {
  downedOutcome,
  exhaustionOutcome,
  FRESH_DEATH_SAVES,
  readDeathSaves,
} from './death-saves.js';
import { resolveHide, surprisedBy } from './hide.js';
import { rollInitiative } from './initiative.js';
import { joinEncounter } from './join-encounter.js';
import { chooseNpcAction } from './npc-policy.js';
import { resolveDndSpawn } from './spawn-intent.js';
import { createDnd5eSystem } from './system.js';
import { clericSheet, sampleCharacter } from './testing/sample.js';

const catalog = loadCatalog();
const system = createDnd5eSystem({ catalog });

function monster(id: string, entityId: string, patch: Partial<Entity> = {}, attitude = 'hostile') {
  const tpl = catalog.monsters.get(id);
  if (!tpl) throw new Error(`missing ${id}`);
  const base = monsterToEntity(tpl, entityId);
  return { ...base, ...patch, system: { ...base.system, attitude, ...(patch.system ?? {}) } };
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

const hero = (patch: Partial<Entity> = {}): Entity => {
  const base = characterToEntity(sampleCharacter({ hpMax: 20 }), 'hero', { name: 'Hero' });
  return { ...base, ...patch, system: { ...base.system, ...(patch.system ?? {}) } };
};

describe('Stage 7 hardening: D&D rules', () => {
  it('P0-1: dead/suspended hero never triggers engageNearby or endEncounter; nearby waits until round 2', () => {
    const nearbyWolf = monster('wolf', 'wolf_1', { proximity: 'nearby' });
    const enc = { round: 1, turnIndex: 0, acted: [], order: [{ entityId: 'hero', total: 10 }] };
    const dead = hero({
      hp: { current: 0, max: 20 },
      system: {
        conditions: { ids: ['unconscious'], exhaustion: 0 },
        deathSaves: { successes: 0, failures: 3, stable: false, dead: true },
      },
    });
    expect(dndNextCombatStep(scene([dead, nearbyWolf], enc), 'hero', catalog)).toBeNull();

    const suspended = hero({
      hp: { current: 0, max: 20 },
      system: {
        conditions: { ids: ['unconscious'], exhaustion: 0 },
        deathSaves: { successes: 0, failures: 0, stable: true, dead: false },
      },
    });
    expect(dndNextCombatStep(scene([suspended, nearbyWolf], enc), 'hero', catalog)).toBeNull();

    const gob = monster('goblin-warrior', 'goblin_1');
    const r1 = scene([hero(), gob, nearbyWolf], {
      round: 1,
      turnIndex: 0,
      acted: [],
      order: [
        { entityId: 'hero', total: 10 },
        { entityId: 'goblin_1', total: 5 },
      ],
    });
    expect(dndNextCombatStep(r1, 'hero', catalog)).toBeNull();
    const r2 = applyEvents(r1, [
      {
        type: 'state.systemDataSet',
        key: 'encounter',
        value: {
          round: 2,
          turnIndex: 0,
          acted: [],
          order: [
            { entityId: 'hero', total: 10 },
            { entityId: 'goblin_1', total: 5 },
          ],
        },
      },
    ]);
    expect(dndNextCombatStep(r2, 'hero', catalog)).toMatchObject({
      kind: 'procedure',
      procedure: { kind: 'engageNearby' },
    });
  });

  it('P0-3: cleric can target a downed living ally with Cure Wounds but not weapons or dead allies', () => {
    const cleric = characterToEntity(clericSheet(), 'hero', { name: 'Cleric' });
    const allyDown: Entity = {
      ...characterToEntity(sampleCharacter({ hpMax: 10 }), 'ally', { name: 'Ally' }),
      hp: { current: 0, max: 10 },
      system: {
        ...characterToEntity(sampleCharacter({ hpMax: 10 }), 'ally', { name: 'Ally' }).system,
        conditions: { ids: ['unconscious'], exhaustion: 0 },
        deathSaves: FRESH_DEATH_SAVES,
      },
    };
    const deadAlly: Entity = {
      ...allyDown,
      id: 'dead_ally',
      name: 'Fallen',
      system: {
        ...allyDown.system,
        deathSaves: { successes: 0, failures: 3, stable: false, dead: true },
      },
    };
    const gob = monster('goblin-warrior', 'goblin_1');
    const engine = createEngine({ system, initialState: scene([cleric, allyDown, deadAlly, gob]) });
    const menu = engine.menu('hero');
    expect(menu.targets.map((t) => t.entityId)).toEqual(['ally', 'goblin_1']);
    const cure = menu.actions.find((a) => a.actionId === 'spell:cure-wounds');
    const mace = menu.actions.find((a) => a.actionId.startsWith('weapon:'));
    if (!cure || !mace) throw new Error('missing expected menu actions');
    expect(cure.validTargets).toBeUndefined();
    expect(mace.validTargets).toEqual(['T2']);
    expect(() =>
      engine.perform({ actorId: 'hero', actionAlias: mace.alias, targetAlias: 'T1' }),
    ).toThrow(EngineError);
    engine.perform({ actorId: 'hero', actionAlias: cure.alias, targetAlias: 'T1' });
    expect((engine.state.entities['ally']?.hp.current ?? 0) > 0).toBe(true);
    expect(readDeathSaves(engine.state.entities['ally'])).toBeNull();
  });

  it('P0-4: rollInitiative refuses to overwrite an active encounter', () => {
    const state = scene([hero(), monster('wolf', 'wolf_1')], {
      round: 1,
      turnIndex: 0,
      acted: [],
      order: [{ entityId: 'hero', total: 10 }],
    });
    expect(() => rollInitiative(state, createScriptedRng([10]), [], catalog)).toThrow(EngineError);
  });

  it('P1-1: joinEncounter subtracts Exhaustion penalty from reinforcement initiative', () => {
    const tired = monster('wolf', 'wolf_1', {
      system: { conditions: { ids: [], exhaustion: 2 } },
    });
    const state = scene([hero(), tired], {
      round: 1,
      turnIndex: 0,
      acted: [],
      order: [{ entityId: 'hero', total: 10 }],
    });
    // Wolf DEX mod +2, Exhaustion 2 -> penalty 4, effective bonus -2. d20=10 -> total 8.
    const joined = joinEncounter(state, createScriptedRng([10]), ['wolf_1'], catalog);
    expect(joined.facts[0]?.text).toBe('Wolf joins at 8');
  });

  it('P1-2: Multiattack split routes steps >= 2 to last target, caps maxTargets, scores save step as 1 target', () => {
    const abo = monster('aboleth', 'abo');
    const h = hero({ hp: { current: 1, max: 20 } });
    const ally = monster('goblin-warrior', 'ally', { hp: { current: 50, max: 50 } }, 'friendly');
    const state = scene([abo, h, ally], {
      round: 1,
      turnIndex: 0,
      acted: [],
      order: [
        { entityId: 'abo', total: 15 },
        { entityId: 'hero', total: 10 },
        { entityId: 'ally', total: 5 },
      ],
    });
    const menu = system.availableActions(state, 'abo');
    const multi = menu.actions.find((a) => a.actionId === 'monster:multiattack');
    expect(multi?.maxTargets).toBe(3);
    const chosen = chooseNpcAction(state, 'abo', 'hero', catalog);
    expect(chosen?.targetAliases).toEqual(['T1', 'T2']);
    if (!multi) throw new Error('missing multiattack');
    const targets = menu.targets;
    const res = system.resolve(
      state,
      { actorId: 'abo', action: multi, target: targets[0] ?? null, targets },
      createScriptedRng([15, 6, 6, 15, 6, 6, 1, 1, 1, 1]),
    );
    expect(res.facts.find((f) => f.key === 'save')?.text).toContain('ally Intelligence save');
  });

  it('P1-3: nearby spawn fact includes nearby; 0-damage immunity omits hp fact', () => {
    const spawned = resolveDndSpawn(
      createInitialState({ seed: 1 }),
      { query: 'wolf', count: 1, attitude: 'hostile', proximity: 'nearby' },
      catalog,
    );
    expect(spawned.status).toBe('matched');
    if (spawned.status === 'matched') expect(spawned.facts[0]?.text).toContain(', nearby');

    const dragon = monster('adult-red-dragon', 'drag');
    const immune = dealDamage(
      scene([dragon]),
      'drag',
      [{ type: 'fire', amount: 10 }],
      false,
      catalog,
      createScriptedRng([]),
    );
    expect(immune.facts.map((f) => f.key)).toEqual(['damage']);
    expect(immune.facts[0]?.text).toBe('0 fire (immunity)');
  });

  it('P1-4: system.isHostile reports hostile attitude accurately', () => {
    const state = scene([
      hero(),
      monster('wolf', 'w', {}, 'hostile'),
      monster('guard', 'g', {}, 'friendly'),
      monster('rat', 'r', {}, 'neutral'),
    ]);
    expect(system.isHostile?.(state, 'w')).toBe(true);
    expect(system.isHostile?.(state, 'g')).toBe(false);
    expect(system.isHostile?.(state, 'r')).toBe(false);
    expect(system.isHostile?.(state, 'hero')).toBe(false);
  });

  it('P1-5: Hide ignores nearby watchers, initiative clears unawareOf, downed/exhaustion breaks Hide, explicit-DC perception stays plain check', () => {
    const h = hero({
      system: {
        conditions: { ids: ['invisible'], exhaustion: 0 },
        hiddenStealthDc: 18,
        unawareOf: ['wolf_1', 'missing_id', 'nearby_foe'],
      },
    });
    const nearbyWatcher: Entity = {
      ...characterToEntity(
        sampleCharacter({
          abilities: { str: 10, dex: 10, con: 10, int: 10, wis: 20, cha: 10 },
          skillProficiencies: [{ skill: 'perception', expertise: true }],
        }),
        'nearby_foe',
        { name: 'Watcher' },
      ),
      proximity: 'nearby',
    };
    const wolf = monster('wolf', 'wolf_1');
    const s = scene([
      h,
      wolf,
      { ...nearbyWatcher, system: { ...nearbyWatcher.system, attitude: 'hostile' } },
    ]);
    const hideRes = resolveHide(s, s.entities['hero']!, createScriptedRng([10]), catalog);
    expect(hideRes.facts.some((f) => /Spotted by Watcher/.test(f.text))).toBe(false);
    expect(surprisedBy(s, 'hero', catalog)).toEqual(['wolf_1']);

    const init = rollInitiative(s, createScriptedRng([10, 12, 8, 9]), ['wolf_1'], catalog);
    const afterInit = applyEvents(s, init.events, system);
    expect(afterInit.entities['hero']?.system['unawareOf']).toBeNull();

    const down = downedOutcome(s.entities['hero']!, [], { total: 20, critical: false });
    const afterDown = applyEvents(s, down.events, system);
    expect(afterDown.entities['hero']?.system['hiddenStealthDc']).toBeNull();
    expect(afterDown.entities['hero']?.system['conditions']).toEqual({
      ids: ['unconscious'],
      exhaustion: 0,
    });

    const ex = exhaustionOutcome(s.entities['hero']!, 6, []);
    const afterEx = applyEvents(s, ex.events, system);
    expect(afterEx.entities['hero']?.system['hiddenStealthDc']).toBeNull();
    expect(afterEx.entities['hero']?.system['conditions']).toEqual({
      ids: ['unconscious'],
      exhaustion: 6,
    });

    const hiddenWolf = monster('wolf', 'wolf_1', {
      system: { conditions: { ids: ['invisible'], exhaustion: 0 }, hiddenStealthDc: 1 },
    });
    const plain = system.runProcedure?.(
      scene([hero(), hiddenWolf]),
      { kind: 'check', actorId: 'hero', ability: 'wis', skill: 'perception', dc: 15 },
      createScriptedRng([10]),
    );
    expect(plain?.facts[0]?.text).toMatch(/^Perception \d+ vs DC 15/);
    const search = system.runProcedure?.(
      scene([hero(), hiddenWolf]),
      { kind: 'search', actorId: 'hero' },
      createScriptedRng([10]),
    );
    expect(search?.facts[0]?.text).toMatch(/^Perception \d+ spots Wolf$/);
  });
});
