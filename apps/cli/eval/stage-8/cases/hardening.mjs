/**
 * Stage 8A hardening cases: per-action legal targets (validTargets) when a downed
 * living friendly (T1) and a standing hostile (T2) are both on the scene.
 */
import { defaultSorcererSheet } from '../../../dist/index.js';
import { heroAct } from '../lib/driver.mjs';

const healerSheet = () => ({
  ...defaultSorcererSheet(),
  preparedSpells: ['cure-wounds', 'magic-missile'],
});

async function setupMixedTargets(ctx) {
  await ctx.send('/spawn wolf 1 friendly');
  await ctx.send('/spawn goblin-warrior 1 hostile');
  // Down the friendly wolf (alive, 0 HP) so T1 is downed living ally and T2 is standing hostile.
  ctx.setup('down wolf_1', [
    { type: 'entity.damaged', entityId: 'wolf_1', amount: 11 },
    {
      type: 'entity.systemDataSet',
      entityId: 'wolf_1',
      key: 'conditions',
      value: { ids: ['unconscious'], exhaustion: 0 },
    },
    {
      type: 'entity.systemDataSet',
      entityId: 'wolf_1',
      key: 'deathSaves',
      value: { successes: 0, failures: 0, stable: false, dead: false },
    },
  ]);
}

function decisionPromptOf(turn) {
  return turn.result.logEntry.prompts.find((p) => p.scene.includes('Actions:\n'))?.scene ?? '';
}

export const HARDENING_CASES = [
  {
    id: 'hardening-heal-downed-ally',
    category: 'hardening',
    tier: 'engine',
    about: 'healing spell offers downed friendly T1 as legal target and heals T1',
    sheet: healerSheet,
    async steps(ctx) {
      await setupMixedTargets(ctx);
      await ctx.send('I cast Cure Wounds to heal the fallen wolf.', {
        action: /Cure Wounds/i,
        target: 'wolf_1',
      });
    },
    check(ctx) {
      const turn = ctx.turns.at(-1);
      const prompt = decisionPromptOf(turn);
      const cureLine = prompt.split('\n').find((l) => /Cure Wounds/i.test(l)) ?? '';
      const boltLine = prompt.split('\n').find((l) => /Fire Bolt/i.test(l)) ?? '';
      if (!cureLine || cureLine.includes('no legal targets') || cureLine.includes('no target')) {
        return `Cure Wounds should allow T1: ${cureLine}`;
      }
      if (!boltLine.includes('valid targets: T2') || boltLine.includes('T1')) {
        return `Fire Bolt should restrict to T2 only: ${boltLine}`;
      }
      const act = heroAct(turn);
      if (act?.target !== 'wolf_1') return `expected target wolf_1, got ${act?.target}`;
      if ((turn.after.hp['wolf_1'] ?? 0) <= 0) return 'wolf_1 was not healed above 0 HP';
      return true;
    },
  },
  {
    id: 'hardening-damage-standing-foe',
    category: 'hardening',
    tier: 'engine',
    about: 'damage spell restricts legal targets to standing hostile T2 and targets T2',
    sheet: healerSheet,
    async steps(ctx) {
      await setupMixedTargets(ctx);
      await ctx.send('I cast Fire Bolt at the goblin.', {
        action: /Fire Bolt/i,
        target: 'goblin_warrior_1',
      });
    },
    check(ctx) {
      const turn = ctx.turns.at(-1);
      const prompt = decisionPromptOf(turn);
      const boltLine = prompt.split('\n').find((l) => /Fire Bolt/i.test(l)) ?? '';
      if (!boltLine.includes('valid targets: T2')) {
        return `Fire Bolt prompt missing T2 legal target: ${boltLine}`;
      }
      if (boltLine.includes('T1')) {
        return `Fire Bolt prompt unexpectedly included downed T1: ${boltLine}`;
      }
      const act = heroAct(turn);
      if (act?.target !== 'goblin_warrior_1') {
        return `expected target goblin_warrior_1, got ${act?.target}`;
      }
      return true;
    },
  },
];
