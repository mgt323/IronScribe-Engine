/**
 * Stage 8D rest cases: Short Rest Hit Dice healing (capped at max HP),
 * Long Rest full recovery (HP, Hit Dice, spell slots, feature uses, rest effects,
 * Exhaustion -1), and combat refusal without moving RNG, commits, or history.
 */
import {
  readEffects,
  readHitDiceUsed,
  readSlotsUsed,
  readUsage,
} from '@iron-scribe/system-dnd5e-2024';

export const REST_CASES = [
  {
    id: 'rest-short-capped-healing',
    category: 'rest',
    tier: 'engine',
    archetype: 'sorcerer',
    heroHp: 20,
    about: 'Short Rest spends Hit Dice and caps healing at max HP',
    async steps(ctx) {
      ctx.setup('wound hero by 1', [{ type: 'entity.damaged', entityId: 'hero', amount: 1 }]);
      await ctx.send('/rest short 1');
    },
    check(ctx) {
      const turn = ctx.turns[0];
      if (!turn?.output.includes('finishes a Short Rest')) {
        return `expected Short rest output, got: ${turn?.output}`;
      }
      if (turn.after.hp['hero'] !== 20) {
        return `expected capped HP 20, got ${turn.after.hp['hero']}`;
      }
      const hero = ctx.state().entities['hero'];
      if (!hero || readHitDiceUsed(hero) !== 1) {
        return 'expected 1 Hit Die used after Short Rest';
      }
      if (turn.after.view.sheet?.hitDiceRemaining !== 0) {
        return `expected 0 hitDiceRemaining, got ${turn.after.view.sheet?.hitDiceRemaining}`;
      }
      return true;
    },
  },
  {
    id: 'rest-long-full-recovery',
    category: 'rest',
    tier: 'engine',
    archetype: 'sorcerer',
    heroHp: 20,
    about:
      'Long Rest recovers HP, Hit Dice, slots, feature uses, clears rest effects, and lowers Exhaustion by 1',
    async steps(ctx) {
      // Activate Innate Sorcery and cast Magic Missile (spending 1 slot) on a rat, then leave combat.
      await ctx.send('/spawn rat 1 hostile');
      await ctx.send('I unleash Innate Sorcery.', { action: /Innate Sorcery/i });
      await ctx.send('I cast Magic Missile at the rat.', {
        action: /Magic Missile/i,
        target: 'rat_1',
      });
      // Wound hero, spend Hit Die, and set Exhaustion 2 via setup commits.
      ctx.setup('exhaustion and wound', [
        { type: 'entity.damaged', entityId: 'hero', amount: 10 },
        { type: 'entity.systemDataSet', entityId: 'hero', key: 'hitDiceUsed', value: 1 },
        {
          type: 'entity.systemDataSet',
          entityId: 'hero',
          key: 'conditions',
          value: { ids: [], exhaustion: 2 },
        },
      ]);
      await ctx.send('/rest long');
    },
    check(ctx) {
      const turn = ctx.turns.at(-1);
      if (!turn?.output.includes('finishes a Long Rest')) {
        return `expected Long rest output, got: ${turn?.output}`;
      }
      const hero = ctx.state().entities['hero'];
      if (!hero) return 'missing hero';
      if (hero.hp.current !== 20) return `expected full HP 20, got ${hero.hp.current}`;
      if (readHitDiceUsed(hero) !== 0) return 'expected hitDiceUsed reset to 0';
      if (Object.keys(readSlotsUsed(hero)).length !== 0) return 'expected spellSlotsUsed cleared';
      if (Object.keys(readUsage(hero).counts).length !== 0)
        return 'expected feature counts cleared';
      if (readEffects(ctx.state()).length !== 0) return 'expected clearsOnRest effects cleared';
      const heroView = turn.after.view.engaged.find((e) => e.id === 'hero');
      if (heroView?.exhaustion !== 1) {
        return `expected Exhaustion lowered from 2 to 1, got ${heroView?.exhaustion}`;
      }
      return true;
    },
  },
  {
    id: 'rest-combat-refusal',
    category: 'rest',
    tier: 'engine',
    archetype: 'sorcerer',
    heroHp: 20,
    about: 'Short and Long Rest are refused in combat without moving RNG, commits, or history',
    async steps(ctx) {
      await ctx.send('/spawn rat 1 hostile');
      await ctx.send('/init');
      await ctx.send('/rest short 1');
      await ctx.send('/rest long');
    },
    check(ctx) {
      const shortTurn = ctx.turns[2];
      const longTurn = ctx.turns[3];
      for (const [label, t] of [
        ['short', shortTurn],
        ['long', longTurn],
      ]) {
        if (!t?.output.includes('Cannot rest right now')) {
          return `${label} rest did not print refusal: ${t?.output}`;
        }
        if (JSON.stringify(t.after.rng) !== JSON.stringify(t.before.rng)) {
          return `${label} rest moved RNG`;
        }
        if (t.after.commitsLen !== t.before.commitsLen) {
          return `${label} rest added commits`;
        }
        if (t.after.logsLen !== t.before.logsLen) {
          return `${label} rest added log entry`;
        }
      }
      return true;
    },
  },
];
