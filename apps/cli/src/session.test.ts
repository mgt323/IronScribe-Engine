import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createScriptedLlmClient, toFlatJsonSchema } from '@iron-scribe/llm';
import {
  PROJECT_DEFAULT_CHECK_DC,
  buildDndUiView,
  loadCatalog,
  proficiencyBonus,
  readConditions,
  readCreature,
} from '@iron-scribe/system-dnd5e-2024';
import { describe, expect, it } from 'vitest';

import {
  characterIdentitySchema,
  createCliSession,
  defaultAdventurerSheet,
  defaultSorcererSheet,
  formatCharacterSheet,
  handleCliLine,
  hydrateCliSession,
  suggestCharacterIdentity,
  type LineWriter,
} from './index.js';

const intent = (value: Record<string, unknown>) => JSON.stringify(value);
const idle = {
  spawnIsNew: true,
  spawn1Query: null,
  spawn1Count: null,
  spawn1Attitude: null,
  spawn2Query: null,
  spawn2Count: null,
  spawn2Attitude: null,
  spawn3Query: null,
  spawn3Count: null,
  spawn3Attitude: null,
  spawn1Proximity: null,
  spawn2Proximity: null,
  spawn3Proximity: null,
  checkAbility: null,
  checkSkill: null,
  wantsAction: false,
};

function jsonField(raw: string | undefined, key: string): unknown {
  const parsed: unknown = JSON.parse(raw ?? '{}');
  if (typeof parsed !== 'object' || parsed === null || !Object.hasOwn(parsed, key))
    return undefined;
  return (parsed as Record<string, unknown>)[key];
}

function writer(): LineWriter & { text: () => string } {
  let text = '';
  return {
    write(chunk: string) {
      text += chunk;
    },
    text: () => text,
  };
}

describe('cli play', () => {
  it('keeps identity to a name and a backstory', async () => {
    const schema = toFlatJsonSchema('character_identity', characterIdentitySchema);
    expect(schema.jsonSchema['additionalProperties']).toBe(false);
    expect(schema.jsonSchema['required']).toEqual(['name', 'backstory']);
    const llm = createScriptedLlmClient([
      { text: JSON.stringify({ name: 'Nyx', backstory: 'Quiet.' }) },
    ]);
    await expect(suggestCharacterIdentity(llm, 'quiet')).resolves.toEqual({
      name: 'Nyx',
      backstory: 'Quiet.',
    });
  });

  it('plays the armory scene and treats pre-combat stealth as Hide', async () => {
    const catalog = loadCatalog();
    const sheet = defaultAdventurerSheet();
    expect(sheet.hpMax).toBe(10);
    expect(proficiencyBonus(sheet.level)).toBe(2);
    expect(sheet.weapons).toEqual(['dagger', 'shortbow']);
    expect(sheet.skillProficiencies.filter((skill) => skill.expertise)).toHaveLength(2);
    expect(PROJECT_DEFAULT_CHECK_DC).toBe(12);

    const llm = createScriptedLlmClient([
      { text: intent({ ...idle, wantsAction: true }) },
      {
        text: intent({
          ...idle,
          spawn1Query: 'dragon',
          spawn1Count: 1,
          spawn1Attitude: 'neutral',
        }),
      },
      {
        text: intent({
          ...idle,
          spawn1Query: 'goblin warrior',
          spawn1Count: 1,
          spawn1Attitude: 'hostile',
        }),
      },
      { text: 'A goblin warrior is here.' },
      {
        text: intent({
          ...idle,
          checkAbility: 'dex',
          checkSkill: 'stealth',
          wantsAction: true,
        }),
      },
      {
        text: intent({
          kind: 'action',
          actionAlias: 'A1',
          targetAlias: 'T1',
          secondaryTargetAlias: null,
          tertiaryTargetAlias: null,
        }),
      },
      { text: 'Steel flashes.' },
    ]);
    const session = createCliSession({
      seed: 'armory',
      character: sheet,
      characterName: 'Nyx',
      backstory: 'A quiet knife.',
      llm,
      catalog,
    });
    const engine = session.orchestrator.engine;
    const hero = engine.state.entities['hero'];
    if (!hero) throw new Error('missing hero');
    expect(hero.hp).toEqual({ current: 10, max: 10 });
    expect(readCreature(hero, catalog).ac).toBe(14);
    const sheetText = formatCharacterSheet(engine.state, 'hero', catalog, session.backstory);
    expect(sheetText).toContain('Level 1 Rogue');
    expect(sheetText).toContain('Hit Die d8 (1/1 remaining)');
    expect(sheetText).toContain('HP 10/10');
    expect(sheetText).toContain('Rest: short, long');
    expect(sheetText).toContain('Proficiency Bonus +2');
    expect(sheetText).toContain('DEX +5');
    expect(sheetText).toContain('INT +3');
    expect(sheetText).toContain('Stealth (Expertise)');
    expect(sheetText).toContain('Sleight of Hand (Expertise)');
    expect(sheetText).toContain('Perception');
    expect(sheetText).toContain('Investigation');

    const out = writer();
    await handleCliLine(session, 'I stab the goblin.', out);
    const missed = session.orchestrator.logs.at(-1);
    expect(jsonField(missed?.rawResponses[0], 'wantsAction')).toBe(true);
    // No target in the scene: the model is not asked to choose an action.
    expect(missed?.rawResponses).toHaveLength(1);
    expect(missed?.status).toBe('none');
    expect(session.orchestrator.canUndoTurn).toBe(false);

    const clarifyOut = writer();
    await handleCliLine(session, 'I enter the old armory. There is a dragon inside.', clarifyOut);
    expect(session.orchestrator.logs.at(-1)?.status).toBe('clarify');
    expect(clarifyOut.text()).toContain('dragon');
    expect(session.orchestrator.canUndoTurn).toBe(false);
    expect(engine.commits).toHaveLength(1);

    await handleCliLine(session, 'I enter the old armory. There is a goblin warrior inside.', out);
    const goblin = engine.state.entities['goblin_warrior_1'];
    if (!goblin) throw new Error('missing goblin');
    expect(goblin.hp).toEqual({ current: 10, max: 10 });
    expect(readCreature(goblin, catalog).ac).toBe(15);
    const menu = engine.menu('hero');
    expect(menu.actions[0]?.actionId).toBe('weapon:dagger');
    expect(menu.targets[0]?.entityId).toBe('goblin_warrior_1');

    const rngBefore = engine.state.rng;
    await handleCliLine(session, 'I sneak up and stab the goblin.', out);
    const sneak = session.orchestrator.logs.at(-1);
    const told = sneak?.facts.map((fact) => fact.text).join('\n') ?? '';
    expect(told).toMatch(/Stealth \d+ vs DC 15, (success|failure)/);
    expect(told).toMatch(/vs AC 15, (hit|miss|critical hit)/);
    expect(sneak?.commits.some((commit) => commit.request?.actionAlias === 'A1')).toBe(true);
    // The attack roll ends Hide, so Invisible does not survive the turn.
    const after = engine.state.entities['hero'];
    if (!after) throw new Error('missing hero');
    expect(readConditions(after).ids).not.toContain('invisible');
    expect(out.text()).toContain('Steel flashes.');
    const hpAfter = engine.state.entities['goblin_warrior_1']?.hp.current;
    const rngAfter = sneak?.rngAfter;

    await handleCliLine(session, '/undo', out);
    expect(engine.state.entities['goblin_warrior_1']?.hp).toEqual({ current: 10, max: 10 });
    expect(engine.state.rng).toEqual(rngBefore);
    await handleCliLine(session, '/redo', out);
    expect(engine.state.rng).toEqual(rngAfter);
    expect(engine.state.entities['goblin_warrior_1']?.hp.current).toBe(hpAfter);
  });

  it('keeps redo across a clarification and writes a save without credentials', async () => {
    const catalog = loadCatalog();
    const llm = createScriptedLlmClient([
      {
        text: intent({ ...idle, spawn1Query: 'wolf', spawn1Count: 1, spawn1Attitude: 'hostile' }),
      },
      { text: 'A wolf pads in.' },
      {
        text: intent({ ...idle, spawn1Query: 'dragon', spawn1Count: 1, spawn1Attitude: 'hostile' }),
      },
    ]);
    const session = createCliSession({
      seed: 'redo',
      character: defaultAdventurerSheet(),
      characterName: 'Nyx',
      llm,
      catalog,
    });
    const out = writer();
    await handleCliLine(session, 'A wolf.', out);
    expect(session.orchestrator.engine.state.entities['wolf_1']).toBeTruthy();
    await handleCliLine(session, '/undo', out);
    expect(session.orchestrator.canRedoTurn).toBe(true);
    expect(session.orchestrator.engine.state.entities['wolf_1']).toBeUndefined();
    await handleCliLine(session, 'A dragon.', out);
    expect(session.orchestrator.logs.at(-1)?.status).toBe('clarify');
    expect(session.orchestrator.canRedoTurn).toBe(true);
    const status = writer();
    await handleCliLine(session, '/status', status);
    expect(session.orchestrator.canRedoTurn).toBe(true);
    expect(status.text()).toContain('Nyx');
    expect(status.text()).not.toContain('wolf_1');

    const dir = mkdtempSync(join(tmpdir(), 'iron-scribe-'));
    const path = join(dir, 'save.json');
    try {
      // Refuses to save while pendingClarification is active, preserving existing file, redo, and question.
      const sentinel = '{"existing":true}\n';
      writeFileSync(path, sentinel);
      await handleCliLine(session, `/save ${path}`, out);
      expect(out.text()).toContain('pending');
      expect(readFileSync(path, 'utf8')).toBe(sentinel);
      expect(session.orchestrator.canRedoTurn).toBe(true);
      expect(session.orchestrator.pendingClarification).not.toBeNull();

      // /redo clears pending clarification and restores wolf_1; /save now succeeds.
      await handleCliLine(session, '/redo', out);
      expect(session.orchestrator.pendingClarification).toBeNull();
      await handleCliLine(session, `/save ${path}`, out);
      const saved = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
      expect(Object.keys(saved).sort()).toEqual(
        ['archetype', 'backstory', 'characterName', 'snapshot'].sort(),
      );
      expect(saved['characterName']).toBe('Nyx');
      expect(saved['backstory']).toBeNull();
      expect(saved['archetype']).toBe('rogue');
      const snapshot = saved['snapshot'] as Record<string, unknown>;
      expect(Object.keys(snapshot).sort()).toEqual(
        ['actorId', 'commits', 'lastTargetId', 'logs', 'seed', 'version'].sort(),
      );
      expect(snapshot['version']).toBe(1);
      expect(snapshot['seed']).toBe('redo');
      expect(JSON.stringify(saved)).not.toMatch(/apiKey|GEMINI|sk-/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    await expect(handleCliLine(session, '/quit', out)).resolves.toBe(true);
    await handleCliLine(session, '/nope', out);
    expect(out.text()).toContain('Unknown command');
  });

  it('documents /end and per-step undo in /help', async () => {
    const catalog = loadCatalog();
    const session = createCliSession({
      seed: 'help',
      character: defaultAdventurerSheet(),
      characterName: 'Nyx',
      llm: createScriptedLlmClient([]),
      catalog,
    });
    const out = writer();
    await handleCliLine(session, '/help', out);
    expect(out.text()).toContain('/end');
    expect(out.text()).toMatch(/player step/i);
    expect(out.text()).toMatch(/NPC response/i);
  });

  it('renders partial-turn budget, effects, Concentration, and pending clarification without mutating state', async () => {
    const catalog = loadCatalog();
    let calls = 0;
    const baseLlm = createScriptedLlmClient([
      {
        text: JSON.stringify({
          spawnIsNew: true,
          spawn1Query: 'dragon',
          spawn1Count: 1,
          spawn1Attitude: 'neutral',
          spawn2Query: null,
          spawn2Count: null,
          spawn2Attitude: null,
          spawn3Query: null,
          spawn3Count: null,
          spawn3Attitude: null,
          spawn1Proximity: null,
          spawn2Proximity: null,
          spawn3Proximity: null,
          checkAbility: null,
          checkSkill: null,
          wantsAction: false,
        }),
      },
      { text: 'A dragon appears.' },
      { text: 'A rat appears.' },
      { text: 'Initiative.' },
      { text: 'Innate.' },
    ]);
    const llm = {
      generateObject: (req: Parameters<typeof baseLlm.generateObject>[0]) => {
        calls += 1;
        return baseLlm.generateObject(req);
      },
      generateText: (req: Parameters<typeof baseLlm.generateText>[0]) => {
        calls += 1;
        return baseLlm.generateText(req);
      },
      streamText: (req: Parameters<typeof baseLlm.streamText>[0]) => {
        calls += 1;
        return baseLlm.streamText(req);
      },
    };
    const session = createCliSession({
      seed: 'status-ui',
      character: defaultSorcererSheet(),
      characterName: 'Aria',
      archetype: 'sorcerer',
      llm,
      catalog,
    });
    const out = writer();

    // Pending clarification + read-only /status, /scene, /sheet
    await handleCliLine(session, 'A goblin steps out.', out);
    expect(session.orchestrator.pendingClarification).not.toBeNull();
    const callsBefore = calls;
    const rngBefore = session.orchestrator.engine.state.rng;
    const logsBefore = session.orchestrator.logs.length;

    const statusPending = writer();
    await handleCliLine(session, '/status', statusPending);
    await handleCliLine(session, '/scene', writer());
    await handleCliLine(session, '/sheet', writer());

    expect(calls).toBe(callsBefore);
    expect(session.orchestrator.engine.state.rng).toEqual(rngBefore);
    expect(session.orchestrator.logs).toHaveLength(logsBefore);
    expect(session.orchestrator.pendingClarification).not.toBeNull();
    expect(statusPending.text()).toContain('Pending:');
    expect(statusPending.text()).toContain('Candidates:');
    const firstCandidate = session.orchestrator.pendingClarification?.candidates[0];
    if (!firstCandidate) throw new Error('expected candidate');
    expect(statusPending.text()).toContain(firstCandidate.id);

    // Answer the clarification -> clears pending
    await handleCliLine(session, firstCandidate.id, out);
    expect(session.orchestrator.pendingClarification).toBeNull();

    // Enter combat against a rat and take Bonus Action (Innate Sorcery) -> partial turn with Action remaining
    await handleCliLine(session, '/spawn rat 1 hostile', out);
    await handleCliLine(session, '/init', out);
    const innate = session.orchestrator.engine
      .menu('hero')
      .actions.find((a) => a.actionId === 'feature:innate-sorcery');
    if (!innate) throw new Error('missing innate sorcery');
    await handleCliLine(session, `/act ${innate.alias}`, out);

    const statusPartial = writer();
    await handleCliLine(session, '/status', statusPartial);
    expect(statusPartial.text()).toContain('Budget: Action');
    expect(statusPartial.text()).toContain('Innate Sorcery (10r)');
    expect(statusPartial.text()).toContain('Rest: unavailable');

    // /undo and /redo refresh status
    await handleCliLine(session, '/undo', out);
    const statusUndone = writer();
    await handleCliLine(session, '/status', statusUndone);
    expect(statusUndone.text()).toContain('Budget: Action, Bonus');
    expect(statusUndone.text()).not.toContain('Innate Sorcery (10r)');

    await handleCliLine(session, '/redo', out);
    const statusRedone = writer();
    await handleCliLine(session, '/status', statusRedone);
    expect(statusRedone.text()).toContain('Budget: Action');
    expect(statusRedone.text()).toContain('Innate Sorcery (10r)');
  });

  it('hydrates a saved CLI session through JSON without respawning the hero or calling the LLM', async () => {
    const catalog = loadCatalog();
    const origLlm = createScriptedLlmClient([{ text: 'A rat.' }, { text: 'Bolt.' }]);
    const session = createCliSession({
      seed: '0077',
      character: defaultSorcererSheet(),
      characterName: 'Kael',
      backstory: 'Storm-touched.',
      archetype: 'sorcerer',
      llm: origLlm,
      catalog,
    });
    const out = writer();
    await handleCliLine(session, '/spawn rat 1 hostile', out);
    const fireBolt = session.orchestrator.engine
      .menu('hero')
      .actions.find((a) => a.label === 'Fire Bolt');
    if (!fireBolt) throw new Error('missing Fire Bolt');
    await handleCliLine(session, `/act ${fireBolt.alias} T1`, out);

    const dir = mkdtempSync(join(tmpdir(), 'iron-scribe-hydrate-'));
    const path = join(dir, 'save.json');
    try {
      await handleCliLine(session, `/save ${path}`, out);
      const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));

      let calls = 0;
      const countingLlm = {
        generateObject: () => {
          calls += 1;
          return Promise.reject(new Error('unexpected LLM call'));
        },
        generateText: () => {
          calls += 1;
          return Promise.reject(new Error('unexpected LLM call'));
        },
        async *streamText() {
          calls += 1;
          await Promise.resolve();
          yield* [];
        },
      };

      const hydrated = hydrateCliSession({ snapshot: parsed, llm: countingLlm, catalog });
      expect(calls).toBe(0);
      expect(hydrated.seed).toBe('0077');
      expect(hydrated.actorId).toBe('hero');
      expect(hydrated.characterName).toBe('Kael');
      expect(hydrated.backstory).toBe('Storm-touched.');
      expect(hydrated.archetype).toBe('sorcerer');
      expect(hydrated.orchestrator.engine.commits).toEqual(session.orchestrator.engine.commits);
      expect(hydrated.orchestrator.engine.state).toEqual(session.orchestrator.engine.state);
      expect(hydrated.orchestrator.logs).toEqual(session.orchestrator.logs);
      expect(hydrated.orchestrator.exportSession(hydrated.seed).lastTargetId).toBe('rat_1');
      expect(hydrated.orchestrator.engine.menu('hero')).toEqual(
        session.orchestrator.engine.menu('hero'),
      );
      expect(buildDndUiView(hydrated.orchestrator.engine.state, 'hero', catalog)).toEqual(
        buildDndUiView(session.orchestrator.engine.state, 'hero', catalog),
      );

      // Rejects malformed CLI metadata
      expect(() =>
        hydrateCliSession({
          snapshot: { ...(parsed as object), archetype: 'paladin' },
          llm: countingLlm,
          catalog,
        }),
      ).toThrow();
      expect(() =>
        hydrateCliSession({
          snapshot: { ...(parsed as object), characterName: 123 },
          llm: countingLlm,
          catalog,
        }),
      ).toThrow();

      // Rejects non-hero actorId
      const snapObj = (parsed as { snapshot: Record<string, unknown> }).snapshot;
      expect(() =>
        hydrateCliSession({
          snapshot: {
            ...(parsed as object),
            snapshot: { ...snapObj, actorId: 'not-hero' },
          },
          llm: countingLlm,
          catalog,
        }),
      ).toThrow();

      // Rejects corrupt replayed character data
      const rawCommits = structuredClone(
        (snapObj['commits'] ?? []) as {
          events: { entity?: { system?: Record<string, unknown> } }[];
        }[],
      );
      if (rawCommits[0]?.events[0]?.entity?.system) {
        rawCommits[0].events[0].entity.system['character'] = { bad: true };
      }
      expect(() =>
        hydrateCliSession({
          snapshot: {
            ...(parsed as object),
            snapshot: { ...snapObj, commits: rawCommits },
          },
          llm: countingLlm,
          catalog,
        }),
      ).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('loads a saved session atomically into an existing session with a fresh undo boundary', async () => {
    const catalog = loadCatalog();
    const dir = mkdtempSync(join(tmpdir(), 'iron-scribe-load-'));
    try {
      const saveBPath = join(dir, 'save-b.json');
      const badJsonPath = join(dir, 'bad.json');
      const unversionedPath = join(dir, 'old.json');
      writeFileSync(badJsonPath, '{not json');
      writeFileSync(unversionedPath, JSON.stringify({ seed: 'old', state: {}, commits: [] }));

      // Create and save session B (Sorcerer)
      const sessionB = createCliSession({
        seed: 'seed-b',
        character: defaultSorcererSheet(),
        characterName: 'Kael',
        backstory: 'Storm-touched.',
        archetype: 'sorcerer',
        llm: createScriptedLlmClient([{ text: 'A rat.' }]),
        catalog,
      });
      await handleCliLine(sessionB, '/spawn rat 1 hostile', writer());
      await handleCliLine(sessionB, `/save ${saveBPath}`, writer());

      // Create session A (Rogue) with one undoable turn
      const sessionA = createCliSession({
        seed: 'seed-a',
        character: defaultAdventurerSheet(),
        characterName: 'Nyx',
        archetype: 'rogue',
        llm: createScriptedLlmClient([{ text: 'A wolf.' }, { text: 'Another rat.' }]),
        catalog,
      });
      const sessionARef = sessionA;
      const out = writer();
      await handleCliLine(sessionA, '/spawn wolf 1 hostile', out);
      expect(sessionA.orchestrator.canUndoTurn).toBe(true);

      // Missing path, invalid JSON, unversioned save leave session A intact
      await handleCliLine(sessionA, '/load', out);
      expect(out.text()).toContain('Usage: /load <path>');
      await handleCliLine(sessionA, `/load ${join(dir, 'missing.json')}`, out);
      await handleCliLine(sessionA, `/load ${badJsonPath}`, out);
      await handleCliLine(sessionA, `/load ${unversionedPath}`, out);
      expect(sessionA.seed).toBe('seed-a');
      expect(sessionA.characterName).toBe('Nyx');
      expect(sessionA.archetype).toBe('rogue');
      expect(sessionA.orchestrator.canUndoTurn).toBe(true);

      // Valid /load replaces session A atomically
      const loadOut = writer();
      await handleCliLine(sessionA, `/load ${saveBPath}`, loadOut);
      expect(sessionA).toBe(sessionARef);
      expect(sessionA.seed).toBe('seed-b');
      expect(sessionA.characterName).toBe('Kael');
      expect(sessionA.backstory).toBe('Storm-touched.');
      expect(sessionA.archetype).toBe('sorcerer');
      expect(sessionA.orchestrator.canUndoTurn).toBe(false);
      expect(sessionA.orchestrator.canRedoTurn).toBe(false);

      // /log, /status, /sheet reflect loaded session
      const logOut = writer();
      const statusOut = writer();
      const sheetOut = writer();
      await handleCliLine(sessionA, '/log', logOut);
      await handleCliLine(sessionA, '/status', statusOut);
      await handleCliLine(sessionA, '/sheet', sheetOut);
      expect(logOut.text()).toContain('#0 resolved spawn rat');
      expect(statusOut.text()).toContain('Kael (hero)');
      expect(statusOut.text()).toContain('Rat (rat_1)');
      expect(sheetOut.text()).toContain('Level 1 Sorcerer');

      // New undoable turn stops at fresh load boundary
      await handleCliLine(sessionA, '/spawn rat 1 hostile', out);
      expect(sessionA.orchestrator.canUndoTurn).toBe(true);
      await handleCliLine(sessionA, '/undo', out);
      expect(sessionA.orchestrator.canUndoTurn).toBe(false);
      expect(sessionA.orchestrator.canRedoTurn).toBe(true);
      await handleCliLine(sessionA, '/redo', out);
      expect(sessionA.orchestrator.engine.state.entities['rat_2']).toBeTruthy();

      // Save again preserves new seed and metadata
      const saveB2Path = join(dir, 'save-b2.json');
      await handleCliLine(sessionA, `/save ${saveB2Path}`, out);
      const resaved = JSON.parse(readFileSync(saveB2Path, 'utf8')) as {
        characterName: string;
        archetype: string;
        snapshot: { seed: string; logs: unknown[] };
      };
      expect(resaved.characterName).toBe('Kael');
      expect(resaved.archetype).toBe('sorcerer');
      expect(resaved.snapshot.seed).toBe('seed-b');
      expect(resaved.snapshot.logs).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
