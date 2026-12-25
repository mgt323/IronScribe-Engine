import type { Rng } from '@iron-scribe/dice';
import {
  applyEvents,
  EngineError,
  type CoreEvent,
  type Entity,
  type Fact,
  type GameState,
  type Resolution,
} from '@iron-scribe/engine-core';

import type { Catalog } from '../catalog/catalog.js';
import { savingThrow } from './checks.js';
import { isIncapacitated, readConditions } from './conditions.js';
import { readCreature } from './creature.js';
import { downedOutcome, isDead } from './death-saves.js';
import {
  clearIncapacitatedEffects,
  concentratingEffect,
  dropConcentration,
  rollBlessBonus,
} from './effects.js';
import { applyDefenses, type DamagePart } from './damage.js';
import { hydraDamage } from './hydra.js';

export function entityOf(state: GameState, id: string): Entity {
  const found = state.entities[id];
  if (!found) throw new EngineError('unknown_entity', `Unknown entity: ${id}`);
  return found;
}

function damageFacts(parts: ReturnType<typeof applyDefenses>): Fact[] {
  return parts.map((part) => {
    const note = part.notes.length > 0 ? ` (${part.notes.join('; ')})` : '';
    return { key: 'damage', text: `${String(part.amount)} ${part.type}${note}` };
  });
}

function resolvePostDamageConcentration(
  running: GameState,
  defenderId: string,
  total: number,
  catalog: Catalog,
  rng: Rng,
): Resolution {
  const after = entityOf(running, defenderId);
  const conditions = readConditions(after);
  if (after.hp.current <= 0 || isDead(after) || isIncapacitated(conditions)) {
    const reason = after.hp.current <= 0 || isDead(after) ? 'reduced to 0 HP' : 'incapacitated';
    return clearIncapacitatedEffects(running, defenderId, reason);
  }
  const active = concentratingEffect(running, defenderId);
  if (!active) return { events: [], facts: [] };

  const dc = Math.max(10, Math.floor(total / 2));
  const bless = rollBlessBonus(running, defenderId, rng);
  const view = readCreature(after, catalog);
  const save = savingThrow(rng, {
    bonus: view.saveBonus('con'),
    dc,
    conditions,
    ability: 'con',
    extraBonus: bless.bonus,
  });
  const noteText = bless.note ? ` ${bless.note}` : '';
  const outcome = save.success ? 'success' : 'failure';
  const checkFact: Fact = {
    key: 'concentration',
    text: save.autoFail
      ? `${after.name} Concentration save (${active.label}) auto-fail vs DC ${String(dc)}`
      : `${after.name} Concentration save (${active.label}) ${String(save.total)}${noteText} vs DC ${String(dc)}, ${outcome}`,
  };
  if (save.success) return { events: [], facts: [checkFact] };
  const dropped = dropConcentration(running, defenderId, 'failed save');
  return { events: dropped.events, facts: [checkFact, ...dropped.facts] };
}

/**
 * Rolled damage lands on one creature: defenses, hit points, and what follows
 * (a character at 0 HP is unconscious and dying or dead, a monster is defeated,
 * and Concentration saves or incapacitation cleanup run on `rng`).
 * `parts` are already rolled; only Concentration saves (and Bless on them) roll `rng`.
 */
export function dealDamage(
  state: GameState,
  defenderId: string,
  parts: readonly DamagePart[],
  critical: boolean,
  catalog: Catalog,
  rng: Rng,
): Resolution {
  const defender = entityOf(state, defenderId);
  const view = readCreature(defender, catalog);
  const applied = applyDefenses(parts, view);
  const facts: Fact[] = damageFacts(applied);
  const total = applied.reduce((sum, part) => sum + part.amount, 0);
  const hpAfter = Math.max(0, defender.hp.current - total);
  if (total > 0) {
    facts.push({ key: 'hp', text: `${defender.id} ${String(hpAfter)}/${String(defender.hp.max)}` });
  }
  const events: CoreEvent[] = [];
  if (total > 0) events.push({ type: 'entity.damaged', entityId: defender.id, amount: total });
  if (total > 0 && view.kind === 'character') {
    const downed = downedOutcome(defender, view.conditionImmunities, { total, critical });
    events.push(...downed.events);
    facts.push(...downed.facts);
  } else if (total > 0 && hpAfter === 0) {
    facts.push({ key: 'defeated', text: defender.id });
  } else if (total > 0) {
    const hydra = hydraDamage(defender, applied, total, hpAfter, state.system['encounter'] != null);
    events.push(...hydra.events);
    facts.push(...hydra.facts);
  }
  if (total > 0) {
    const running = applyEvents(state, events);
    const conc = resolvePostDamageConcentration(running, defender.id, total, catalog, rng);
    events.push(...conc.events);
    facts.push(...conc.facts);
  }
  return { events, facts };
}
