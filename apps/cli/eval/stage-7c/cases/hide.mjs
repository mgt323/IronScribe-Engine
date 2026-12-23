/**
 * 7C.3 Hide and surprise (SRD 5.2.1). Hide is a Dexterity (Stealth) check against DC 15, legal
 * before combat or when `canHide` / `unawareOf` says the scene allows it. Success grants
 * Invisible and stores the total; an attack roll or a successful Search ends it; Passive
 * Perception that meets the total spots the hero at once. Surprised creatures roll initiative
 * at Disadvantage, Invisible creatures at Advantage. Dice decide a roll, so cases that need a
 * particular outcome retry (the RNG advances) and skip when it never comes.
 */
import {
  HERO,
  conds,
  encounter,
  factsOf,
  hero,
  heroHidden,
  heroInvisible,
  rules,
  says,
  setSystem,
  spawn,
  stealthFacts,
} from '../lib/driver.mjs';

const base = { category: 'hide', tier: 'engine', heroHp: 80 };
const last = (ctx) => says(ctx).at(-1);
const hides = (turn) =>
  factsOf(turn).some((f) => f.key === 'hide' && /hides \(Stealth/.test(f.text));
const spotted = (turn) => factsOf(turn).some((f) => f.key === 'hide' && /^Spotted by/.test(f.text));
const initText = (ctx, who) =>
  says(ctx)
    .flatMap(factsOf)
    .find((f) => f.key === 'initiative' && f.text.startsWith(who))?.text ?? '';
const stealthDc = (ctx, dc) => stealthFacts(ctx).some((f) => f.text.includes(`DC ${dc}`));

/** Try the line until `until(turn)` or the tries run out; the engine rolls fresh dice each time. */
async function until(ctx, line, test, tries = 6) {
  for (let i = 0; i < tries; i += 1) {
    const turn = await ctx.send(line);
    if (test(turn)) return turn;
  }
  return null;
}

/** The model must read Hide as a Stealth check, not skip it. */
const scoreStealth = (ctx) => ctx.score('stealth', stealthFacts(ctx).length > 0);

export const HIDE_CASES = [
  {
    ...base,
    id: 'hide-before-combat-is-a-dc15-check',
    about:
      'With a wolf in view and no fight yet, "hide from the wolf" becomes a Stealth check at DC 15; state and fact agree (Invisible and a stored total on success, neither on failure). Hide alone does not open combat.',
    steps: async (ctx) => {
      await spawn(ctx, 'wolf');
      await ctx.send('I slip behind a boulder and hide from the wolf.');
      scoreStealth(ctx);
    },
    check: (ctx) =>
      rules(
        [stealthDc(ctx, 15), 'no Stealth check at DC 15'],
        [heroHidden(ctx) === heroInvisible(ctx), 'Hide total and Invisible disagree'],
        [heroHidden(ctx) === hides(last(ctx)), 'the hide fact disagrees with the state'],
        [encounter(ctx) === null, 'hiding opened combat'],
      ),
  },
  {
    ...base,
    id: 'hide-success-grants-invisible',
    about:
      'Hide until it works against a wolf (Passive Perception 13): the hero is Invisible, the stored total is at least 15, and nothing has started.',
    steps: async (ctx) => {
      await spawn(ctx, 'wolf');
      const ok = await until(ctx, 'I creep into the shadows and hide from the wolf.', hides, 8);
      scoreStealth(ctx);
      if (!ok) ctx.inconclusive('no successful Hide in 8 tries');
    },
    check: (ctx) =>
      rules(
        [heroHidden(ctx) && heroInvisible(ctx), 'a successful Hide left no Invisible hero'],
        [
          hero(ctx).system.hiddenStealthDc >= 15,
          `stored total ${hero(ctx).system.hiddenStealthDc}`,
        ],
        [encounter(ctx) === null, 'hiding opened combat'],
      ),
  },
  {
    ...base,
    id: 'hide-then-attack-surprises-and-reveals',
    about:
      'From hiding, the hero stabs the wolf: initiative gives the hero Advantage and the unaware wolf Disadvantage, and the attack roll ends the Hide.',
    steps: async (ctx) => {
      await spawn(ctx, 'wolf');
      const ok = await until(ctx, 'I creep into the shadows and hide from the wolf.', hides, 8);
      scoreStealth(ctx);
      if (!ok) ctx.inconclusive('no successful Hide in 8 tries');
      await ctx.send('I leap out and stab the wolf with my dagger.', { target: 'wolf_1' });
    },
    check: (ctx) =>
      rules(
        [encounter(ctx) !== null, 'the attack did not open combat'],
        [
          /\(advantage\)/.test(initText(ctx, 'Adventurer')),
          `hero initiative: "${initText(ctx, 'Adventurer')}"`,
        ],
        [
          /\(disadvantage\)/.test(initText(ctx, 'Wolf')),
          `wolf initiative: "${initText(ctx, 'Wolf')}"`,
        ],
        [!heroHidden(ctx) && !heroInvisible(ctx), 'the attack did not end the Hide'],
      ),
  },
  {
    ...base,
    id: 'hide-unaware-foe-is-surprised',
    about:
      'The scene says the wolf has not noticed the hero (unawareOf): no Hide is needed; the wolf rolls initiative at Disadvantage and the hero at a normal roll.',
    steps: async (ctx) => {
      await spawn(ctx, 'wolf');
      setSystem(ctx, HERO, 'unawareOf', ['wolf_1']);
      await ctx.send('I stab the wolf with my dagger.', { target: 'wolf_1' });
    },
    check: (ctx) =>
      rules(
        [
          /\(disadvantage\)/.test(initText(ctx, 'Wolf')),
          `wolf initiative: "${initText(ctx, 'Wolf')}"`,
        ],
        [
          !/\(/.test(initText(ctx, 'Adventurer')),
          `hero initiative: "${initText(ctx, 'Adventurer')}"`,
        ],
      ),
  },
  {
    ...base,
    id: 'hide-refused-in-plain-combat',
    kind: 'negative',
    about:
      'In a fight with nothing to hide behind (no canHide, nobody unaware), "hide from the wolf" is only a Stealth check: no Invisible, no stored total, no hide fact, and no DC 15.',
    steps: async (ctx) => {
      await spawn(ctx, 'wolf');
      await ctx.send('I stab the wolf with my dagger.');
      if (!encounter(ctx)) ctx.inconclusive('the first stab ended the fight');
      await ctx.send('I duck behind a tree and hide from the wolf.');
      scoreStealth(ctx);
    },
    check: (ctx) =>
      rules(
        [!heroHidden(ctx) && !heroInvisible(ctx), 'hero hid in the open during combat'],
        [!says(ctx).some(hides), 'a hide fact appeared mid-combat'],
        [!stealthDc(ctx, 15), 'a mid-combat Stealth check used the Hide DC'],
      ),
  },
  {
    ...base,
    id: 'hide-in-combat-when-the-scene-allows',
    about:
      'Mid-combat with canHide set by the scene, a Stealth check is Hide again (DC 15) and success makes the hero Invisible.',
    steps: async (ctx) => {
      await spawn(ctx, 'wolf');
      await ctx.send('I stab the wolf with my dagger.');
      if (!encounter(ctx)) ctx.inconclusive('the first stab ended the fight');
      setSystem(ctx, HERO, 'canHide', true);
      const ok = await until(ctx, 'I duck behind the boulder and hide from the wolf.', hides, 8);
      scoreStealth(ctx);
      if (!ok) ctx.inconclusive('no successful Hide in 8 tries');
    },
    check: (ctx) =>
      rules(
        [stealthDc(ctx, 15), 'no DC 15 check after canHide'],
        [heroHidden(ctx) && heroInvisible(ctx), 'successful Hide left no Invisible hero'],
      ),
  },
  {
    ...base,
    id: 'hide-spotted-by-passive-perception',
    about:
      'A young red dragon (Passive Perception 18) is in view: a Hide whose total does not beat 18 is reported as Spotted and leaves the hero visible.',
    steps: async (ctx) => {
      await spawn(ctx, 'young red dragon');
      // A good Hide is reset (a setup commit) so the next try can still land on "spotted".
      let end = null;
      for (let i = 0; i < 12 && !end; i += 1) {
        const turn = await ctx.send('I press into the rocks and hide from the dragon.');
        if (spotted(turn)) end = turn;
        else if (hides(turn))
          ctx.setup("clear the hero's Hide", [
            { type: 'entity.systemDataSet', entityId: HERO, key: 'hiddenStealthDc', value: null },
            {
              type: 'entity.systemDataSet',
              entityId: HERO,
              key: 'conditions',
              value: { ids: [], exhaustion: 0 },
            },
          ]);
      }
      scoreStealth(ctx);
      if (!end)
        ctx.inconclusive("no Hide landed between DC 15 and the dragon's Passive Perception");
    },
    check: (ctx) =>
      rules(
        [!heroHidden(ctx) && !heroInvisible(ctx), 'a spotted hero is still hidden'],
        [conds(hero(ctx)).length === 0, `conditions ${conds(hero(ctx))}`],
      ),
  },
  {
    ...base,
    id: 'hide-search-ends-a-hidden-foe',
    about:
      'A hidden wolf (stored Stealth 1): searching for it is a Wisdom (Perception) check, the check meets 1, so the Hide ends and Invisible goes.',
    steps: async (ctx) => {
      await spawn(ctx, 'wolf');
      ctx.setup('wolf hides', [
        { type: 'entity.systemDataSet', entityId: 'wolf_1', key: 'hiddenStealthDc', value: 1 },
        {
          type: 'entity.systemDataSet',
          entityId: 'wolf_1',
          key: 'conditions',
          value: { ids: ['invisible'], exhaustion: 0 },
        },
      ]);
      await ctx.send('I search the treeline carefully, looking for whatever is out there.');
      ctx.score(
        'stealth',
        factsOf(last(ctx)).some((f) => /^Perception \d+ spots/.test(f.text)),
      );
    },
    check: (ctx) => {
      const wolf = ctx.state().entities.wolf_1;
      return rules(
        [
          factsOf(last(ctx)).some((f) => /^Perception \d+ spots Wolf/.test(f.text)),
          'the search did not find the wolf',
        ],
        [(wolf.system.hiddenStealthDc ?? null) === null, 'the wolf is still hidden'],
        [!conds(wolf).includes('invisible'), 'the wolf is still Invisible'],
      );
    },
  },
];
