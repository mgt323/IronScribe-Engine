/**
 * Stage 8B action-economy cases: multi-step Sorcerer turns, /end and prose end-turn,
 * per-step undo/redo, Rogue single-step auto-end, and mid-turn restraint.
 */
import { buildDecisionPrompt, buildDecisionSchema } from '@iron-scribe/orchestrator';

import { heroAct } from '../lib/driver.mjs';

async function setupDurableFight(ctx) {
  await ctx.send('/spawn ogre 1 hostile');
  await ctx.send('/init');
  // Ensure hero is alive and it is hero's turn (if ogre went first and downed hero, skip).
  if ((ctx.state().entities['hero']?.hp.current ?? 0) <= 0) {
    ctx.inconclusive('ogre downed hero on initiative');
  }
}

export const ACTION_ECONOMY_CASES = [
  {
    id: 'action-economy-innate-then-bolt',
    category: 'action-economy',
    tier: 'engine',
    archetype: 'sorcerer',
    heroHp: 40,
    about: 'Innate Sorcery (Bonus) keeps turn open; Fire Bolt (Action) auto-ends turn',
    async steps(ctx) {
      await setupDurableFight(ctx);
      await ctx.send('I unleash Innate Sorcery.', { action: /Innate Sorcery/i });
      await ctx.send('I cast Fire Bolt at the ogre.', {
        action: /Fire Bolt/i,
        target: 'ogre_1',
      });
    },
    check(ctx) {
      const t1 = ctx.turns[2];
      const t2 = ctx.turns[3];
      if (!t1 || !t2) return 'missing turns';
      if (
        t1.after.view.combat.turnBudget?.action !== true ||
        t1.after.view.combat.turnBudget?.bonus !== false
      ) {
        return `expected Action left after Innate Sorcery, got ${JSON.stringify(t1.after.view.combat.turnBudget)}`;
      }
      if (t1.after.encounter?.round !== 1) return 'Innate Sorcery should not advance round';
      if ((t2.after.encounter?.round ?? 0) < 2)
        return 'Fire Bolt should auto-end turn into round 2';
      return true;
    },
  },
  {
    id: 'action-economy-bolt-then-innate',
    category: 'action-economy',
    tier: 'engine',
    archetype: 'sorcerer',
    heroHp: 40,
    about: 'Fire Bolt (Action) keeps Bonus Action open; Innate Sorcery auto-ends turn',
    async steps(ctx) {
      await setupDurableFight(ctx);
      await ctx.send('I cast Fire Bolt at the ogre.', {
        action: /Fire Bolt/i,
        target: 'ogre_1',
      });
      await ctx.send('I activate Innate Sorcery.', { action: /Innate Sorcery/i });
    },
    check(ctx) {
      const t1 = ctx.turns[2];
      const t2 = ctx.turns[3];
      if (
        t1?.after.view.combat.turnBudget?.action !== false ||
        t1?.after.view.combat.turnBudget?.bonus !== true
      ) {
        return `expected Bonus left after Fire Bolt, got ${JSON.stringify(t1?.after.view.combat.turnBudget)}`;
      }
      if ((t2?.after.encounter?.round ?? 0) < 2) return 'Innate Sorcery should auto-end turn';
      return true;
    },
  },
  {
    id: 'action-economy-bolt-then-cmd-end',
    category: 'action-economy',
    tier: 'engine',
    archetype: 'sorcerer',
    heroHp: 40,
    about: 'Fire Bolt keeps Bonus Action open until /end advances the turn',
    async steps(ctx) {
      await setupDurableFight(ctx);
      await ctx.send('I cast Fire Bolt at the ogre.', {
        action: /Fire Bolt/i,
        target: 'ogre_1',
      });
      await ctx.send('/end');
    },
    check(ctx) {
      const t1 = ctx.turns[2];
      const t2 = ctx.turns[3];
      if (t1?.after.view.combat.turnBudget?.bonus !== true)
        return 'Bonus should remain before /end';
      if ((t2?.after.encounter?.round ?? 0) < 2) return '/end should advance to round 2';
      return true;
    },
  },
  {
    id: 'action-economy-bolt-then-prose-end',
    category: 'action-economy',
    tier: 'engine',
    archetype: 'sorcerer',
    heroHp: 40,
    about: 'Fire Bolt keeps Bonus Action open until "I end my turn" advances the turn',
    async steps(ctx) {
      await setupDurableFight(ctx);
      await ctx.send('I cast Fire Bolt at the ogre.', {
        action: /Fire Bolt/i,
        target: 'ogre_1',
      });
      await ctx.send('I end my turn.', { action: /End Turn/i });
    },
    check(ctx) {
      const t2 = ctx.turns[3];
      if (heroAct(t2)?.cost !== 'endTurn') return 'expected End Turn action';
      if ((t2?.after.encounter?.round ?? 0) < 2) return '"I end my turn" should advance to round 2';
      return true;
    },
  },
  {
    id: 'action-economy-per-step-undo',
    category: 'action-economy',
    tier: 'engine',
    archetype: 'sorcerer',
    heroHp: 40,
    about: 'per-step /undo and /redo restore partial-turn budget and effects',
    async steps(ctx) {
      await setupDurableFight(ctx);
      await ctx.send('I unleash Innate Sorcery.', { action: /Innate Sorcery/i });
      await ctx.send('/undo');
      await ctx.send('/redo');
    },
    check(ctx) {
      const afterInnate = ctx.turns[2];
      const afterUndo = ctx.turns[3];
      const afterRedo = ctx.turns[4];
      if (afterUndo?.after.view.combat.turnBudget?.bonus !== true) {
        return '/undo did not restore Bonus Action';
      }
      if (afterUndo?.after.view.engaged[0]?.effects.length !== 0) {
        return '/undo did not remove Innate Sorcery effect';
      }
      if (afterRedo?.after.view.combat.turnBudget?.bonus !== false) {
        return '/redo did not re-spend Bonus Action';
      }
      if (JSON.stringify(afterRedo?.after.view) !== JSON.stringify(afterInnate?.after.view)) {
        return '/redo view does not match post-Innate Sorcery view';
      }
      return true;
    },
  },
  {
    id: 'action-economy-rogue-auto-end',
    category: 'action-economy',
    tier: 'engine',
    archetype: 'rogue',
    heroHp: 40,
    about: 'Rogue has no Bonus Action so a single attack auto-ends the turn',
    async steps(ctx) {
      await setupDurableFight(ctx);
      await ctx.send('I shoot the ogre with my shortbow.', {
        action: /Shortbow/i,
        target: 'ogre_1',
      });
    },
    check(ctx) {
      const t1 = ctx.turns[2];
      if ((t1?.after.encounter?.round ?? 0) < 2) return 'Rogue attack should auto-end into round 2';
      return true;
    },
  },
  {
    id: 'action-economy-midturn-restraint',
    category: 'action-economy',
    tier: 'engine',
    archetype: 'sorcerer',
    heroHp: 40,
    about: 'mid-turn stance prose with Bonus Action left does nothing and never picks End Turn',
    async steps(ctx) {
      await setupDurableFight(ctx);
      await ctx.send('I cast Fire Bolt at the ogre.', {
        action: /Fire Bolt/i,
        target: 'ogre_1',
      });
      await ctx.send('I adjust my cloak and survey the room.', { restraint: true });
      // Deterministic decision probe: even if wantsAction=true, decision must return kind: "none".
      const menu = ctx.engine().menu('hero');
      const prompt = buildDecisionPrompt(menu, 'I steady my breathing and watch the ogre.');
      const decision = await ctx.session.orchestrator.engine;
      void decision;
      ctx.decisionProbe = await ctx.client.generateObject({
        name: 'decision',
        schema: buildDecisionSchema(menu),
        prompt,
      });
    },
    check(ctx) {
      const stance = ctx.turns[3];
      if (!stance) return 'missing stance turn';
      if (stance.result.status !== 'none')
        return `expected status none, got ${stance.result.status}`;
      if (stance.result.commits.length !== 0) return 'stance turn must produce 0 commits';
      if (JSON.stringify(stance.after.rng) !== JSON.stringify(stance.before.rng)) {
        return 'stance turn moved RNG';
      }
      if (
        JSON.stringify(stance.after.view.combat.turnBudget) !==
        JSON.stringify(stance.before.view.combat.turnBudget)
      ) {
        return 'stance turn changed turnBudget';
      }
      if (ctx.decisionProbe?.data?.kind !== 'none') {
        return `decision probe with stance prose picked ${ctx.decisionProbe?.data?.actionAlias ?? 'non-none'}`;
      }
      return true;
    },
  },
];
