import { createScriptedLlmClient, type LlmClient } from '@iron-scribe/llm';
import {
  buildDndUiView,
  hiddenStealthDc,
  loadCatalog,
  readConditions,
  readEncounter,
} from '@iron-scribe/system-dnd5e-2024';
import { describe, expect, it } from 'vitest';

import { createCliSession, defaultAdventurerSheet } from './index.js';

const catalog = loadCatalog();
const SEED = 'hide-7c';

const intent = (value: Record<string, unknown>) => JSON.stringify(value);
const idle = {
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

const decision = (value: Record<string, unknown>) => JSON.stringify(value);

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

describe('Stage 7C chain', () => {
  it('replays nearby spawn, clarification, Hide and a hidden opening attack', async () => {
    const scripted = createScriptedLlmClient([
      {
        text: intent({
          ...idle,
          spawn1Query: 'wolf',
          spawn1Count: 1,
          spawn1Attitude: 'hostile',
          spawn1Proximity: 'engaged',
          spawn2Query: 'dragon',
          spawn2Count: 1,
          spawn2Attitude: 'neutral',
          spawn2Proximity: 'nearby',
        }),
      },
      { text: 'A wolf and a dragon take their places.' },
      {
        text: intent({
          ...idle,
          spawnIsNew: false,
          checkAbility: 'dex',
          checkSkill: 'stealth',
          wantsAction: false,
        }),
      },
      { text: 'You melt into the brush.' },
      {
        text: intent({
          ...idle,
          spawnIsNew: false,
          wantsAction: true,
        }),
      },
      {
        text: decision({
          kind: 'action',
          actionAlias: 'A1',
          targetAlias: 'T1',
          secondaryTargetAlias: null,
          tertiaryTargetAlias: null,
        }),
      },
      { text: 'Steel flashes from hiding.' },
    ]);
    const llm = counting(scripted);
    const session = createCliSession({
      seed: SEED,
      character: defaultAdventurerSheet(),
      characterName: 'Nyx',
      llm,
      catalog,
    });
    const engine = session.orchestrator.engine;
    const startCommits = engine.commits.length;
    const startRng = engine.state.rng;

    const asked = await session.orchestrator.runTurn(
      'A wolf growls in front of me while a dragon watches from afar.',
    );
    expect(asked.status).toBe('clarify');
    expect(asked.clarification?.reason).toBe('ambiguous_spawn');
    expect(asked.clarification?.candidates.map((c) => c.name)).toContain('Adult Red Dragon');
    expect(Object.keys(engine.state.entities)).toEqual(['hero']);
    expect(engine.commits).toHaveLength(startCommits);
    expect(engine.state.rng).toEqual(startRng);

    const spawned = await session.orchestrator.runTurn('Adult Red Dragon');
    expect(spawned.status).toBe('resolved');
    expect(spawned.commits).toHaveLength(1);
    expect(llm.calls()).toBe(2);
    const wolf = engine.state.entities['wolf_1'];
    const dragon = engine.state.entities['adult_red_dragon_1'];
    expect(wolf?.proximity).toBe('engaged');
    expect(dragon?.proximity).toBe('nearby');
    const ui = buildDndUiView(engine.state, 'hero', catalog);
    expect(ui.engaged.find((entry) => entry.id === 'wolf_1')?.attitude).toBe('hostile');
    expect(ui.nearby.find((entry) => entry.id === 'adult_red_dragon_1')?.attitude).toBe('neutral');
    expect(engine.menu('hero').targets.map((t) => t.entityId)).toEqual(['wolf_1']);
    expect(readEncounter(engine.state)).toBeNull();

    const hidden = await session.orchestrator.runTurn('I hide from the wolf.');
    expect(
      hidden.facts.some((fact) => fact.key === 'hide' && /hides \(Stealth/.test(fact.text)),
    ).toBe(true);
    const heroHidden = engine.state.entities['hero'];
    if (!heroHidden) throw new Error('missing hero');
    const stealthDc = hiddenStealthDc(heroHidden);
    expect(stealthDc).not.toBeNull();
    expect(stealthDc).toBeGreaterThan(15);
    expect(readConditions(heroHidden).ids).toContain('invisible');

    const preAttack = structuredClone(engine.state);
    const preRng = engine.state.rng;
    const preCommits = structuredClone(engine.commits);
    const callsBeforeAttack = llm.calls();

    const attack = await session.orchestrator.runTurn(
      'I leap out and stab the wolf with my dagger.',
    );
    expect(llm.calls()).toBe(callsBeforeAttack + 3);
    const init = attack.facts.filter((fact) => fact.key === 'initiative').map((fact) => fact.text);
    expect(init.some((text) => text.startsWith('Nyx ') && text.includes('(advantage)'))).toBe(true);
    expect(init.some((text) => text.startsWith('Wolf ') && text.includes('(disadvantage)'))).toBe(
      true,
    );
    expect(init.some((text) => /dragon/i.test(text))).toBe(false);
    expect(attack.facts.some((fact) => fact.key === 'attack')).toBe(true);
    const heroAfter = engine.state.entities['hero'];
    if (!heroAfter) throw new Error('missing hero');
    expect(hiddenStealthDc(heroAfter)).toBeNull();
    expect(readConditions(heroAfter).ids).not.toContain('invisible');

    const postAttack = structuredClone(engine.state);
    const postCommits = structuredClone(engine.commits);
    const callsAfterAttack = llm.calls();

    session.orchestrator.undoTurn();
    expect(engine.state).toEqual(preAttack);
    expect(engine.state.rng).toEqual(preRng);
    expect(engine.commits).toEqual(preCommits);
    expect(llm.calls()).toBe(callsAfterAttack);

    session.orchestrator.redoTurn();
    expect(engine.state).toEqual(postAttack);
    expect(engine.commits).toEqual(postCommits);
    expect(llm.calls()).toBe(callsAfterAttack);
  });
});
