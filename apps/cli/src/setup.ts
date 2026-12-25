import type { ActionMenu, GameState } from '@iron-scribe/engine-core';
import type { LlmClient } from '@iron-scribe/llm';
import { ORCHESTRATOR_PREFIX, type TurnClarification } from '@iron-scribe/orchestrator';
import {
  buildDndUiView,
  type Catalog,
  type DndCharacterSheetView,
  type DndEntityView,
  type DndUiView,
} from '@iron-scribe/system-dnd5e-2024';
import { z } from 'zod';

import { ARCHETYPE_LABEL, type Archetype } from './archetypes.js';

/** Name and backstory only. The model never chooses scores, hit points, or gear. */
export const characterIdentitySchema = z.strictObject({
  name: z.string(),
  backstory: z.string(),
});

export async function suggestCharacterIdentity(
  llm: LlmClient,
  description: string,
  archetype: Archetype = 'rogue',
): Promise<{ name: string; backstory: string }> {
  const result = await llm.generateObject({
    name: 'character_identity',
    schema: characterIdentitySchema,
    prompt: {
      prefix: ORCHESTRATOR_PREFIX,
      scene: [
        `Suggest a name and a short backstory for this Level 1 ${ARCHETYPE_LABEL[archetype].name}.`,
        'Do not choose ability scores, hit points, armor class, or equipment.',
        `Description: ${description}`,
      ].join('\n'),
      temperature: 0,
      maxOutputTokens: 512,
    },
  });
  return result.data;
}

function signed(value: number): string {
  return value >= 0 ? `+${String(value)}` : String(value);
}

function spellLines(sheet: DndCharacterSheetView): string[] {
  const sc = sheet.spellcasting;
  if (!sc) return [];
  const names = (items: readonly { readonly name: string }[]) =>
    items.map((item) => item.name).join(', ') || 'none';
  const slots = sc.slots
    .map((slot) => `level ${String(slot.level)}: ${String(slot.remaining)}/${String(slot.max)}`)
    .join(', ');
  return [
    `Spellcasting: ${sc.ability.toUpperCase()}, spell attack ${signed(sc.attackBonus)}, save DC ${String(sc.saveDc)}`,
    `Cantrips: ${names(sc.cantrips)}`,
    `Prepared spells: ${names(sc.preparedSpells)}`,
    `Spell slots: ${slots || 'none'}`,
  ];
}

function restLine(view: DndUiView): string {
  const options = [view.canShortRest ? 'short' : '', view.canLongRest ? 'long' : ''].filter(
    Boolean,
  );
  return `Rest: ${options.length > 0 ? options.join(', ') : 'unavailable'}`;
}

/** Character sheet rendered from the D&D UI view; class label and backstory are CLI metadata. */
export function formatCharacterSheet(
  state: GameState,
  actorId: string,
  catalog: Catalog,
  backstory: string | null,
  archetype: Archetype = 'rogue',
): string {
  const view = buildDndUiView(state, actorId, catalog);
  const sheet = view.sheet;
  if (!sheet) throw new Error('No character');
  const actor =
    view.engaged.find((entry) => entry.id === actorId) ??
    view.nearby.find((entry) => entry.id === actorId);
  const label = ARCHETYPE_LABEL[archetype];
  const skills = sheet.skills
    .filter((entry) => entry.proficient)
    .map((entry) => (entry.expertise ? `${entry.label} (Expertise)` : entry.label))
    .join(', ');
  const saves = sheet.saves
    .filter((entry) => entry.proficient)
    .map((entry) => `${entry.id.toUpperCase()} ${signed(entry.bonus)}`)
    .join(', ');
  const features =
    sheet.features.length > 0
      ? [
          `Features: ${sheet.features.map((f) => `${f.label} (${String(f.remaining)}/${String(f.max)})`).join(', ')}`,
        ]
      : [];
  const lines = [
    actor?.name ?? actorId,
    backstory ?? 'No backstory.',
    `Level ${String(sheet.level)} ${label.name}`,
    `Hit Die d${String(sheet.hitDie)} (${String(sheet.hitDiceRemaining)}/${String(sheet.hitDiceMax)} remaining)`,
    `HP ${String(sheet.hp.current)}/${String(sheet.hp.max)}`,
    `Proficiency Bonus ${signed(sheet.proficiencyBonus)}`,
    `Saving throws: ${saves}`,
    `Skills: ${skills}`,
    `Weapons: ${sheet.weapons.join(', ')}`,
    ...spellLines(sheet),
    ...features,
    `Armor: ${sheet.armor ?? 'none'}${sheet.shield ? ' + shield' : ''}`,
    `AC ${String(sheet.ac)}`,
    restLine(view),
  ];
  return `${lines.join('\n')}\n`;
}

function entityLine(entity: DndEntityView): string {
  const effects = entity.effects
    .map((effect) => `${effect.label} (${String(effect.roundsRemaining)}r)`)
    .join(', ');
  const extras = [
    entity.conditions.length > 0 ? entity.conditions.join(', ') : '',
    entity.exhaustion > 0 ? `exhaustion ${String(entity.exhaustion)}` : '',
    entity.attitude ?? '',
    effects,
    entity.concentratingOn ? `concentrating: ${entity.concentratingOn.label}` : '',
  ].filter((part) => part !== '');
  const tail = extras.length > 0 ? `, ${extras.join(', ')}` : '';
  return `${entity.name} (${entity.id}) ${String(entity.hp.current)}/${String(entity.hp.max)} HP, AC ${String(entity.ac)}${tail}`;
}

/** Dying and dead are explicit; stable and active heroes need no extra line. */
function heroStatusLine(view: DndUiView, actorId: string): string[] {
  if (view.combat.phase === 'dead') return ['Status: DEAD'];
  if (view.combat.phase !== 'dying') return [];
  const actor =
    view.engaged.find((entry) => entry.id === actorId) ??
    view.nearby.find((entry) => entry.id === actorId);
  const tally = actor?.deathSaves ?? null;
  return [
    `Status: DYING (successes ${String(tally?.successes ?? 0)}/3, failures ${String(tally?.failures ?? 0)}/3). Any input rolls your death save.`,
  ];
}

function pendingLines(pendingClarification: TurnClarification | null | undefined): string[] {
  if (!pendingClarification) return [];
  const lines = [`Pending: ${pendingClarification.message}`];
  if (pendingClarification.candidates.length > 0) {
    lines.push(
      `Candidates: ${pendingClarification.candidates.map((c) => `${c.id} (${c.name})`).join(', ')}`,
    );
  }
  return lines;
}

/** Present creatures plus the legal A# / T# menu. */
export function formatSceneStatus(
  state: GameState,
  actorId: string,
  catalog: Catalog,
  menu: ActionMenu,
  pendingClarification?: TurnClarification | null,
): string {
  const view = buildDndUiView(state, actorId, catalog);
  const scene = [
    ...(view.engaged.length > 0 ? view.engaged.map(entityLine) : ['(nobody)']),
    ...(view.nearby.length > 0 ? ['Nearby (not engaged):', ...view.nearby.map(entityLine)] : []),
  ];
  const actions =
    menu.actions.length > 0
      ? menu.actions.map((action) => `${action.alias} ${action.label}`)
      : ['(none)'];
  const targets =
    menu.targets.length > 0
      ? menu.targets.map((target) => `${target.alias} ${target.label}`)
      : ['(none)'];
  const combat = view.combat.active
    ? [
        `Combat: round ${String(view.combat.round)}` +
          (view.combat.phase === 'suspended' ? ' (suspended: you cannot act)' : ''),
      ]
    : [];
  const budget = view.combat.turnBudget
    ? [
        `Budget: ${
          [
            view.combat.turnBudget.action ? 'Action' : '',
            view.combat.turnBudget.bonus ? 'Bonus' : '',
          ]
            .filter(Boolean)
            .join(', ') || 'none'
        }`,
      ]
    : [];
  return [
    scene.join('\n'),
    ...combat,
    ...budget,
    ...heroStatusLine(view, actorId),
    restLine(view),
    ...pendingLines(pendingClarification),
    `You: ${actorId}`,
    `Actions: ${actions.join(', ')}`,
    `Targets: ${targets.join(', ')}`,
    '',
  ].join('\n');
}
