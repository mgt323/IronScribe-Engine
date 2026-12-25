import { createScriptedLlmClient, type LlmClient } from '@iron-scribe/llm';
import {
  loadCatalog,
  monsterToEntity,
  readEncounter,
  readHitDiceUsed,
  readSlotsUsed,
  readUsage,
} from '@iron-scribe/system-dnd5e-2024';
import { describe, expect, it } from 'vitest';

import { ARCHETYPE_LABEL } from './archetypes.js';
import {
  createCliSession,
  defaultAdventurerSheet,
  defaultSorcererSheet,
  handleCliLine,
  type CliSession,
  type LineWriter,
} from './index.js';

const catalog = loadCatalog();

function writer(): LineWriter & { text: () => string } {
  let text = '';
  return {
    write(chunk: string) {
      text += chunk;
    },
    text: () => text,
  };
}

function counting(client: LlmClient): LlmClient & { calls: () => number; objects: () => number } {
  let calls = 0;
  let objects = 0;
  return {
    calls: () => calls,
    objects: () => objects,
    generateObject: (request) => {
      calls += 1;
      objects += 1;
      return client.generateObject(request);
    },
    generateText: (request) => {
      calls += 1;
      return client.generateText(request);
    },
    streamText: (request) => {
      calls += 1;
      return client.streamText(request);
    },
  };
}

function openSession(narrations: string[] = []) {
  const llm = counting(createScriptedLlmClient(narrations.map((text) => ({ text }))));
  const session = createCliSession({
    seed: '8d-cli-rest',
    character: defaultAdventurerSheet(),
    characterName: 'Nyx',
    llm,
    catalog,
  });
  return { session, llm };
}

function historyOf(session: CliSession) {
  return {
    commits: session.orchestrator.engine.commits.length,
    undo: session.orchestrator.canUndoTurn,
    logs: session.orchestrator.logs.length,
  };
}

describe('CLI rest presets (8D.01)', () => {
  it('stores Rogue hitDie 8 and Sorcerer hitDie 6 without changing HP maxima or labels', () => {
    const rogue = defaultAdventurerSheet();
    const sorcerer = defaultSorcererSheet();
    expect(rogue.hitDie).toBe(8);
    expect(sorcerer.hitDie).toBe(6);
    expect(rogue.hpMax).toBe(10);
    expect(sorcerer.hpMax).toBe(8);
    expect(ARCHETYPE_LABEL.rogue.hitDie).toBe('d8');
    expect(ARCHETYPE_LABEL.sorcerer.hitDie).toBe('d6');
  });
});

describe('/rest parse and dispatch (8D.07)', () => {
  it('runs short and long rests, including omitted dice, whitespace, and /help', async () => {
    const { session } = openSession(['Rest.', 'Rest.', 'Rest.', 'Rest.']);
    const out = writer();
    await handleCliLine(session, '/rest short', out);
    await handleCliLine(session, '/rest short 0', out);
    await handleCliLine(session, '  /rest   short   1  ', out);
    await handleCliLine(session, '/rest long', out);
    expect(session.orchestrator.logs.filter((entry) => entry.status === 'resolved')).toHaveLength(
      4,
    );
    expect(
      session.orchestrator.engine.commits.filter(
        (commit) => commit.procedure?.kind === 'shortRest',
      ),
    ).toHaveLength(3);
    expect(
      session.orchestrator.engine.commits.some((commit) => commit.procedure?.kind === 'longRest'),
    ).toBe(true);
    const help = writer();
    await handleCliLine(session, '/help', help);
    expect(help.text()).toContain('/rest');
  });

  it('prints usage for invalid syntax and makes no call, commit, or history entry', async () => {
    const { session, llm } = openSession();
    const before = historyOf(session);
    const cases: Array<[string, string]> = [
      ['/rest short -1', 'Usage: /rest short [n]'],
      ['/rest short 1.5', 'Usage: /rest short [n]'],
      ['/rest short 1x', 'Usage: /rest short [n]'],
      ['/rest short 1e2', 'Usage: /rest short [n]'],
      ['/rest short 9007199254740992', 'Usage: /rest short [n]'],
      ['/rest short 1 2', 'Usage: /rest short [n]'],
      ['/rest long 1', 'Usage: /rest long'],
      ['/rest', 'Usage: /rest short [n]'],
      ['/rest nap', 'Usage: /rest short [n]'],
    ];
    for (const [line, usage] of cases) {
      const out = writer();
      await handleCliLine(session, line, out);
      expect(out.text()).toContain(usage);
      if (line === '/rest' || line === '/rest nap') {
        expect(out.text()).toContain('Usage: /rest long');
      }
    }
    expect(historyOf(session)).toEqual(before);
    expect(llm.calls()).toBe(0);
  });
});

describe('/rest refusal, narration and history (8D.08)', () => {
  it('refuses rest during an encounter, then succeeds after a fixture endEncounter', async () => {
    const { session, llm } = openSession(['You rest.']);
    const engine = session.orchestrator.engine;
    const goblin = catalog.monsters.get('goblin-warrior');
    if (!goblin) throw new Error('missing goblin');
    const foe = monsterToEntity(goblin, 'goblin_1');
    engine.commit('setup', [
      {
        type: 'entity.spawned',
        entity: {
          ...foe,
          hp: { current: 0, max: foe.hp.max },
          system: { ...foe.system, attitude: 'hostile' },
        },
      },
      {
        type: 'state.systemDataSet',
        key: 'encounter',
        value: {
          round: 1,
          turnIndex: 0,
          acted: [],
          order: [
            { entityId: 'hero', total: 15 },
            { entityId: 'goblin_1', total: 10 },
          ],
        },
      },
    ]);
    const before = historyOf(session);
    const shortOut = writer();
    await handleCliLine(session, '/rest short', shortOut);
    const longOut = writer();
    await handleCliLine(session, '/rest long', longOut);
    expect(shortOut.text()).toContain('Cannot rest right now');
    expect(longOut.text()).toContain('Cannot rest right now');
    expect(historyOf(session)).toEqual(before);
    expect(llm.calls()).toBe(0);
    expect(
      session.orchestrator.logs.some((entry) =>
        entry.facts.some((fact) => fact.key === 'npc_attack'),
      ),
    ).toBe(false);

    engine.runProcedure('end encounter', { kind: 'endEncounter' });
    expect(readEncounter(engine.state)).toBeNull();
    const restOut = writer();
    await handleCliLine(session, '/rest short 0', restOut);
    expect(session.orchestrator.logs.at(-1)?.status).toBe('resolved');
    expect(session.orchestrator.canUndoTurn).toBe(true);
  });

  it('prints Not enough Hit Dice remaining and leaves history intact', async () => {
    const { session, llm } = openSession();
    const before = historyOf(session);
    const out = writer();
    await handleCliLine(session, '/rest short 2', out);
    expect(out.text()).toContain('Not enough Hit Dice remaining');
    expect(historyOf(session)).toEqual(before);
    expect(llm.calls()).toBe(0);
  });

  it('narrates short then long rest, preserves then restores resources, and undoes cleanly', async () => {
    const llm = counting(
      createScriptedLlmClient([{ text: 'A short rest.' }, { text: 'A long rest.' }]),
    );
    const session = createCliSession({
      seed: '8d-cli-recover',
      character: defaultSorcererSheet(),
      characterName: 'Mira',
      llm,
      catalog,
    });
    const engine = session.orchestrator.engine;
    engine.commit('deplete', [
      { type: 'entity.damaged', entityId: 'hero', amount: 3 },
      { type: 'entity.systemDataSet', entityId: 'hero', key: 'spellSlotsUsed', value: { '1': 1 } },
      {
        type: 'entity.systemDataSet',
        entityId: 'hero',
        key: 'usage',
        value: { expended: [], counts: { 'feature:innate-sorcery': 2 } },
      },
    ]);
    const start = {
      state: structuredClone(engine.state),
      rng: engine.state.rng,
    };
    const shortOut = writer();
    await handleCliLine(session, '/rest short 1', shortOut);
    const afterShort = {
      state: structuredClone(engine.state),
      rng: engine.state.rng,
    };
    const shortCommit = engine.commits.at(-1);
    expect(shortCommit?.procedure).toEqual({
      kind: 'shortRest',
      actorId: 'hero',
      hitDiceToSpend: 1,
    });
    expect(shortOut.text()).toContain('A short rest.');
    expect(shortOut.text()).toMatch(/Short Rest/);
    expect(readSlotsUsed(engine.state.entities['hero']!)).toEqual({ '1': 1 });
    expect(readUsage(engine.state.entities['hero']!).counts['feature:innate-sorcery']).toBe(2);

    const longOut = writer();
    await handleCliLine(session, '/rest long', longOut);
    const afterLong = {
      state: structuredClone(engine.state),
      rng: engine.state.rng,
    };
    expect(engine.commits.at(-1)?.procedure).toEqual({ kind: 'longRest', actorId: 'hero' });
    expect(longOut.text()).toContain('A long rest.');
    expect(readSlotsUsed(engine.state.entities['hero']!)).toEqual({});
    expect(
      readUsage(engine.state.entities['hero']!).counts['feature:innate-sorcery'],
    ).toBeUndefined();
    expect(engine.state.entities['hero']?.hp.current).toBe(engine.state.entities['hero']?.hp.max);
    expect(readHitDiceUsed(engine.state.entities['hero']!)).toBe(0);
    expect(session.orchestrator.logs.filter((entry) => entry.status === 'resolved')).toHaveLength(
      2,
    );
    expect(llm.objects()).toBe(0);

    const logOut = writer();
    await handleCliLine(session, '/log', logOut);
    expect(logOut.text()).toContain('/rest short 1');
    expect(logOut.text()).toContain('/rest long');

    const calls = llm.calls();
    await handleCliLine(session, '/undo', writer());
    expect(engine.state).toEqual(afterShort.state);
    expect(engine.state.rng).toEqual(afterShort.rng);
    await handleCliLine(session, '/undo', writer());
    expect(engine.state).toEqual(start.state);
    expect(engine.state.rng).toEqual(start.rng);
    await handleCliLine(session, '/redo', writer());
    expect(engine.state).toEqual(afterShort.state);
    await handleCliLine(session, '/redo', writer());
    expect(engine.state).toEqual(afterLong.state);
    expect(engine.state.rng).toEqual(afterLong.rng);
    expect(llm.calls()).toBe(calls);
  });

  it('undoes a zero-die rest that still ran cleanup', async () => {
    const { session } = openSession(['Cleanup rest.']);
    const engine = session.orchestrator.engine;
    engine.commit('spend', [
      {
        type: 'entity.systemDataSet',
        entityId: 'hero',
        key: 'usage',
        value: { expended: [], counts: { 'feature:innate-sorcery': 1 } },
      },
    ]);
    const before = structuredClone(engine.state);
    await handleCliLine(session, '/rest short 0', writer());
    expect(session.orchestrator.canUndoTurn).toBe(true);
    await handleCliLine(session, '/undo', writer());
    expect(engine.state).toEqual(before);
  });
});
