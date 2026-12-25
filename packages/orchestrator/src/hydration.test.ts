import { createEngine, createInitialState } from '@iron-scribe/engine-core';
import { createFakeSystem, makeEntity } from '@iron-scribe/engine-core/testing';
import { createScriptedLlmClient } from '@iron-scribe/llm';
import { describe, expect, it } from 'vitest';

import { createOrchestrator, type SessionSnapshot } from './index.js';

describe('session snapshot export', () => {
  it('exports exact versioned snapshot keys, original seed type, and active commits without secrets or internal state', async () => {
    const system = createFakeSystem();
    const seed = '0042';
    const engine = createEngine({ system, initialState: createInitialState({ seed }) });
    engine.commit('hero', [{ type: 'entity.spawned', entity: makeEntity('hero') }]);
    const llm = createScriptedLlmClient([
      { text: 'Two rats.' },
      { text: 'Poked rat 1.' },
      { text: 'Poked rat 2.' },
      { text: 'Another rat.' },
    ]);
    const orchestrator = createOrchestrator({ engine, system, llm, actorId: 'hero' });

    await orchestrator.runSpawn({ query: 'rat', count: 2, attitude: 'hostile' });
    await orchestrator.runAction({ actorId: 'hero', actionAlias: 'A1', targetAlias: 'T1' });
    await orchestrator.runAction({ actorId: 'hero', actionAlias: 'A1', targetAlias: 'T2' });

    // Undo T2 -> lastTargetId should be rat_1, and redo commits must NOT be exported.
    orchestrator.undoTurn();
    const afterUndo: SessionSnapshot = orchestrator.exportSession(seed);
    expect(Object.keys(afterUndo).sort()).toEqual([
      'actorId',
      'commits',
      'lastTargetId',
      'logs',
      'seed',
      'version',
    ]);
    expect(afterUndo.version).toBe(1);
    expect(afterUndo.seed).toBe('0042');
    expect(typeof afterUndo.seed).toBe('string');
    expect(afterUndo.actorId).toBe('hero');
    expect(afterUndo.lastTargetId).toBe('rat_1');
    expect(afterUndo.commits).toHaveLength(engine.commits.length);
    // Append-only display log still has all 3 turns even though turn 3 was undone.
    expect(afterUndo.logs).toHaveLength(3);

    // Redo T2 -> lastTargetId should be rat_2.
    orchestrator.redoTurn();
    const afterRedo = orchestrator.exportSession(seed);
    expect(afterRedo.lastTargetId).toBe('rat_2');
    expect(afterRedo.commits).toHaveLength(engine.commits.length);

    // Further play must not mutate the previously exported snapshot.
    const serializedBefore = JSON.stringify(afterRedo);
    await orchestrator.runSpawn({ query: 'rat', count: 1, attitude: 'hostile' });
    expect(JSON.stringify(afterRedo)).toBe(serializedBefore);

    // No raw state, RNG cursor, pending state, history stacks, or credentials.
    const parsed = JSON.parse(serializedBefore) as Record<string, unknown>;
    expect(parsed).not.toHaveProperty('state');
    expect(parsed).not.toHaveProperty('rng');
    expect(parsed).not.toHaveProperty('redo');
    expect(parsed).not.toHaveProperty('pending');
    expect(parsed).not.toHaveProperty('pendingClarification');
    expect(parsed).not.toHaveProperty('undoStack');
    expect(parsed).not.toHaveProperty('redoStack');
    expect(parsed).not.toHaveProperty('llm');
    expect(parsed).not.toHaveProperty('headers');
    expect(parsed).not.toHaveProperty('apiKey');
    expect(parsed).not.toHaveProperty('env');
  });
});
