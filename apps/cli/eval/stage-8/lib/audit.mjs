/**
 * Stage 8 invariant audit. Checks engine/UI-view agreement, HP bounds,
 * multi-step turn isolation (no NPC response while the hero's turn stays open),
 * legal target enforcement, and no-op RNG/commit invariants.
 */
import { HERO } from './driver.mjs';

export function auditTurn(turn) {
  const bad = [];
  for (const [id, hp] of Object.entries(turn.after.hp)) {
    const max = turn.after.maxHp[id] ?? 0;
    if (hp < 0 || hp > max) bad.push(`${id} hp=${hp} out of 0..${max}`);
  }
  const viewBudget = turn.after.view.combat.turnBudget;
  const menuBudget = turn.after.menu.turnBudget ?? null;
  if (JSON.stringify(viewBudget) !== JSON.stringify(menuBudget)) {
    bad.push(`view.turnBudget ${JSON.stringify(viewBudget)} != menu ${JSON.stringify(menuBudget)}`);
  }
  if (turn.after.view.combat.active !== (turn.after.encounter !== null)) {
    bad.push('view.combat.active disagrees with encounter');
  }
  if (turn.kind !== 'say') return bad;

  const { status, commits } = turn.result;
  if (status === 'none' || status === 'clarify') {
    if (commits.length > 0) bad.push(`${status} turn produced ${commits.length} commits`);
    if (JSON.stringify(turn.after.rng) !== JSON.stringify(turn.before.rng)) {
      bad.push(`${status} turn moved RNG`);
    }
    return bad;
  }

  // Hero stayed on the exact same turn -> no NPC may have acted after the hero's commit.
  const sameTurn =
    turn.before.encounter !== null &&
    turn.after.encounter !== null &&
    turn.after.encounter.round === turn.before.encounter.round &&
    turn.after.encounter.turnIndex === turn.before.encounter.turnIndex;
  if (sameTurn && viewBudget !== null) {
    const heroIdx = commits.findIndex((c) => c.request?.actorId === HERO);
    if (heroIdx >= 0) {
      const npcAfter = commits.slice(heroIdx + 1).find((c) => {
        const actor = c.request?.actorId;
        return actor && actor !== HERO;
      });
      if (npcAfter) bad.push(`NPC ${npcAfter.request.actorId} acted while hero turn stayed open`);
    }
  }

  // Targeted hero action must use a legal target from the pre-turn menu.
  const heroReq = commits.map((c) => c.request).find((r) => r?.actorId === HERO);
  if (heroReq) {
    const action = turn.menu.actions.find((a) => a.alias === heroReq.actionAlias);
    const aliases = heroReq.targetAliases?.length
      ? heroReq.targetAliases
      : heroReq.targetAlias
        ? [heroReq.targetAlias]
        : [];
    const legal = action?.validTargets ?? turn.menu.targets.map((t) => t.alias);
    for (const alias of aliases) {
      if (!legal.includes(alias))
        bad.push(`hero action ${action?.actionId} targeted illegal ${alias}`);
    }
  }

  return bad;
}

export function auditCase(ctx) {
  return ctx.turns.flatMap((turn, index) =>
    auditTurn(turn).map((msg) => `turn ${index + 1} (${turn.input}): ${msg}`),
  );
}
