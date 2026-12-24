import { createScriptedLlmClient, type LlmClient } from '@iron-scribe/llm';
import {
  Character,
  loadCatalog,
  monsterToEntity,
  readEncounter,
  type EncounterState,
} from '@iron-scribe/system-dnd5e-2024';
import { describe, expect, it } from 'vitest';

import {
  createCliSession,
  defaultAdventurerSheet,
  handleCliLine,
  type CliSession,
  type LineWriter,
} from './index.js';

const catalog = loadCatalog();

function monsterTemplate(id: string) {
  const template = catalog.monsters.get(id);
  if (!template) throw new Error(`missing ${id}`);
  return template;
}

function healerSheet() {
  return Character.parse({
    level: 1,
    abilities: { str: 10, dex: 10, con: 14, int: 10, wis: 16, cha: 10 },
    saveProficiencies: [],
    skillProficiencies: [],
    weaponProficiencies: ['simple'],
    weapons: ['dagger'],
    armor: null,
    shield: false,
    hpMax: 20,
    spellcastingAbility: 'wis',
    cantrips: ['fire-bolt'],
    preparedSpells: ['healing-word', 'magic-missile'],
    spellSlots: { '1': 2 },
  });
}

const intent = (value: Record<string, unknown>) => JSON.stringify(value);
const idle = {
  spawnIsNew: false,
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

function aliasOf(session: CliSession, actionId: string): string {
  const action = session.orchestrator.engine
    .menu(session.actorId)
    .actions.find((entry) => entry.actionId === actionId);
  if (!action) throw new Error(`not on the menu: ${actionId}`);
  return action.alias;
}

function targetOf(session: CliSession, entityId: string): string {
  const target = session.orchestrator.engine
    .menu(session.actorId)
    .targets.find((entry) => entry.entityId === entityId);
  if (!target) throw new Error(`not a target: ${entityId}`);
  return target.alias;
}

function snapshot(session: CliSession) {
  const engine = session.orchestrator.engine;
  return {
    state: structuredClone(engine.state),
    rng: engine.state.rng,
    menu: structuredClone(engine.menu(session.actorId)),
    logs: session.orchestrator.logs.filter((entry) => entry.status === 'resolved').length,
  };
}

function narrate(steps: { text: string }[]): void {
  steps.push({ text: 'The moment settles.' });
}

function tough(id: string, hp = 500) {
  const base = monsterToEntity(monsterTemplate('ogre'), id);
  return {
    ...base,
    hp: { current: hp, max: hp },
    system: { ...base.system, attitude: 'hostile' },
  };
}

function healerFight(options: { nearbyWolf?: boolean; ogreHp?: number } = {}) {
  const steps: { text: string }[] = [];
  const llm = counting(createScriptedLlmClient(steps));
  const session = createCliSession({
    seed: '8b-heal',
    character: healerSheet(),
    characterName: 'Mira',
    llm,
    catalog,
  });
  const engine = session.orchestrator.engine;
  const hero = engine.state.entities['hero'];
  if (!hero) throw new Error('missing hero');
  engine.commit('setup', [
    { type: 'entity.spawned', entity: tough('ogre_1', options.ogreHp ?? 500) },
    ...(options.nearbyWolf
      ? [
          {
            type: 'entity.spawned' as const,
            entity: {
              ...monsterToEntity(monsterTemplate('wolf'), 'wolf_1'),
              proximity: 'nearby' as const,
              system: {
                ...monsterToEntity(monsterTemplate('wolf'), 'wolf_1').system,
                attitude: 'hostile',
              },
            },
          },
        ]
      : []),
    { type: 'entity.damaged', entityId: 'hero', amount: 8 },
    {
      type: 'state.systemDataSet',
      key: 'encounter',
      value: {
        round: 1,
        turnIndex: 0,
        acted: [],
        order: [
          { entityId: 'hero', total: 15 },
          { entityId: 'ogre_1', total: 10 },
        ],
      } satisfies EncounterState as never,
    },
  ]);
  return { session, engine, steps, llm };
}

describe('multi-step combat through the CLI (8B.08)', () => {
  it('keeps the healer on the same turn after Healing Word, then lets the NPC answer', async () => {
    const { session, engine, steps, llm } = healerFight();
    const start = snapshot(session);
    narrate(steps);
    const out = writer();
    await handleCliLine(session, `/act ${aliasOf(session, 'spell:healing-word:self')}`, out);
    const mid = snapshot(session);
    expect(readEncounter(engine.state)).toMatchObject({ round: 1, turnIndex: 0 });
    expect(readEncounter(engine.state)?.order[0]?.entityId).toBe('hero');
    expect(engine.menu('hero').turnBudget).toEqual({
      action: true,
      bonus: false,
      canEndTurn: true,
    });
    expect(
      engine.menu('hero').actions.some((action) => action.actionId === 'spell:magic-missile'),
    ).toBe(false);
    expect(session.orchestrator.logs.at(-1)?.facts.some((fact) => fact.key === 'npc_attack')).toBe(
      false,
    );

    narrate(steps);
    await handleCliLine(
      session,
      `/act ${aliasOf(session, 'weapon:dagger')} ${targetOf(session, 'ogre_1')}`,
      out,
    );
    const end = snapshot(session);
    expect(session.orchestrator.logs.at(-1)?.facts.some((fact) => fact.key === 'npc_attack')).toBe(
      true,
    );
    expect(engine.menu('hero').turnBudget).toEqual({
      action: true,
      bonus: true,
      canEndTurn: true,
    });
    expect(mid.logs).toBe(start.logs + 1);
    expect(end.logs).toBe(mid.logs + 1);

    const calls = llm.calls();
    session.orchestrator.undoTurn();
    expect(engine.state).toEqual(mid.state);
    expect(engine.state.rng).toEqual(mid.rng);
    expect(engine.menu('hero')).toEqual(mid.menu);
    session.orchestrator.undoTurn();
    expect(engine.state).toEqual(start.state);
    expect(engine.state.rng).toEqual(start.rng);
    session.orchestrator.redoTurn();
    expect(engine.state).toEqual(mid.state);
    session.orchestrator.redoTurn();
    expect(engine.state).toEqual(end.state);
    expect(llm.calls()).toBe(calls);
  });

  it('ends the turn from /act End Turn and from free text, and ignores mid-turn flavor', async () => {
    const { session, engine, steps, llm } = healerFight();
    const out = writer();
    narrate(steps);
    await handleCliLine(
      session,
      `/act ${aliasOf(session, 'weapon:dagger')} ${targetOf(session, 'ogre_1')}`,
      out,
    );
    expect(engine.menu('hero').turnBudget?.bonus).toBe(true);
    const beforeEnd = snapshot(session);
    narrate(steps);
    await handleCliLine(session, `/act ${aliasOf(session, 'combat:end-turn')}`, out);
    expect(session.orchestrator.logs.at(-1)?.facts.some((fact) => fact.key === 'turn')).toBe(true);
    expect(readEncounter(engine.state)?.round).toBeGreaterThanOrEqual(1);
    expect(engine.menu('hero').turnBudget?.action).toBe(true);

    session.orchestrator.undoTurn();
    expect(engine.state).toEqual(beforeEnd.state);

    const calls = llm.calls();
    const flavor = snapshot(session);
    steps.push({ text: intent({ ...idle, wantsAction: false }) });
    await handleCliLine(session, 'I grip my holy symbol and wait.', out);
    expect(engine.state).toEqual(flavor.state);
    expect(engine.state.rng).toEqual(flavor.rng);
    expect(session.orchestrator.canUndoTurn).toBe(true);
    expect(llm.calls()).toBe(calls + 1);

    const endAlias = aliasOf(session, 'combat:end-turn');
    steps.push({ text: intent({ ...idle, wantsAction: true }) });
    steps.push({
      text: JSON.stringify({
        kind: 'action',
        actionAlias: endAlias,
        targetAlias: null,
        secondaryTargetAlias: null,
        tertiaryTargetAlias: null,
      }),
    });
    narrate(steps);
    await handleCliLine(session, 'I end my turn', out);
    expect(
      session.orchestrator.logs.at(-1)?.facts.some((fact) => /ends their turn/.test(fact.text)),
    ).toBe(true);
  });

  it('a default Rogue still auto-ends after one attack', async () => {
    const steps: { text: string }[] = [{ text: 'Steel rings.' }];
    const session = createCliSession({
      seed: '8b-rogue',
      character: { ...defaultAdventurerSheet(), hpMax: 200 },
      characterName: 'Nyx',
      llm: createScriptedLlmClient(steps),
      catalog,
    });
    const engine = session.orchestrator.engine;
    engine.commit('setup', [
      { type: 'entity.spawned', entity: tough('ogre_1') },
      {
        type: 'state.systemDataSet',
        key: 'encounter',
        value: {
          round: 1,
          turnIndex: 0,
          acted: [],
          order: [
            { entityId: 'hero', total: 15 },
            { entityId: 'ogre_1', total: 10 },
          ],
        } satisfies EncounterState as never,
      },
    ]);
    const out = writer();
    await handleCliLine(
      session,
      `/act ${aliasOf(session, 'weapon:dagger')} ${targetOf(session, 'ogre_1')}`,
      out,
    );
    expect(session.orchestrator.logs.at(-1)?.facts.some((fact) => fact.key === 'npc_attack')).toBe(
      true,
    );
    expect(engine.menu('hero').turnBudget?.action).toBe(true);
  });

  it('an unknown alias after step one leaves state and the undo stack unchanged', async () => {
    const { session, engine, steps } = healerFight();
    const start = snapshot(session);
    narrate(steps);
    const out = writer();
    await handleCliLine(session, `/act ${aliasOf(session, 'spell:healing-word:self')}`, out);
    const mid = snapshot(session);
    const failed = writer();
    await handleCliLine(session, '/act A999', failed);
    expect(failed.text()).toContain('Unknown action alias: A999');
    expect(engine.state).toEqual(mid.state);
    expect(engine.state.rng).toEqual(mid.rng);
    expect(engine.menu('hero')).toEqual(mid.menu);
    await handleCliLine(session, '/undo', writer());
    expect(engine.state).toEqual(start.state);
    expect(engine.state.rng).toEqual(start.rng);
  });

  it('ends combat when the last hostile falls, and pulls in a nearby hostile without a second Action', async () => {
    const alone = healerFight({ ogreHp: 1 });
    narrate(alone.steps);
    await handleCliLine(
      alone.session,
      `/act ${aliasOf(alone.session, 'weapon:dagger')} ${targetOf(alone.session, 'ogre_1')}`,
      writer(),
    );
    expect(readEncounter(alone.engine.state)).toBeNull();

    const reinforced = healerFight({ ogreHp: 1, nearbyWolf: true });
    narrate(reinforced.steps);
    await handleCliLine(
      reinforced.session,
      `/act ${aliasOf(reinforced.session, 'weapon:dagger')} ${targetOf(reinforced.session, 'ogre_1')}`,
      writer(),
    );
    const encounter = readEncounter(reinforced.engine.state);
    expect(encounter?.order[encounter.turnIndex]?.entityId).toBe('hero');
    expect(encounter?.turnActionUsed).toBe(true);
    expect(reinforced.engine.state.entities['wolf_1']?.proximity).toBe('engaged');
    expect(reinforced.engine.menu('hero').actions.some((action) => action.cost === 'action')).toBe(
      false,
    );
    expect(reinforced.engine.menu('hero').turnBudget?.bonus).toBe(true);
  });
});

describe('/end (8B.10)', () => {
  it('matches /act End Turn on a fresh turn and after an Action, including undo and redo', async () => {
    const viaEnd = healerFight();
    const viaAct = healerFight();
    narrate(viaEnd.steps);
    narrate(viaAct.steps);
    const endOut = writer();
    const actOut = writer();
    await handleCliLine(viaEnd.session, '/end', endOut);
    await handleCliLine(
      viaAct.session,
      `/act ${aliasOf(viaAct.session, 'combat:end-turn')}`,
      actOut,
    );
    expect(viaEnd.engine.state).toEqual(viaAct.engine.state);
    expect(viaEnd.session.orchestrator.logs.at(-1)?.facts).toEqual(
      viaAct.session.orchestrator.logs.at(-1)?.facts,
    );
    expect(viaEnd.session.orchestrator.logs.at(-1)?.narration).toBe(
      viaAct.session.orchestrator.logs.at(-1)?.narration,
    );
    expect(endOut.text()).toBe(actOut.text());

    const afterAction = healerFight();
    narrate(afterAction.steps);
    await handleCliLine(
      afterAction.session,
      `/act ${aliasOf(afterAction.session, 'weapon:dagger')} ${targetOf(afterAction.session, 'ogre_1')}`,
      writer(),
    );
    const mid = snapshot(afterAction.session);
    narrate(afterAction.steps);
    await handleCliLine(afterAction.session, '/end', writer());
    const ended = snapshot(afterAction.session);
    expect(ended.state).not.toEqual(mid.state);
    await handleCliLine(afterAction.session, '/undo', writer());
    expect(afterAction.engine.state).toEqual(mid.state);
    await handleCliLine(afterAction.session, '/redo', writer());
    expect(afterAction.engine.state).toEqual(ended.state);
  });

  it('refuses /end outside combat or when the hero cannot act', async () => {
    const steps: { text: string }[] = [];
    const llm = counting(createScriptedLlmClient(steps));
    const open = createCliSession({
      seed: '8b-open',
      character: healerSheet(),
      characterName: 'Mira',
      llm,
      catalog,
    });
    const before = snapshot(open);
    const calls = llm.calls();
    const refused = writer();
    await handleCliLine(open, '/end', refused);
    expect(refused.text()).toBe('Not your turn to end\n');
    expect(open.orchestrator.engine.state).toEqual(before.state);
    expect(open.orchestrator.engine.state.rng).toEqual(before.rng);
    expect(open.orchestrator.canUndoTurn).toBe(false);
    expect(llm.calls()).toBe(calls);

    const down = healerFight();
    const hero = down.engine.state.entities['hero'];
    if (!hero) throw new Error('missing hero');
    down.engine.commit('stun', [
      {
        type: 'entity.systemDataSet',
        entityId: 'hero',
        key: 'conditions',
        value: { ids: ['incapacitated'], exhaustion: 0 },
      },
    ]);
    const stunned = snapshot(down.session);
    const stunnedCalls = down.llm.calls();
    const stunnedOut = writer();
    await handleCliLine(down.session, '/end', stunnedOut);
    expect(stunnedOut.text()).toBe('Not your turn to end\n');
    expect(down.engine.state).toEqual(stunned.state);
    expect(down.engine.state.rng).toEqual(stunned.rng);
    expect(
      down.session.orchestrator.logs.filter((entry) => entry.status === 'resolved'),
    ).toHaveLength(stunned.logs);
    expect(down.llm.calls()).toBe(stunnedCalls);
  });
});
