import {
  applyEvents,
  createInitialState,
  type ActionMenu,
  type Fact,
  type MenuTarget,
} from '@iron-scribe/engine-core';
import { makeEntity } from '@iron-scribe/engine-core/testing';
import { describe, expect, it } from 'vitest';

import { buildDecisionPrompt, buildIntentPrompt, buildNarrationPrompt } from './prompts.js';
import { buildDecisionSchema } from './schemas.js';

const named = (
  id: string,
  name: string,
  attitude: string,
  proximity: 'engaged' | 'nearby' | 'gone' = 'engaged',
) => makeEntity(id, { name, proximity, system: { attitude } });

const state = applyEvents(
  createInitialState({ seed: 1 }),
  [
    makeEntity('hero', { name: 'Mira' }),
    named('rat_1', 'Rat', 'hostile'),
    named('rat_2', 'Rat', 'hostile'),
    named('guard_1', 'Guard', 'friendly'),
    named('wolf_1', 'Wolf', 'hostile', 'gone'),
    named('bandit_1', 'Bandit', 'hostile', 'nearby'),
  ].map((entity) => ({ type: 'entity.spawned' as const, entity })),
);

const scene = (facts: Fact[], input = 'I attack') =>
  buildNarrationPrompt(input, facts, state, 'hero').scene;

/** Facts an NPC step produced, tagged the way the combat loop tags them. */
const npc = (
  source: string,
  targetIds: string[],
  facts: Array<[string, string]>,
  hostile = true,
): Fact[] => facts.map(([key, text]) => ({ key, text, source, targetIds, hostile }));

/** Neutral menu: T1 is a downed ally, T2 a standing enemy. */
const targetMenu: ActionMenu = {
  actions: [
    {
      alias: 'A1',
      actionId: 'weapon:blade',
      label: 'Blade',
      needsTarget: true,
      validTargets: ['T2'],
    },
    {
      alias: 'A2',
      actionId: 'spell:bolts',
      label: 'Bolts',
      needsTarget: true,
      maxTargets: 3,
      validTargets: ['T2'],
    },
    { alias: 'A3', actionId: 'spell:mend', label: 'Mend', needsTarget: true },
    { alias: 'A4', actionId: 'spell:mend:self', label: 'Mend (self)', needsTarget: false },
    {
      alias: 'A5',
      actionId: 'spell:volley',
      label: 'Volley',
      needsTarget: true,
      maxTargets: 3,
      validTargets: ['T3', 'T2'],
    },
    {
      alias: 'A6',
      actionId: 'weapon:empty',
      label: 'Empty swing',
      needsTarget: true,
      validTargets: [],
    },
  ],
  targets: [
    { alias: 'T1', entityId: 'ally_1', label: 'Ally' },
    { alias: 'T2', entityId: 'foe_1', label: 'Enemy' },
    { alias: 'T3', entityId: 'foe_2', label: 'Second enemy' },
  ],
};

const actionLines = (scene: string): string[] =>
  scene
    .split('Targets:\n')[0]
    ?.split('Actions:\n')[1]
    ?.trim()
    .split('\n')
    .filter((line) => /^A\d/.test(line)) ?? [];

const decisionOf = (
  actionAlias: string,
  targetAlias: string | null,
): {
  kind: 'action';
  actionAlias: string;
  targetAlias: string | null;
  secondaryTargetAlias: null;
  tertiaryTargetAlias: null;
} => ({
  kind: 'action',
  actionAlias,
  targetAlias,
  secondaryTargetAlias: null,
  tertiaryTargetAlias: null,
});

describe('decision prompt legal targets', () => {
  const lastEnemy: MenuTarget = { alias: 'T2', entityId: 'foe_1', label: 'Enemy' };
  const lastAlly: MenuTarget = { alias: 'T1', entityId: 'ally_1', label: 'Ally' };

  it('annotates each action line with legal targets and keeps alias, id, label and slot count', () => {
    const lines = actionLines(buildDecisionPrompt(targetMenu, 'I strike').scene);
    expect(lines).toHaveLength(6);
    expect(lines[0]).toBe('A1 weapon:blade — Blade (valid targets: T2)');
    expect(lines[1]).toBe('A2 spell:bolts — Bolts (up to 3 targets) (valid targets: T2)');
    expect(lines[2]).toBe('A3 spell:mend — Mend');
    expect(lines[3]).toBe('A4 spell:mend:self — Mend (self) (no target)');
    expect(lines[4]).toBe('A5 spell:volley — Volley (up to 3 targets) (valid targets: T3, T2)');
    expect(lines[5]).toBe('A6 weapon:empty — Empty swing (no legal targets)');
    expect(lines[5]).not.toMatch(/\bno target\b/);
    expect(lines.join('\n')).not.toContain('no target available');
  });

  it('tells the model to skip an action with no legal targets and reserves (no target) for self actions', () => {
    const scene = buildDecisionPrompt(targetMenu, 'I strike').scene;
    expect(scene).toMatch(/skip/i);
    expect(scene).toContain('(no legal targets)');
    expect(scene).toContain('Actions:');
    expect(scene).toContain('Targets:');
    expect(scene).toContain('Player:');
    const self = actionLines(scene).find((line) => line.startsWith('A4 '));
    expect(self).toMatch(/\bno target\b/);
    const empty = actionLines(scene).find((line) => line.startsWith('A6 '));
    expect(empty).not.toMatch(/\bno target\b/);
  });

  it('scopes the default target to the chosen action and drops the unconditional T1 wording', () => {
    const absent = buildDecisionPrompt(targetMenu, 'I strike').scene;
    expect(absent).not.toContain('T1, the first target');
    expect(absent).not.toMatch(/use T1 \(/);
    expect(absent).toMatch(/first alias/i);
    expect(absent).toMatch(/T1/);
    expect(absent).toMatch(/kind ["']?none["']?/i);

    const legal = buildDecisionPrompt(targetMenu, 'again', lastEnemy).scene;
    expect(legal).toContain('use T2 (Enemy)');
    expect(legal).toMatch(/only if/i);
    expect(legal).not.toContain('T1, the first target');

    const illegal = buildDecisionPrompt(targetMenu, 'again', lastAlly).scene;
    expect(illegal).toContain('use T1 (Ally)');
    expect(illegal).toMatch(/only if/i);
    expect(illegal).not.toContain('T1, the first target');

    const emptyTargets: ActionMenu = { ...targetMenu, targets: [] };
    const empty = buildDecisionPrompt(emptyTargets, 'I strike').scene;
    expect(empty).not.toContain('T1, the first target');
    expect(empty).toMatch(/kind ["']?none["']?/i);
  });

  it('agrees with the decision schema on the first parse', () => {
    const schema = buildDecisionSchema(targetMenu);
    expect(schema.safeParse(decisionOf('A1', 'T1')).success).toBe(false);
    expect(schema.safeParse(decisionOf('A1', 'T2')).success).toBe(true);
    expect(schema.safeParse(decisionOf('A3', 'T1')).success).toBe(true);
    expect(schema.safeParse(decisionOf('A4', null)).success).toBe(true);
    expect(schema.safeParse(decisionOf('A6', 'T2')).success).toBe(false);
  });
});

const DND_STATIC = [
  'Magic Missile',
  'Burning Hands',
  'goblin_warrior_1',
  'the goblin',
  'goblin',
  'dragon',
  'wolf',
  'bandit',
  'dagger',
];

const neutralState = applyEvents(
  createInitialState({ seed: 1 }),
  [
    makeEntity('hero', { name: 'Mira' }),
    named('scout_1', 'Scout', 'hostile'),
    named('rider_1', 'Rider', 'hostile', 'nearby'),
  ].map((entity) => ({ type: 'entity.spawned' as const, entity })),
);

describe('ruleset-neutral prompt examples', () => {
  it('keeps static decision, narration and intent instructions free of named D&D examples', () => {
    const decision = buildDecisionPrompt(
      {
        actions: [
          { alias: 'A1', actionId: 'weapon:blade', label: 'Blade', needsTarget: true },
          {
            alias: 'A2',
            actionId: 'spell:burst',
            label: 'Burst',
            needsTarget: true,
            maxTargets: 3,
          },
        ],
        targets: [{ alias: 'T1', entityId: 'scout_1', label: 'Scout' }],
      },
      'I strike',
    ).scene;
    const narration = buildNarrationPrompt(
      'I wait',
      [{ key: 'attack', text: '9 vs AC 12, hit' }],
      neutralState,
      'hero',
    ).scene;
    const intent = buildIntentPrompt(neutralState, 'hero', 'I wait').scene;
    for (const name of DND_STATIC) {
      expect(decision).not.toContain(name);
      expect(narration).not.toContain(name);
      expect(intent).not.toContain(name);
    }
    expect(decision).toContain('a multi-hit action');
    expect(decision).toContain('an area effect');
    expect(decision).toContain('T1, T1, T2');
    expect(narration).toContain('creature_1');
    expect(narration).toContain('the creature');
    expect(narration).toContain('Creatures in scene:');
    expect(narration).toContain('Nearby (in the distance, not engaged):');
    expect(intent).toContain('Present:');
    expect(intent).toContain('Nearby (not engaged):');
    expect(intent).toContain('spawnIsNew');
    expect(intent).toContain('wantsAction');
  });

  it('still prints supplied action labels, creature names and player text verbatim', () => {
    const decision = buildDecisionPrompt(
      {
        actions: [
          {
            alias: 'A2',
            actionId: 'spell:burning-hands',
            label: 'Burning Hands',
            needsTarget: true,
            maxTargets: 3,
          },
        ],
        targets: [{ alias: 'T1', entityId: 'goblin_warrior_1', label: 'Goblin Warrior' }],
      },
      'I cast Burning Hands',
    ).scene;
    expect(decision).toContain('A2 spell:burning-hands — Burning Hands (up to 3 targets)');
    expect(decision).toContain('T1 goblin_warrior_1 — Goblin Warrior');
    expect(decision).toContain('Player: I cast Burning Hands');

    const narration = buildNarrationPrompt(
      'I stab the goblin',
      [{ key: 'attack', text: '15 vs AC 12, hit' }],
      applyEvents(
        createInitialState({ seed: 1 }),
        [
          makeEntity('hero', { name: 'Mira' }),
          named('goblin_warrior_1', 'Goblin Warrior', 'hostile'),
        ].map((entity) => ({ type: 'entity.spawned' as const, entity })),
      ),
      'hero',
    ).scene;
    expect(narration).toContain('goblin_warrior_1 = Goblin Warrior');
    expect(narration).toContain('I stab the goblin');

    const intent = buildIntentPrompt(state, 'hero', 'A goblin appears').scene;
    expect(intent).toContain('rat_1 — Rat');
    expect(intent).toContain('Player: A goblin appears');
  });
});

describe('prompts for spells and several targets', () => {
  it('says which actions take several targets', () => {
    const prompt = buildDecisionPrompt(
      {
        actions: [
          { alias: 'A1', actionId: 'weapon:dagger', label: 'Dagger', needsTarget: true },
          {
            alias: 'A2',
            actionId: 'spell:burning-hands',
            label: 'Burning Hands',
            needsTarget: true,
            maxTargets: 3,
          },
        ],
        targets: [{ alias: 'T1', entityId: 'rat_1', label: 'Rat' }],
      },
      'burn them',
    );
    expect(prompt.scene).toContain('A1 weapon:dagger — Dagger\n');
    expect(prompt.scene).toContain('A2 spell:burning-hands — Burning Hands (up to 3 targets)');
    expect(prompt.scene).toContain('secondaryTargetAlias');
  });

  it('turns a save fact into a plain outcome with display names, not ids', () => {
    const text = scene([
      { key: 'use', text: 'hero casts Burning Hands' },
      { key: 'save', text: 'rat_1 Dexterity save 4 vs DC 13, failure' },
      { key: 'save', text: 'rat_2 Dexterity save 19 vs DC 13, success' },
      { key: 'damage', text: '9 fire' },
    ]);
    expect(text).toContain('Outcome: Rat fails the saving throw and takes the effect in full.');
    expect(text).toContain('Outcome: Rat makes the saving throw and avoids most of the effect.');
    expect(text).not.toContain('Outcome: rat_');
    expect(text).not.toContain('Nobody is wounded');
  });
});

describe('7C.1 narration grounding', () => {
  it('lists only present creatures and separates scene presence from memory', () => {
    const text = scene([{ key: 'attack', text: '9 vs AC 12, hit' }], 'I attack the wolf');
    expect(text).toContain('Creatures in scene:\nrat_1 = Rat\nrat_2 = Rat\nguard_1 = Guard\n');
    expect(text).toContain('Nearby (in the distance, not engaged):\nbandit_1 = Bandit\n');
    expect(text).not.toContain('wolf_1');
    expect(text).not.toContain('hero = ');
    expect(text).toContain('memory or background only');
    expect(text).toContain('Never bring in a creature that is not listed');
    expect(text).toContain('Player line (tone and intent only, not an event');
  });

  it('does not ban history outright: off-screen mentions stay allowed as background', () => {
    const text = scene([{ key: 'attack', text: '9 vs AC 12, hit' }]);
    expect(text).not.toMatch(/never mention any other/i);
    expect(text).toContain('may be mentioned as memory or background');
  });

  it('forbids unrolled inner states but allows visible reactions to the facts', () => {
    const text = scene([{ key: 'attack', text: '9 vs AC 12, hit' }]);
    expect(text).toContain('secretly notices, spots, feels, thinks, or means to do next');
    expect(text).toContain('a flinch from a hit');
  });
});

describe('7C.1 outcome attribution', () => {
  it('labels the hero attack as yours and an NPC attack by its name', () => {
    const mine = scene([{ key: 'attack', text: '4 vs AC 12, miss' }]);
    expect(mine).toContain('Outcome: Your attack MISSES.');
    const hit = scene([{ key: 'attack', text: '15 vs AC 12, hit' }]);
    expect(hit).toContain('Outcome: Your attack HITS.');
    const theirs = scene([
      { key: 'npc_attack', text: 'Rat (Bite): 4 vs AC 12, miss', source: 'rat_1' },
    ]);
    expect(theirs).toContain("Outcome: Rat's attack MISSES.");
    expect(theirs).not.toContain('Your attack');
  });

  it('names a defeated creature by display name', () => {
    const text = scene([
      { key: 'attack', text: '15 vs AC 12, hit' },
      { key: 'defeated', text: 'rat_1' },
    ]);
    expect(text).toContain('Outcome: Rat is DEFEATED and falls.');
    expect(text).not.toContain('rat_1 is DEFEATED');
  });

  it('says the hero is unharmed when a hostile step aimed at them landed nothing', () => {
    const text = scene([
      { key: 'attack', text: '15 vs AC 12, hit' },
      { key: 'damage', text: '3 piercing' },
      { key: 'hp', text: 'rat_2 1/10' },
      ...npc('rat_1', ['hero'], [['npc_attack', 'Rat (Bite): 4 vs AC 12, miss']]),
    ]);
    expect(text).toContain('You take no damage from the enemy attack.');
  });

  it('never says unharmed when one sub-attack of a Multiattack hit the hero', () => {
    const text = scene(
      npc(
        'rat_1',
        ['hero'],
        [
          ['npc_attack', 'Rat (Bite): 4 vs AC 12, miss'],
          ['npc_attack', 'Rat (Bite): 16 vs AC 12, hit'],
          ['damage', '2 piercing'],
          ['hp', 'hero 6/10'],
        ],
      ),
    );
    expect(text).not.toContain('You take no damage');
  });

  it('never says unharmed when the NPC aimed at an ally, or when nobody was aimed at', () => {
    const ally = scene(npc('rat_1', ['guard_1'], [['npc_attack', 'Rat (Bite): 4 vs AC 12, miss']]));
    expect(ally).not.toContain('You take no damage');
    const none = scene([{ key: 'attack', text: '15 vs AC 12, hit' }]);
    expect(none).not.toContain('You take no damage');
  });

  it('a hero heal earlier in the turn does not stand in for an enemy hit', () => {
    const text = scene([
      { key: 'heal', text: 'hero regains 4 HP' },
      { key: 'hp', text: 'hero 10/10' },
      ...npc('rat_1', ['hero'], [['npc_attack', 'Rat (Bite): 4 vs AC 12, miss']]),
    ]);
    expect(text).toContain('You take no damage from the enemy attack.');
  });

  it('ignores a friendly NPC step when deciding the hero was unharmed', () => {
    const text = scene(
      npc('guard_1', ['hero'], [['npc_attack', 'Guard (Spear): 4 vs AC 12, miss']], false),
    );
    expect(text).not.toContain('You take no damage');
  });

  it('treats a 0-damage immunity hit as unharmed and nobody wounded', () => {
    const text = scene(
      npc(
        'rat_1',
        ['hero'],
        [
          ['npc_attack', 'Rat (Bite): 16 vs AC 12, hit'],
          ['damage', '0 fire (immunity)'],
        ],
      ),
    );
    expect(text).toContain('You take no damage from the enemy attack.');
    expect(text).toContain('Nobody is wounded in this scene.');
  });

  it('a failed save aimed at the hero is not unharmed; a made save with no damage is', () => {
    const hit = scene(
      npc(
        'rat_1',
        ['hero'],
        [
          ['use', 'rat_1 uses Acid Spit'],
          ['save', 'hero Dexterity save 4 vs DC 12, failure'],
          ['damage', '5 acid'],
          ['hp', 'hero 5/10'],
        ],
      ),
    );
    expect(hit).toContain('Outcome: You fail the saving throw and take the effect in full.');
    expect(hit).not.toContain('You take no damage');
    const dodged = scene(
      npc(
        'rat_1',
        ['hero'],
        [
          ['use', 'rat_1 uses Acid Spit'],
          ['save', 'hero Dexterity save 18 vs DC 12, success'],
        ],
      ),
    );
    expect(dodged).toContain('Outcome: You make the saving throw and avoid most of the effect.');
    expect(dodged).toContain('You take no damage from the enemy attack.');
  });
});

describe('action costs and turn budget (8B.07)', () => {
  const costMenu = (turnBudget?: ActionMenu['turnBudget']): ActionMenu => ({
    actions: [
      {
        alias: 'A1',
        actionId: 'weapon:blade',
        label: 'Blade',
        needsTarget: true,
        cost: 'action',
      },
      {
        alias: 'A2',
        actionId: 'spell:mend:self',
        label: 'Mend (self)',
        needsTarget: false,
        cost: 'bonus',
      },
      {
        alias: 'A3',
        actionId: 'combat:end-turn',
        label: 'End Turn',
        needsTarget: false,
        cost: 'endTurn',
      },
    ],
    targets: [{ alias: 'T1', entityId: 'foe_1', label: 'Enemy' }],
    ...(turnBudget ? { turnBudget } : {}),
  });

  it('tags supplied costs and keeps alias-first lines, (no target), and contiguous Targets', () => {
    const scene = buildDecisionPrompt(
      costMenu({ action: true, bonus: true, canEndTurn: true }),
      'I wait',
    ).scene;
    const lines = actionLines(scene);
    expect(lines[0]).toBe('A1 weapon:blade — Blade [Action]');
    expect(lines[1]).toBe('A2 spell:mend:self — Mend (self) [Bonus Action] (no target)');
    expect(lines[2]).toBe('A3 combat:end-turn — End Turn [End Turn] (no target)');
    expect(scene).toContain('Targets:\nT1 foe_1 — Enemy\n\n');
    expect(scene).toMatch(/End Turn only when the player explicitly ends or passes/i);
    expect(scene).toMatch(/kind ["']none["']/);
  });

  it('prints a partial, empty, or absent budget without breaking the Targets block', () => {
    const partial = buildDecisionPrompt(
      costMenu({ action: true, bonus: false, canEndTurn: true }),
      'I wait',
    ).scene;
    expect(partial).toContain('Budget: Action');
    expect(partial).not.toContain('Budget: Action, Bonus');
    expect(partial.split('Targets:\n')[1]?.split('\n\n')[0]).toBe('T1 foe_1 — Enemy');

    const empty = buildDecisionPrompt(
      costMenu({ action: false, bonus: false, canEndTurn: true }),
      'I wait',
    ).scene;
    expect(empty).toContain('Budget: none');

    const absent = buildDecisionPrompt(costMenu(), 'I wait').scene;
    expect(absent).not.toContain('Budget:');
    expect(actionLines(absent)[0]).toBe('A1 weapon:blade — Blade [Action]');
  });

  it('tells intent that ending a turn is a menu action and stance is still not', () => {
    const intent = buildIntentPrompt(neutralState, 'hero', 'I end my turn').scene;
    expect(intent).toContain('\n\nReport, in this order:');
    expect(intent).toMatch(/ending or passing a turn requests a menu action/i);
    expect(intent).toMatch(/stance or preparation/i);
    expect(intent).toMatch(/wantsAction to false/);
  });
});
