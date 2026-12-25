/**
 * Stage 8E boundary cases: mid-turn save/load replay equivalence, target memory
 * across undo/redo, forced post-action error rollback, and pending clarification
 * save refusal.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createEngine, createInitialState } from '@iron-scribe/engine-core';
import { createOrchestrator } from '@iron-scribe/orchestrator';
import { buildDndUiView, createDnd5eSystem } from '@iron-scribe/system-dnd5e-2024';

import { createCliSession, defaultSorcererSheet, handleCliLine } from '../../../dist/index.js';

export const BOUNDARY_CASES = [
  {
    id: 'boundary-partial-turn-replay',
    category: 'boundary',
    tier: 'engine',
    archetype: 'sorcerer',
    heroHp: 40,
    about: 'mid-turn /save and /load match control state, RNG, budget, logs, target, and next roll',
    async steps(ctx) {
      await ctx.send('/spawn ogre 1 hostile');
      await ctx.send('/init');
      if ((ctx.state().entities['hero']?.hp.current ?? 0) <= 0) {
        ctx.inconclusive('ogre downed hero on initiative');
      }
      await ctx.send('I cast Fire Bolt at the ogre.', {
        action: /Fire Bolt/i,
        target: 'ogre_1',
      });

      const dir = mkdtempSync(join(tmpdir(), 'iron-scribe-eval8-'));
      const savePath = join(dir, 'save.json');
      try {
        await ctx.send(`/save ${savePath}`);
        const reloaded = createCliSession({
          seed: 'other',
          character: defaultSorcererSheet(),
          characterName: 'Other',
          archetype: 'rogue',
          llm: ctx.client,
          catalog: ctx.catalog,
        });
        await handleCliLine(reloaded, `/load ${savePath}`, { write: () => {} });
        ctx.replayCheck = {
          controlState: structuredClone(ctx.state()),
          controlRng: structuredClone(ctx.state().rng),
          controlLogs: structuredClone(ctx.session.orchestrator.logs),
          controlView: buildDndUiView(ctx.state(), 'hero', ctx.catalog),
          controlTarget: ctx.session.orchestrator.exportSession(ctx.session.seed).lastTargetId,
          reloadedState: reloaded.orchestrator.engine.state,
          reloadedRng: reloaded.orchestrator.engine.state.rng,
          reloadedLogs: reloaded.orchestrator.logs,
          reloadedView: buildDndUiView(reloaded.orchestrator.engine.state, 'hero', ctx.catalog),
          reloadedTarget: reloaded.orchestrator.exportSession(reloaded.seed).lastTargetId,
          reloadedCanUndo: reloaded.orchestrator.canUndoTurn,
          reloadedCanRedo: reloaded.orchestrator.canRedoTurn,
        };
        // Compare next roll (Innate Sorcery -> auto-end -> ogre roll) on both sessions.
        const innateControl = ctx
          .engine()
          .menu('hero')
          .actions.find((a) => a.actionId === 'feature:innate-sorcery');
        const innateReloaded = reloaded.orchestrator.engine
          .menu('hero')
          .actions.find((a) => a.actionId === 'feature:innate-sorcery');
        if (innateControl && innateReloaded) {
          await handleCliLine(ctx.session, `/act ${innateControl.alias}`, { write: () => {} });
          await handleCliLine(reloaded, `/act ${innateReloaded.alias}`, { write: () => {} });
          ctx.replayCheck.nextControlRng = ctx.state().rng;
          ctx.replayCheck.nextReloadedRng = reloaded.orchestrator.engine.state.rng;
          ctx.replayCheck.nextControlState = ctx.state();
          ctx.replayCheck.nextReloadedState = reloaded.orchestrator.engine.state;
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    check(ctx) {
      const r = ctx.replayCheck;
      if (!r) return 'missing replayCheck';
      if (r.reloadedCanUndo || r.reloadedCanRedo)
        return 'loaded session must start fresh undo boundary';
      if (JSON.stringify(r.reloadedState) !== JSON.stringify(r.controlState))
        return 'state mismatch';
      if (JSON.stringify(r.reloadedRng) !== JSON.stringify(r.controlRng)) return 'RNG mismatch';
      if (JSON.stringify(r.reloadedLogs) !== JSON.stringify(r.controlLogs)) return 'logs mismatch';
      if (JSON.stringify(r.reloadedView) !== JSON.stringify(r.controlView)) return 'view mismatch';
      if (r.reloadedTarget !== 'ogre_1' || r.reloadedTarget !== r.controlTarget) {
        return `target mismatch: ${r.reloadedTarget} vs ${r.controlTarget}`;
      }
      if (JSON.stringify(r.nextReloadedRng) !== JSON.stringify(r.nextControlRng)) {
        return 'next roll RNG mismatch';
      }
      if (JSON.stringify(r.nextReloadedState) !== JSON.stringify(r.nextControlState)) {
        return 'next roll state mismatch';
      }
      return true;
    },
  },
  {
    id: 'boundary-target-memory-undo-redo',
    category: 'boundary',
    tier: 'engine',
    archetype: 'sorcerer',
    heroHp: 100,
    about: 'lastTargetId tracks across two targets and restores on /undo and /redo',
    async steps(ctx) {
      await ctx.send('/spawn ogre 2 hostile');
      await ctx.send('I cast Fire Bolt at T1.', { action: /Fire Bolt/i, target: 'ogre_1' });
      await ctx.send('/end');
      await ctx.send('I cast Fire Bolt at T2.', { action: /Fire Bolt/i, target: 'ogre_2' });
      await ctx.send('/undo');
      ctx.targetAfterUndo = ctx.session.orchestrator.exportSession(ctx.session.seed).lastTargetId;
      await ctx.send('/redo');
      ctx.targetAfterRedo = ctx.session.orchestrator.exportSession(ctx.session.seed).lastTargetId;
    },
    check(ctx) {
      if (ctx.targetAfterUndo !== 'ogre_1') {
        return `expected ogre_1 after /undo, got ${ctx.targetAfterUndo}`;
      }
      if (ctx.targetAfterRedo !== 'ogre_2') {
        return `expected ogre_2 after /redo, got ${ctx.targetAfterRedo}`;
      }
      return true;
    },
  },
  {
    id: 'boundary-post-action-rollback',
    category: 'boundary',
    tier: 'engine',
    archetype: 'sorcerer',
    heroHp: 100,
    about: 'forced post-action turnEnd error rolls back state, RNG, target memory, and history',
    async steps(ctx) {
      await ctx.send('/spawn ogre 2 hostile');
      await ctx.send('I cast Fire Bolt at T1.', { action: /Fire Bolt/i, target: 'ogre_1' });
      await ctx.send('/end');
      // Build an eval-only failing RuleSystem around the replayed commits.
      const baseSystem = createDnd5eSystem({ catalog: ctx.catalog });
      const failingSystem = {
        ...baseSystem,
        turnEnd() {
          throw new Error('eval forced post-action failure');
        },
      };
      const testEngine = createEngine({
        system: failingSystem,
        initialState: createInitialState({ seed: ctx.session.seed }),
      });
      testEngine.restore({ commits: [...ctx.engine().commits], redo: [] });
      const orch = createOrchestrator({
        engine: testEngine,
        system: failingSystem,
        llm: ctx.client,
        actorId: 'hero',
        initial: { lastTargetId: 'ogre_1' },
      });
      const snapBefore = testEngine.snapshot();
      const rngBefore = testEngine.state.rng;
      const bolt = testEngine.menu('hero').actions.find((a) => a.actionId === 'spell:fire-bolt');
      if (!bolt) throw new Error('missing Fire Bolt on rollback test');
      let threw = false;
      try {
        await orch.runAction({ actorId: 'hero', actionAlias: bolt.alias, targetAlias: 'T2' });
      } catch (e) {
        threw = e instanceof Error && e.message.includes('eval forced post-action failure');
      }
      ctx.rollbackCheck = {
        threw,
        stateSame: JSON.stringify(testEngine.snapshot()) === JSON.stringify(snapBefore),
        rngSame: JSON.stringify(testEngine.state.rng) === JSON.stringify(rngBefore),
        targetAfter: orch.exportSession(ctx.session.seed).lastTargetId,
        canUndo: orch.canUndoTurn,
        canRedo: orch.canRedoTurn,
      };
    },
    check(ctx) {
      const r = ctx.rollbackCheck;
      if (!r?.threw) return 'expected forced turnEnd error to throw';
      if (!r.stateSame) return 'state was not rolled back';
      if (!r.rngSame) return 'RNG was not rolled back';
      if (r.targetAfter !== 'ogre_1')
        return `target rolled back to ${r.targetAfter}, expected ogre_1`;
      if (r.canUndo || r.canRedo) return 'history stacks were mutated on rollback';
      return true;
    },
  },
  {
    id: 'boundary-pending-save-refusal',
    category: 'boundary',
    tier: 'engine',
    archetype: 'sorcerer',
    about:
      'ambiguous spawn sets pendingClarification, shows on /status, and /save refuses before file write',
    async steps(ctx) {
      await ctx.send('A dragon steps out.');
      await ctx.send('/status');
      const dir = mkdtempSync(join(tmpdir(), 'iron-scribe-eval8-refuse-'));
      const savePath = join(dir, 'should-not-exist.json');
      try {
        await ctx.send(`/save ${savePath}`);
        ctx.refusalCheck = {
          fileExists: existsSync(savePath),
          pendingStillSet: ctx.session.orchestrator.pendingClarification !== null,
        };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    check(ctx) {
      const statusTurn = ctx.turns[1];
      const saveTurn = ctx.turns[2];
      if (!statusTurn?.output.includes('Pending:') || !statusTurn?.output.includes('Candidates:')) {
        return `expected Pending/Candidates on /status, got: ${statusTurn?.output}`;
      }
      if (!saveTurn?.output.includes('pending')) {
        return `expected /save refusal message, got: ${saveTurn?.output}`;
      }
      if (ctx.refusalCheck?.fileExists) return '/save created a file during pending clarification';
      if (!ctx.refusalCheck?.pendingStillSet)
        return 'pendingClarification was cleared on refused /save';
      return true;
    },
  },
];
