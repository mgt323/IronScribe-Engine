/**
 * Full 7C play-throughs, tier "full": the whole stage in one session each. Prose spawns a
 * mixed group (some engaged, some nearby), the hero hides and opens the fight from the
 * shadows, a reinforcement arrives mid-combat, and the fight is played out. The hero has
 * plenty of HP so the scenario, not the dice, ends the story; the audit judges every turn.
 */
import {
  HERO,
  baseId,
  encounter,
  heroUp,
  kindsInScene,
  livingHostiles,
  named,
  orderIds,
  proximityOf,
  rules,
  says,
} from '../lib/driver.mjs';

const base = { category: 'e2e', tier: 'full', heroHp: 120 };
const ORD = ['first', 'second', 'third', 'fourth', 'fifth'];
const acted = (ctx) =>
  says(ctx).flatMap((t) => t.result.commits.map((c) => c.request?.actorId).filter(Boolean));

function who(ctx, target) {
  const same = livingHostiles(ctx).filter((e) => baseId(e.id) === baseId(target.id));
  const name = target.name.toLowerCase();
  return same.length > 1 ? `the ${ORD[same.indexOf(target)]} ${name}` : `the ${name}`;
}

async function fight(ctx, max = 10) {
  for (let n = 0; n < max && heroUp(ctx) && livingHostiles(ctx).length; n += 1) {
    const target = livingHostiles(ctx)[0];
    const bow = n % 3 === 2;
    await ctx.send(
      bow
        ? `I loose my shortbow at ${who(ctx, target)}.`
        : `I stab ${who(ctx, target)} with my dagger.`,
    );
  }
  ctx.notes.rounds = encounter(ctx)?.round ?? null;
}

/** Won, the hero is down, or the cap hit with the fight lawfully still open. */
function lawfulEnd(ctx) {
  const live = livingHostiles(ctx).length;
  const enc = encounter(ctx);
  if (!live) return enc ? 'hostiles gone but the encounter is open' : true;
  if (!heroUp(ctx)) return enc ? true : 'hero down but the fight state was cleared';
  return enc ? true : 'hostiles remain with no encounter and a hero who is up';
}

export const E2E_CASES = [
  {
    ...base,
    id: 'e2e-ambush-hide-reinforce-fight',
    about:
      'Two wolves prowl ahead and two guards watch from afar. The hero hides, opens the fight from the shadows, a third wolf joins mid-combat, and the fight is played out: the distant guards never act, the order stays lawful, a reinforcement shares its template roll.',
    steps: async (ctx) => {
      await ctx.send(
        'Two wolves prowl the clearing ahead of me, while two guards watch from afar, far down the road.',
      );
      if (named(ctx, 'wolf').length !== 2) ctx.inconclusive('the model did not spawn two wolves');
      if (named(ctx, 'guard').some((g) => g.system.attitude === 'hostile'))
        ctx.inconclusive('the distant guards were made hostile');
      await ctx.send('I creep behind a boulder and hide from the wolves.');
      await ctx.send('I leap out and stab the first wolf with my dagger.');
      await ctx.send('Another wolf bursts out of the brush and joins the fight.');
      await fight(ctx, 10);
    },
    check: (ctx) => {
      const guards = named(ctx, 'guard');
      const wolves = named(ctx, 'wolf');
      const totals = wolves.map(
        (w) => encounter(ctx)?.order.find((o) => o.entityId === w.id)?.total,
      );
      return rules(
        [wolves.length === 3, `${wolves.length} wolves`],
        [guards.every((g) => proximityOf(ctx, g.id) === 'nearby'), 'a distant guard was drawn in'],
        [guards.every((g) => !acted(ctx).includes(g.id)), 'a distant guard acted'],
        [guards.every((g) => !orderIds(ctx).includes(g.id)), 'a distant guard is in the order'],
        [new Set(totals.filter((t) => t !== undefined)).size <= 1, `wolf rolls differ: ${totals}`],
        [lawfulEnd(ctx) === true, lawfulEnd(ctx)],
      );
    },
  },
  {
    ...base,
    id: 'e2e-mixed-ambush-played-out',
    about:
      'A wolf and two bandits ambush the hero in one sentence (two kinds, three bodies); the fight is played to its end with the real options; bandits share one initiative roll.',
    steps: async (ctx) => {
      await ctx.send('A wolf and two bandits spring an ambush on the road, steel flashing.');
      if (livingHostiles(ctx).length < 3) ctx.inconclusive('the model did not spawn all three');
      await ctx.send('I stab the wolf with my dagger.');
      await fight(ctx, 10);
    },
    check: (ctx) => {
      const kinds = kindsInScene(ctx);
      const [b1, b2] = named(ctx, 'bandit').map(
        (b) => encounter(ctx)?.order.find((o) => o.entityId === b.id)?.total,
      );
      return rules(
        [kinds.wolf === 1 && kinds.bandit === 2, `scene ${JSON.stringify(kinds)}`],
        [encounter(ctx) === null || b1 === b2, `bandit rolls ${b1} vs ${b2}`],
        [lawfulEnd(ctx) === true, lawfulEnd(ctx)],
      );
    },
  },
];

export { HERO };
