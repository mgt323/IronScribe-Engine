import {
  createEngine,
  createInitialState,
  EngineError,
  type RuleSystem,
} from '@iron-scribe/engine-core';
import { createFakeSystem, makeEntity } from '@iron-scribe/engine-core/testing';
import { createScriptedLlmClient } from '@iron-scribe/llm';
import { describe, expect, it } from 'vitest';

import { createOrchestrator } from './orchestrator.js';
import { outcomeLines } from './outcomes.js';
import { buildIntentSchema } from './schemas.js';
import { filledSlots } from './spawn-turn.js';

const baseIntent = {
  spawnIsNew: true,
  spawn1Query: null,
  spawn1Count: null,
  spawn1Attitude: null,
  spawn1Proximity: null,
  spawn2Query: null,
  spawn2Count: null,
  spawn2Attitude: null,
  spawn2Proximity: null,
  spawn3Query: null,
  spawn3Count: null,
  spawn3Attitude: null,
  spawn3Proximity: null,
  checkAbility: null,
  checkSkill: null,
  wantsAction: false,
};

function deadHeroSystem(): RuleSystem {
  return {
    ...createFakeSystem(),
    isActorDefeated: () => true,
  };
}

describe('Stage 7 hardening: orchestrator', () => {
  it('P0-2: rejects half-filled spawn slots and proximity-only empty slots', () => {
    const schema = buildIntentSchema({ abilities: ['str'], skills: [] }, true);
    expect(schema.safeParse({ ...baseIntent, spawn1Count: 2 }).success).toBe(false);
    expect(schema.safeParse({ ...baseIntent, spawn1Attitude: 'hostile' }).success).toBe(false);
    expect(schema.safeParse({ ...baseIntent, spawn1Proximity: 'nearby' }).success).toBe(false);
    expect(() => filledSlots({ ...baseIntent, spawn1Proximity: 'nearby' })).toThrow(EngineError);
  });

  it('P0-4: slash commands return none with no state change when actor is defeated', async () => {
    const system = deadHeroSystem();
    const engine = createEngine({ system, initialState: createInitialState({ seed: 1 }) });
    engine.commit('hero', [{ type: 'entity.spawned', entity: makeEntity('hero') }]);
    const orchestrator = createOrchestrator({
      engine,
      system,
      llm: createScriptedLlmClient([]),
      actorId: 'hero',
    });
    const before = engine.state;
    expect(
      (await orchestrator.runAction({ actorId: 'hero', actionAlias: 'A1', targetAlias: 'T1' }))
        .status,
    ).toBe('none');
    expect((await orchestrator.runSpawn({ query: 'rat', count: 1 })).status).toBe('none');
    expect(
      (
        await orchestrator.runProcedureTurn('check', {
          kind: 'check',
          actorId: 'hero',
          ability: 'str',
          skill: null,
          dc: 10,
        })
      ).status,
    ).toBe('none');
    expect(engine.state).toEqual(before);
  });

  it('P0-4: runAction starts combat when targetAlias is null and targetAliases is non-empty', async () => {
    let started = false;
    const base = createFakeSystem();
    const system: RuleSystem = {
      ...base,
      availableActions(state, actorId) {
        const menu = base.availableActions(state, actorId);
        return {
          ...menu,
          actions: menu.actions.map((a) => (a.alias === 'A1' ? { ...a, maxTargets: 2 } : a)),
        };
      },
      encounterStart: () => {
        started = true;
        return null;
      },
    };
    const engine = createEngine({ system, initialState: createInitialState({ seed: 1 }) });
    engine.commit('setup', [
      { type: 'entity.spawned', entity: makeEntity('hero') },
      { type: 'entity.spawned', entity: makeEntity('rat_1') },
    ]);
    const orchestrator = createOrchestrator({
      engine,
      system,
      llm: createScriptedLlmClient([{ text: 'Done.' }]),
      actorId: 'hero',
    });
    await orchestrator.runAction({
      actorId: 'hero',
      actionAlias: 'A1',
      targetAlias: null,
      targetAliases: ['T1'],
    });
    expect(started).toBe(true);
  });

  it('P0-5: undo, redo, and slash commands clear pending spawn clarification', async () => {
    const base = createFakeSystem();
    const system: RuleSystem = {
      ...base,
      resolveSpawn: (_state, req) => {
        if (req.query === 'dragon') {
          return {
            status: 'ambiguous',
            query: 'dragon',
            candidates: [
              { id: 'red-dragon', name: 'Red Dragon' },
              { id: 'gold-dragon', name: 'Gold Dragon' },
            ],
          };
        }
        return {
          status: 'matched',
          entities: [makeEntity(`${req.query}_1`)],
          facts: [{ key: 'spawn', text: `spawned ${req.query}` }],
        };
      },
    };
    const engine = createEngine({ system, initialState: createInitialState({ seed: 1 }) });
    engine.commit('hero', [{ type: 'entity.spawned', entity: makeEntity('hero') }]);
    const llm = createScriptedLlmClient([
      {
        text: JSON.stringify({
          ...baseIntent,
          spawn1Query: 'rat',
          spawn1Count: 1,
          spawn1Attitude: 'hostile',
        }),
      },
      { text: 'A rat appears.' },
      {
        text: JSON.stringify({
          ...baseIntent,
          spawn1Query: 'dragon',
          spawn1Count: 1,
          spawn1Attitude: 'hostile',
        }),
      },
      // After /undo, replying "red dragon" must call readIntent again (not replay pending).
      { text: JSON.stringify({ ...baseIntent, spawnIsNew: false }) },
    ]);
    const orchestrator = createOrchestrator({ engine, system, llm, actorId: 'hero' });
    await orchestrator.runTurn('A rat.');
    const clarify = await orchestrator.runTurn('A dragon.');
    expect(clarify.status).toBe('clarify');
    orchestrator.undoTurn();
    const after = await orchestrator.runTurn('red dragon');
    expect(after.status).toBe('none');
    expect(after.logEntry.prompts).toHaveLength(1);
    expect(engine.state.entities['red-dragon_1']).toBeUndefined();
  });

  it('P1-3 + P1-4: outcomeLines uses Fact.hostile and ignores 0-damage immunity facts', () => {
    const state = createInitialState({ seed: 1 });
    const lines = outcomeLines(
      [
        {
          key: 'npc_attack',
          text: 'Dragon (Fire Breath): 18 vs AC 12, hit',
          source: 'dragon_1',
          targetIds: ['hero'],
          hostile: true,
        },
        {
          key: 'damage',
          text: '0 fire (immunity)',
          source: 'dragon_1',
          targetIds: ['hero'],
          hostile: true,
        },
      ],
      state,
      'hero',
    );
    expect(lines.some((l) => /You take no damage/.test(l))).toBe(true);
    expect(lines.some((l) => /Nobody is wounded/.test(l))).toBe(true);
  });
});
