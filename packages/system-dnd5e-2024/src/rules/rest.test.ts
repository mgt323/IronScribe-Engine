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
import { Character, characterToEntity, readCharacter } from './character.js';
import { readConditions } from './conditions.js';
import { FRESH_DEATH_SAVES, readDeathSaves } from './death-saves.js';
import { addEffect, hasEffect, readEffects } from './effects.js';
import { INNATE_SORCERY_ID } from './features.js';
import { runDndProcedure } from './procedures.js';
import { dndCanRest, hitDiceRemaining, readHitDiceUsed } from './rest.js';
import { readSlotsUsed } from './spell-data.js';
import { createDnd5eSystem } from './system.js';
import { sampleCharacter } from './testing/sample.js';
import { readUsage, usesLeft } from './usage.js';

const catalog = loadCatalog();
const system = createDnd5eSystem({ catalog });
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

function restHero(
  options: {
    hitDie?: 6 | 8 | 10 | 12;
    hp?: number;
    hpMax?: number;
    used?: number;
    con?: number;
    extra?: Partial<Entity['system']>;
  } = {},
): Entity {
  const hpMax = options.hpMax ?? 20;
  const entity = hero(
    'hero',
    { hp: { current: options.hp ?? hpMax, max: hpMax } },
    sampleCharacter({
      level: 3,
      hpMax,
      hitDie: options.hitDie ?? 8,
      abilities: { str: 10, dex: 10, con: options.con ?? 10, int: 10, wis: 10, cha: 10 },
      sorcererLevel: 1,
      spellcastingAbility: 'cha',
      preparedSpells: ['magic-missile'],
      spellSlots: { '1': 2 },
    }),
  );
  return {
    ...entity,
    system: {
      ...entity.system,
      ...(options.used !== undefined ? { hitDiceUsed: options.used } : {}),
      ...options.extra,
    },
  };
}

function engineOf(state: GameState) {
  return createEngine({ system, initialState: state });
}

function expectRefused(
  engine: ReturnType<typeof createEngine>,
  procedure: Record<string, unknown>,
  code: string,
  message: string,
) {
  const before = structuredClone(engine.state);
  const snap = engine.snapshot();
  try {
    engine.runProcedure('rest', procedure);
    throw new Error('expected rest to fail');
  } catch (error) {
    expect(error).toBeInstanceOf(EngineError);
    expect(error).toMatchObject({ code, message });
  }
  expect(engine.state).toEqual(before);
  expect(engine.state.rng).toEqual(before.rng);
  expect(engine.snapshot()).toEqual(snap);
}

function shortRest(state: GameState, hitDiceToSpend: number, rolls: number[]) {
  const rng = createScriptedRng(rolls);
  const resolution = runDndProcedure(
    state,
    { kind: 'shortRest', actorId: 'hero', hitDiceToSpend },
    rng,
    catalog,
  );
  return { resolution, next: applyEvents(state, resolution.events, system), rng };
}

describe('Short Rest procedure (8D.04)', () => {
  it('rolls the sheet Hit Die through the public engine path', () => {
    const engine = engineOf(scene([restHero({ hp: 10, hitDie: 8 })]));
    engine.runProcedure('short rest', { kind: 'shortRest', actorId: 'hero', hitDiceToSpend: 1 });
    expect(readHitDiceUsed(engine.state.entities['hero']!)).toBe(1);
    expect(engine.state.entities['hero']!.hp.current).toBeGreaterThan(10);
    expect(engine.commits.at(-1)?.facts.some((fact) => fact.key === 'rest')).toBe(true);
  });

  it('adds CON to each d6 or d8, floors at 1, and spends prior dice', () => {
    const d8 = shortRest(scene([restHero({ hp: 10, used: 1, con: 6, hitDie: 8 })]), 2, [1, 6]);
    expect(d8.next.entities['hero']?.hp.current).toBe(15);
    expect(readHitDiceUsed(d8.next.entities['hero']!)).toBe(3);
    expect(d8.resolution.facts.find((fact) => fact.key === 'rest')?.text).toContain('5');

    const d6 = shortRest(scene([restHero({ hp: 10, con: 10, hitDie: 6 })]), 1, [4]);
    expect(d6.next.entities['hero']?.hp.current).toBe(14);
  });

  it('caps healing at missing HP while still spending and rolling every requested die', () => {
    const { resolution, next } = shortRest(
      scene([restHero({ hp: 18, used: 1, con: 6, hitDie: 8 })]),
      2,
      [1, 6],
    );
    expect(next.entities['hero']?.hp.current).toBe(20);
    expect(readHitDiceUsed(next.entities['hero']!)).toBe(3);
    expect(resolution.facts.find((fact) => fact.key === 'hp')?.text).toContain('20/20');
    expect(resolution.facts.find((fact) => fact.key === 'rest')?.text).toContain('2');
  });

  it('spends 0 dice with cleanup, no hp fact, and no RNG movement', () => {
    const injured = restHero({
      hp: 10,
      extra: {
        usage: { expended: [], counts: { [INNATE_SORCERY_ID]: 2 } },
        spellSlotsUsed: { '1': 1 },
        conditions: { ids: ['poisoned', 'invisible'], exhaustion: 2 },
        hiddenStealthDc: 16,
      },
    });
    let state = scene([injured]);
    state = applyEvents(
      state,
      addEffect(state, {
        kind: 'bless',
        label: 'Bless',
        sourceId: 'hero',
        targetIds: ['hero'],
        concentration: true,
        expires: { on: 'startOfTurn', actorId: 'hero', rounds: 10 },
        clearsOnEncounterEnd: false,
        clearsOnIncapacitated: false,
        clearsOnRest: true,
      }).events,
    );
    state = applyEvents(
      state,
      addEffect(state, {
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
    state = applyEvents(
      state,
      addEffect(state, {
        kind: 'dodge',
        label: 'Lasting Ward',
        sourceId: 'hero',
        targetIds: ['hero'],
        concentration: false,
        expires: { on: 'startOfTurn', actorId: 'hero', rounds: 10 },
        clearsOnEncounterEnd: false,
        clearsOnIncapacitated: false,
        clearsOnRest: false,
      }).events,
    );
    const engine = engineOf(state);
    const rngBefore = structuredClone(engine.state.rng);
    engine.runProcedure('short rest', { kind: 'shortRest', actorId: 'hero', hitDiceToSpend: 0 });
    const heroAfter = engine.state.entities['hero']!;
    expect(engine.state.rng).toEqual(rngBefore);
    expect(heroAfter.hp.current).toBe(10);
    expect(engine.commits.at(-1)?.facts.some((fact) => fact.key === 'hp')).toBe(false);
    expect(engine.commits.at(-1)?.facts.some((fact) => fact.key === 'rest')).toBe(true);
    expect(readSlotsUsed(heroAfter)).toEqual({ '1': 1 });
    expect(readUsage(heroAfter).counts[INNATE_SORCERY_ID]).toBe(2);
    expect(readConditions(heroAfter)).toEqual({ ids: ['poisoned', 'invisible'], exhaustion: 2 });
    expect(heroAfter.system['hiddenStealthDc']).toBe(16);
    expect(hasEffect(engine.state, 'hero', 'bless')).toBe(false);
    expect(hasEffect(engine.state, 'hero', 'innate-sorcery')).toBe(false);
    expect(readEffects(engine.state).some((effect) => effect.clearsOnRest === false)).toBe(true);
  });

  it('leaves a stable 0 HP hero unconscious on a zero-die rest and wakes them on healing', () => {
    const stable = restHero({
      hp: 0,
      extra: {
        conditions: { ids: ['unconscious'], exhaustion: 0 },
        deathSaves: { successes: 3, failures: 0, stable: true, dead: false },
      },
    });
    const idle = engineOf(scene([stable]));
    idle.runProcedure('short rest', { kind: 'shortRest', actorId: 'hero', hitDiceToSpend: 0 });
    const idleHero = idle.state.entities['hero'];
    if (!idleHero) throw new Error('missing hero');
    expect(idleHero.hp.current).toBe(0);
    expect(readConditions(idleHero).ids).toContain('unconscious');
    expect(readDeathSaves(idleHero)?.stable).toBe(true);

    const woke = shortRest(scene([stable]), 1, [8]);
    const wokeHero = woke.next.entities['hero'];
    if (!wokeHero) throw new Error('missing hero');
    expect(wokeHero.hp.current).toBeGreaterThan(0);
    expect(readConditions(wokeHero).ids).not.toContain('unconscious');
    expect(readDeathSaves(wokeHero)).toBeNull();
  });

  it('refuses invalid payloads, combat, dead, dying, missing ids, monsters, and overspend', () => {
    const open = engineOf(scene([restHero({ hp: 10 })]));
    open.runProcedure('ok', { kind: 'shortRest', actorId: 'hero', hitDiceToSpend: 0 });
    open.undo();
    expectRefused(
      open,
      { kind: 'shortRest', actorId: 'hero' },
      'unknown_alias',
      'Invalid procedure',
    );
    expectRefused(
      open,
      { kind: 'shortRest', actorId: 'hero', hitDiceToSpend: -1 },
      'unknown_alias',
      'Invalid procedure',
    );
    expectRefused(
      open,
      { kind: 'shortRest', actorId: 'hero', hitDiceToSpend: 1.5 },
      'unknown_alias',
      'Invalid procedure',
    );
    expectRefused(
      open,
      { kind: 'shortRest', actorId: 'hero', hitDiceToSpend: '1' },
      'unknown_alias',
      'Invalid procedure',
    );
    expectRefused(
      open,
      { kind: 'shortRest', actorId: 'hero', hitDiceToSpend: 1, extra: true },
      'unknown_alias',
      'Invalid procedure',
    );
    expect(open.canRedo).toBe(true);

    const combat = engineOf(
      scene([restHero({ hp: 10 })], {
        round: 1,
        turnIndex: 0,
        acted: [],
        order: [{ entityId: 'hero', total: 10 }],
      }),
    );
    expectRefused(
      combat,
      { kind: 'shortRest', actorId: 'hero', hitDiceToSpend: 1 },
      'invalid_combat_state',
      'Cannot rest right now',
    );

    const dying = engineOf(
      scene([
        restHero({
          hp: 0,
          extra: {
            conditions: { ids: ['unconscious'], exhaustion: 0 },
            deathSaves: FRESH_DEATH_SAVES,
          },
        }),
      ]),
    );
    expectRefused(
      dying,
      { kind: 'shortRest', actorId: 'hero', hitDiceToSpend: 0 },
      'invalid_combat_state',
      'Cannot rest right now',
    );

    const dead = engineOf(
      scene([
        restHero({
          hp: 0,
          extra: {
            conditions: { ids: ['unconscious'], exhaustion: 0 },
            deathSaves: { successes: 0, failures: 3, stable: false, dead: true },
          },
        }),
      ]),
    );
    expectRefused(
      dead,
      { kind: 'shortRest', actorId: 'hero', hitDiceToSpend: 0 },
      'invalid_combat_state',
      'Cannot rest right now',
    );

    expectRefused(
      engineOf(scene([restHero()])),
      { kind: 'shortRest', actorId: 'missing', hitDiceToSpend: 0 },
      'invalid_combat_state',
      'Cannot rest right now',
    );
    expectRefused(
      engineOf(scene([restHero(), monsterToEntity(goblin, 'goblin_1')])),
      { kind: 'shortRest', actorId: 'goblin_1', hitDiceToSpend: 0 },
      'invalid_combat_state',
      'Cannot rest right now',
    );
    expectRefused(
      engineOf(scene([restHero({ used: 3 })])),
      { kind: 'shortRest', actorId: 'hero', hitDiceToSpend: 1 },
      'invalid_combat_state',
      'Not enough Hit Dice remaining',
    );
  });

  it('still rests at full HP, spending dice without an hp fact', () => {
    const engine = engineOf(scene([restHero({ hp: 20 })]));
    engine.runProcedure('short rest', { kind: 'shortRest', actorId: 'hero', hitDiceToSpend: 1 });
    expect(engine.state.entities['hero']?.hp.current).toBe(20);
    expect(readHitDiceUsed(engine.state.entities['hero']!)).toBe(1);
    expect(engine.commits.at(-1)?.facts.some((fact) => fact.key === 'hp')).toBe(false);
    expect(engine.commits.at(-1)?.facts.some((fact) => fact.key === 'rest')).toBe(true);
  });
});

describe('Long Rest procedure (8D.05)', () => {
  it('restores HP, Hit Dice, slots, Innate Sorcery, effects, Exhaustion, and menu uses', () => {
    const caster = restHero({
      hp: 8,
      used: 3,
      extra: {
        spellSlotsUsed: { '1': 2 },
        usage: { expended: [], counts: { [INNATE_SORCERY_ID]: 2 } },
        conditions: { ids: ['poisoned', 'invisible'], exhaustion: 2 },
        hiddenStealthDc: 16,
      },
    });
    const other = restHero({
      extra: { spellSlotsUsed: { '1': 1 }, hitDiceUsed: 1 },
    });
    const otherNamed = { ...other, id: 'ally', name: 'Ally' };
    let state = scene([caster, otherNamed, monsterToEntity(goblin, 'goblin_1')]);
    state = applyEvents(
      state,
      addEffect(state, {
        kind: 'bless',
        label: 'Bless',
        sourceId: 'hero',
        targetIds: ['hero'],
        concentration: true,
        expires: { on: 'startOfTurn', actorId: 'hero', rounds: 10 },
        clearsOnEncounterEnd: false,
        clearsOnIncapacitated: false,
        clearsOnRest: true,
      }).events,
    );
    state = applyEvents(
      state,
      addEffect(state, {
        kind: 'dodge',
        label: 'Lasting Ward',
        sourceId: 'hero',
        targetIds: ['hero'],
        concentration: false,
        expires: { on: 'startOfTurn', actorId: 'hero', rounds: 10 },
        clearsOnEncounterEnd: false,
        clearsOnIncapacitated: false,
        clearsOnRest: false,
      }).events,
    );
    const engine = engineOf(state);
    const sheetBefore = readCharacter(engine.state.entities['hero']!);
    engine.runProcedure('long rest', { kind: 'longRest', actorId: 'hero' });
    const heroAfter = engine.state.entities['hero']!;
    expect(heroAfter.hp.current).toBe(20);
    expect(readHitDiceUsed(heroAfter)).toBe(0);
    expect(readSlotsUsed(heroAfter)).toEqual({});
    expect(usesLeft(heroAfter, INNATE_SORCERY_ID, 2)).toBe(2);
    expect(hasEffect(engine.state, 'hero', 'bless')).toBe(false);
    expect(readEffects(engine.state).some((effect) => effect.clearsOnRest === false)).toBe(true);
    expect(readConditions(heroAfter)).toEqual({ ids: ['poisoned', 'invisible'], exhaustion: 1 });
    expect(heroAfter.system['hiddenStealthDc']).toBe(16);
    expect(readCharacter(heroAfter).spellSlots).toEqual(sheetBefore.spellSlots);
    expect(readSlotsUsed(engine.state.entities['ally']!)).toEqual({ '1': 1 });
    expect(readHitDiceUsed(engine.state.entities['ally']!)).toBe(1);
    const menu = engine.menu('hero');
    expect(menu.actions.some((action) => action.actionId === INNATE_SORCERY_ID)).toBe(true);
    expect(menu.actions.some((action) => action.actionId === 'spell:magic-missile')).toBe(true);
    expect(menu.targets.some((target) => target.entityId === 'goblin_1')).toBe(true);
    expect(engine.commits.at(-1)?.facts.filter((fact) => fact.key === 'rest')).toHaveLength(1);
  });

  it('logs one rest fact at full resources, draws no RNG, and steps Exhaustion 1 to 0', () => {
    const engine = engineOf(
      scene([restHero({ extra: { conditions: { ids: [], exhaustion: 1 } } })]),
    );
    const rngBefore = structuredClone(engine.state.rng);
    engine.runProcedure('long rest', { kind: 'longRest', actorId: 'hero' });
    const commit = engine.commits.at(-1);
    expect(engine.state.rng).toEqual(rngBefore);
    expect(commit?.facts.filter((fact) => fact.key === 'rest')).toHaveLength(1);
    expect(commit?.facts.some((fact) => fact.key === 'hp')).toBe(false);
    expect(
      commit?.events.some(
        (event) => event.type === 'entity.systemDataSet' && event.key === 'spellSlotsUsed',
      ),
    ).toBe(false);
    expect(readConditions(engine.state.entities['hero']!).exhaustion).toBe(0);

    const none = engineOf(scene([restHero()]));
    none.runProcedure('long rest', { kind: 'longRest', actorId: 'hero' });
    expect(readConditions(none.state.entities['hero']!).exhaustion).toBe(0);
  });

  it('wakes a stable 0 HP hero, clears the tally, keeps another condition, and lowers Exhaustion', () => {
    const engine = engineOf(
      scene([
        restHero({
          hp: 0,
          extra: {
            conditions: { ids: ['unconscious', 'poisoned'], exhaustion: 2 },
            deathSaves: { successes: 3, failures: 0, stable: true, dead: false },
          },
        }),
      ]),
    );
    engine.runProcedure('long rest', { kind: 'longRest', actorId: 'hero' });
    const heroAfter = engine.state.entities['hero']!;
    expect(heroAfter.hp.current).toBe(20);
    expect(readDeathSaves(heroAfter)).toBeNull();
    expect(readConditions(heroAfter)).toEqual({ ids: ['poisoned'], exhaustion: 1 });
  });

  it('repeats Short Rest refusals and rejects an extra dice field', () => {
    const open = engineOf(scene([restHero({ hp: 10 })]));
    open.runProcedure('ok', { kind: 'longRest', actorId: 'hero' });
    open.undo();
    expectRefused(
      open,
      { kind: 'longRest', actorId: 'hero', hitDiceToSpend: 1 },
      'unknown_alias',
      'Invalid procedure',
    );
    expect(open.canRedo).toBe(true);

    expectRefused(
      engineOf(
        scene([restHero({ hp: 10 })], {
          round: 1,
          turnIndex: 0,
          acted: [],
          order: [{ entityId: 'hero', total: 10 }],
        }),
      ),
      { kind: 'longRest', actorId: 'hero' },
      'invalid_combat_state',
      'Cannot rest right now',
    );
    expectRefused(
      engineOf(
        scene([
          restHero({
            hp: 0,
            extra: {
              conditions: { ids: ['unconscious'], exhaustion: 0 },
              deathSaves: FRESH_DEATH_SAVES,
            },
          }),
        ]),
      ),
      { kind: 'longRest', actorId: 'hero' },
      'invalid_combat_state',
      'Cannot rest right now',
    );
    expectRefused(
      engineOf(
        scene([
          restHero({
            hp: 0,
            extra: {
              conditions: { ids: ['unconscious'], exhaustion: 0 },
              deathSaves: { successes: 0, failures: 3, stable: false, dead: true },
            },
          }),
        ]),
      ),
      { kind: 'longRest', actorId: 'hero' },
      'invalid_combat_state',
      'Cannot rest right now',
    );
    expectRefused(
      engineOf(scene([restHero()])),
      { kind: 'longRest', actorId: 'missing' },
      'invalid_combat_state',
      'Cannot rest right now',
    );
    expectRefused(
      engineOf(scene([restHero(), monsterToEntity(goblin, 'goblin_1')])),
      { kind: 'longRest', actorId: 'goblin_1' },
      'invalid_combat_state',
      'Cannot rest right now',
    );
  });
});
