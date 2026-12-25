import { createScriptedLlmClient, type LlmClient } from '@iron-scribe/llm';
import { loadCatalog } from '@iron-scribe/system-dnd5e-2024';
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

function counting(client: LlmClient): LlmClient & { calls: () => number } {
  let calls = 0;
  return {
    calls: () => calls,
    generateObject: (request) => {
      calls += 1;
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
