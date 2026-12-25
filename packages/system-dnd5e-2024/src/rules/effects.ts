import type { CoreEvent, Fact, GameState, Resolution } from '@iron-scribe/engine-core';
import { z } from 'zod';

export const EffectKind = z.enum(['innate-sorcery', 'dodge', 'bless']);
export type EffectKind = z.infer<typeof EffectKind>;

export const EffectBoundary = z.enum(['startOfTurn', 'endOfTurn']);
export type EffectBoundary = z.infer<typeof EffectBoundary>;

export const EffectExpiry = z.strictObject({
  on: EffectBoundary,
  actorId: z.string().min(1),
  rounds: z.number().int().min(1),
});
export type EffectExpiry = z.infer<typeof EffectExpiry>;

export const TimedEffect = z.strictObject({
  id: z.string().min(1),
  kind: EffectKind,
  label: z.string().min(1),
  sourceId: z.string().min(1),
  targetIds: z.array(z.string().min(1)).min(1),
  concentration: z.boolean(),
  expires: EffectExpiry,
  clearsOnEncounterEnd: z.boolean(),
  clearsOnIncapacitated: z.boolean(),
  clearsOnRest: z.boolean(),
});
export type TimedEffect = z.infer<typeof TimedEffect>;

const TimedEffectList = z.array(TimedEffect);

export type NewTimedEffect = Omit<TimedEffect, 'id'>;

/** Reads and strictly validates `state.system.effects`. Missing key returns `[]`. */
export function readEffects(state: GameState): readonly TimedEffect[] {
  const raw = state.system['effects'];
  if (raw === undefined) return [];
  return TimedEffectList.parse(raw);
}

/** Returns all active timed effects targeting `entityId`. */
export function effectsOn(state: GameState, entityId: string): readonly TimedEffect[] {
  return readEffects(state).filter((effect) => effect.targetIds.includes(entityId));
}

/** True when `entityId` currently has at least one active effect of `kind`. */
export function hasEffect(state: GameState, entityId: string, kind: EffectKind): boolean {
  return readEffects(state).some(
    (effect) => effect.kind === kind && effect.targetIds.includes(entityId),
  );
}

/** Returns the Concentration effect owned by `casterId`, or `null`. */
export function concentratingEffect(state: GameState, casterId: string): TimedEffect | null {
  return (
    readEffects(state).find((effect) => effect.concentration && effect.sourceId === casterId) ??
    null
  );
}

function actorLabel(state: GameState, actorId: string): string {
  return state.entities[actorId]?.name ?? actorId;
}

function nextEffectId(effects: readonly TimedEffect[], kind: EffectKind, sourceId: string): string {
  const prefix = `eff:${kind}:${sourceId}:`;
  const used = new Set(effects.map((e) => e.id));
  let n = 1;
  while (used.has(`${prefix}${String(n)}`)) n += 1;
  return `${prefix}${String(n)}`;
}

function validateTargets(input: NewTimedEffect): void {
  const distinct = new Set(input.targetIds);
  if (distinct.size !== input.targetIds.length) {
    throw new Error(`effect ${input.kind} has duplicate targets`);
  }
  if (input.kind === 'bless') {
    if (input.targetIds.length < 1 || input.targetIds.length > 3) {
      throw new Error(`bless requires 1-3 distinct targets, got ${String(input.targetIds.length)}`);
    }
  } else if (input.targetIds.length !== 1 || input.targetIds[0] !== input.sourceId) {
    throw new Error(`self effect ${input.kind} must target [${input.sourceId}]`);
  }
}

function writeEffectsEvent(next: readonly TimedEffect[]): CoreEvent {
  return { type: 'state.systemDataSet', key: 'effects', value: next };
}

/** Ends the caster's owned Concentration effect, if any. No-op when absent. */
export function dropConcentration(state: GameState, casterId: string, reason: string): Resolution {
  const current = readEffects(state);
  const target = current.find((effect) => effect.concentration && effect.sourceId === casterId);
  if (target === undefined) return { events: [], facts: [] };
  const next = current.filter((effect) => effect.id !== target.id);
  const fact: Fact = {
    key: 'concentration',
    text: `${actorLabel(state, casterId)} loses Concentration on ${target.label} (${reason})`,
  };
  return { events: [writeEffectsEvent(next)], facts: [fact] };
}

/** Appends a new timed effect, enforcing one Concentration effect per source. */
export function addEffect(state: GameState, input: NewTimedEffect): Resolution {
  validateTargets(input);
  const current = readEffects(state);
  const facts: Fact[] = [];
  let base: readonly TimedEffect[] = current;
  if (input.concentration) {
    const existing = current.find(
      (effect) => effect.concentration && effect.sourceId === input.sourceId,
    );
    if (existing !== undefined) {
      base = current.filter((effect) => effect.id !== existing.id);
      facts.push({
        key: 'concentration',
        text: `${actorLabel(state, input.sourceId)} loses Concentration on ${existing.label} (replaced by ${input.label})`,
      });
    }
  }
  const id = nextEffectId(base, input.kind, input.sourceId);
  const entry = TimedEffect.parse({ ...input, id });
  const next = [...base, entry];
  return { events: [writeEffectsEvent(next)], facts };
}
