import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createScriptedLlmClient } from '@iron-scribe/llm';
import { buildDndUiView, loadCatalog } from '@iron-scribe/system-dnd5e-2024';
import { describe, expect, it } from 'vitest';

import {
  createCliSession,
  defaultSorcererSheet,
  handleCliLine,
  type CliSession,
  type LineWriter,
} from './index.js';

const catalog = loadCatalog();

function writer(): LineWriter & { text(): string } {
  const chunks: string[] = [];
  return {
    write: (chunk) => {
      chunks.push(chunk);
    },
    text: () => chunks.join(''),
  };
}

async function setupPartialTurn(
  seed: string,
  llmSteps: Parameters<typeof createScriptedLlmClient>[0],
) {
  const sheet = {
    ...defaultSorcererSheet(),
    hpMax: 40,
    preparedSpells: ['bless', 'magic-missile'],
  };
  const session = createCliSession({
    seed,
    character: sheet,
    characterName: 'Aria',
    backstory: 'Storm-born.',
    archetype: 'sorcerer',
    llm: createScriptedLlmClient(llmSteps),
    catalog,
  });
  const out = writer();
  await handleCliLine(session, '/spawn ogre 1 hostile', out);
  await handleCliLine(session, '/init', out);

  const bless = session.orchestrator.engine
    .menu('hero')
    .actions.find((a) => a.actionId === 'spell:bless');
  if (!bless) throw new Error('missing Bless');
  const heroTarget = session.orchestrator.engine
    .menu('hero')
    .targets.find((t) => t.entityId === 'hero');
  if (!heroTarget) throw new Error('missing hero target for Bless');
  await handleCliLine(session, `/act ${bless.alias} ${heroTarget.alias}`, out);
  await handleCliLine(session, '/end', out);

  const fireBolt = session.orchestrator.engine
    .menu('hero')
    .actions.find((a) => a.actionId === 'spell:fire-bolt');
  if (!fireBolt) throw new Error('missing Fire Bolt');
  const ogreTarget = session.orchestrator.engine
    .menu('hero')
    .targets.find((t) => t.entityId === 'ogre_1');
  if (!ogreTarget) throw new Error('missing ogre target');
  await handleCliLine(session, `/act ${fireBolt.alias} ${ogreTarget.alias}`, out);
  return session;
}

function snapshotOf(session: CliSession) {
  const { engine, logs } = session.orchestrator;
  return {
    state: engine.state,
    commits: engine.commits,
    rng: engine.state.rng,
    logs,
    lastTargetId: session.orchestrator.exportSession(session.seed).lastTargetId,
    menu: engine.menu('hero'),
    view: buildDndUiView(engine.state, 'hero', catalog),
  };
}

describe('Stage 8E mid-turn replay and deterministic continuation', () => {
  it('reloads a mid-turn partial state with Concentration and target memory and continues identically to an uninterrupted control', async () => {
    const setupReplies = [
      { text: 'An ogre lumbers in.' },
      { text: 'Initiative.' },
      { text: 'Blessed.' },
      { text: 'Turn ended.' },
      { text: 'Fire flies.' },
    ];
    const continuationReplies = [{ text: 'Innate power.' }, { text: 'Bolt again.' }];

    const control = await setupPartialTurn('8e-replay', [...setupReplies, ...continuationReplies]);
    const savedSource = await setupPartialTurn('8e-replay', setupReplies);

    const dir = mkdtempSync(join(tmpdir(), 'iron-scribe-8e-'));
    const savePath = join(dir, 'midturn.json');
    try {
      await handleCliLine(savedSource, `/save ${savePath}`, writer());

      const reloaded = createCliSession({
        seed: 'other',
        character: defaultSorcererSheet(),
        characterName: 'Other',
        archetype: 'rogue',
        llm: createScriptedLlmClient(continuationReplies),
        catalog,
      });
      await handleCliLine(reloaded, `/load ${savePath}`, writer());

      // Mid-turn preconditions: Bonus Action remains, Bless Concentration active, ogre_1 remembered
      const midView = buildDndUiView(reloaded.orchestrator.engine.state, 'hero', catalog);
      expect(midView.combat.active).toBe(true);
      expect(midView.combat.turnBudget).toEqual({ action: false, bonus: true, canEndTurn: true });
      expect(midView.engaged[0]?.concentratingOn?.label).toBe('Bless');
      expect(snapshotOf(reloaded)).toEqual(snapshotOf(control));

      // Fresh undo boundary at load
      expect(reloaded.orchestrator.canUndoTurn).toBe(false);
      expect(reloaded.orchestrator.canRedoTurn).toBe(false);

      // Continue with Innate Sorcery (auto-ends turn, ogre acts) then Fire Bolt on next turn
      const innate = reloaded.orchestrator.engine
        .menu('hero')
        .actions.find((a) => a.actionId === 'feature:innate-sorcery');
      if (!innate) throw new Error('missing Innate Sorcery');
      await handleCliLine(control, `/act ${innate.alias}`, writer());
      await handleCliLine(reloaded, `/act ${innate.alias}`, writer());
      expect(snapshotOf(reloaded)).toEqual(snapshotOf(control));

      const boltControl = control.orchestrator.engine
        .menu('hero')
        .actions.find((a) => a.actionId === 'spell:fire-bolt');
      const boltReloaded = reloaded.orchestrator.engine
        .menu('hero')
        .actions.find((a) => a.actionId === 'spell:fire-bolt');
      expect(boltReloaded?.alias).toBe(boltControl?.alias);
      if (!boltControl) throw new Error('missing Fire Bolt on next turn');

      await handleCliLine(control, `/act ${boltControl.alias} T1`, writer());
      await handleCliLine(reloaded, `/act ${boltControl.alias} T1`, writer());
      expect(snapshotOf(reloaded)).toEqual(snapshotOf(control));

      // Per-step undo/redo stops at load boundary
      await handleCliLine(reloaded, '/undo', writer());
      expect(reloaded.orchestrator.canUndoTurn).toBe(true);
      await handleCliLine(reloaded, '/undo', writer());
      expect(reloaded.orchestrator.canUndoTurn).toBe(false);
      expect(reloaded.orchestrator.canRedoTurn).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reloads out of combat and stops undo at the load boundary across a rest step', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'iron-scribe-8e-rest-'));
    const savePath = join(dir, 'rest.json');
    try {
      const source = createCliSession({
        seed: '8e-rest',
        character: defaultSorcererSheet(),
        characterName: 'Aria',
        archetype: 'sorcerer',
        llm: createScriptedLlmClient([{ text: 'A rat.' }, { text: 'Bolt.' }]),
        catalog,
      });
      await handleCliLine(source, '/spawn rat 1 hostile', writer());
      const bolt = source.orchestrator.engine
        .menu('hero')
        .actions.find((a) => a.actionId === 'spell:fire-bolt');
      if (!bolt) throw new Error('missing Fire Bolt');
      // Take a non-combat damage setup commit so hero is wounded, then save
      source.orchestrator.engine.commit('wound', [
        { type: 'entity.damaged', entityId: 'hero', amount: 4 },
      ]);
      await handleCliLine(source, `/save ${savePath}`, writer());

      const reloaded = createCliSession({
        seed: 'temp',
        character: defaultSorcererSheet(),
        characterName: 'Temp',
        llm: createScriptedLlmClient([{ text: 'Rested.' }]),
        catalog,
      });
      await handleCliLine(reloaded, `/load ${savePath}`, writer());
      expect(reloaded.orchestrator.canUndoTurn).toBe(false);

      await handleCliLine(reloaded, '/rest short 1', writer());
      expect(reloaded.orchestrator.canUndoTurn).toBe(true);
      expect(reloaded.orchestrator.engine.state.entities['hero']?.hp.current).toBeGreaterThan(4);

      await handleCliLine(reloaded, '/undo', writer());
      expect(reloaded.orchestrator.canUndoTurn).toBe(false);
      expect(reloaded.orchestrator.engine.state.entities['hero']?.hp.current).toBe(4);
      await handleCliLine(reloaded, '/redo', writer());
      expect(reloaded.orchestrator.canUndoTurn).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
