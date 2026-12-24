import type { Rng } from '@iron-scribe/dice';

import type { CoreEvent, SystemEvent } from './events.js';
import type { Entity, EntityId, GameState, JsonValue } from './state.js';

/** A system-specific engine-triggered roll. `kind` names it; other fields are the payload. */
export interface Procedure {
  readonly kind: string;
  readonly [key: string]: JsonValue;
}

/** Resource an action spends on the current turn. Absent on systems that do not price actions. */
export type ActionCost = 'action' | 'bonus' | 'free' | 'endTurn';

export interface MenuAction {
  /** Per-turn alias: "A1".. */
  readonly alias: string;
  /** Stable system key, e.g. "weapon:dagger". */
  readonly actionId: string;
  readonly label: string;
  readonly needsTarget: boolean;
  /** How many distinct targets the action takes (area effects, Magic Missile). Default 1. */
  readonly maxTargets?: number;
  /** When set, only these target aliases from `ActionMenu.targets` are legal for this action. */
  readonly validTargets?: readonly string[];
  /** Optional resource this action spends. Absent on systems that do not price actions. */
  readonly cost?: ActionCost;
}

export interface MenuTarget {
  /** Per-turn alias: "T1".. */
  readonly alias: string;
  readonly entityId: EntityId;
  readonly label: string;
}

/**
 * Effective remaining resources for the current actor's turn.
 * `true` means the resource is **usable now**: it is unspent and at least one
 * legal menu entry would use it. `false` means it is spent, or nothing legal
 * remains that would use it. Encounter state keeps the raw spent flags.
 */
export interface TurnBudget {
  readonly action: boolean;
  readonly bonus: boolean;
  readonly canEndTurn: boolean;
}

export interface ActionMenu {
  readonly actions: readonly MenuAction[];
  readonly targets: readonly MenuTarget[];
  /** Present only when the actor is mid-turn and the ruleset tracks a budget. */
  readonly turnBudget?: TurnBudget;
}

/** What callers send. */
export interface ActionRequest {
  readonly actorId: EntityId;
  readonly actionAlias: string;
  readonly targetAlias: string | null;
  /**
   * Extra targets for an action that takes several. When present and non-empty it
   * is the whole list (`targetAlias`, if also set, must equal its first entry).
   */
  readonly targetAliases?: readonly string[];
}

/** What RuleSystem.resolve receives. */
export interface ResolvedRequest {
  readonly actorId: EntityId;
  readonly action: MenuAction;
  /** The first target, or null. */
  readonly target: MenuTarget | null;
  /** Every distinct target in the order the caller gave them. Empty when none. */
  readonly targets: readonly MenuTarget[];
}

export interface Fact {
  readonly key: string;
  readonly text: string;
  /**
   * Set by the orchestrator on facts an NPC's step produced: who acted. Rules never set it.
   * Lets narration attribute outcomes without parsing text.
   */
  readonly source?: EntityId;
  /** With `source`: the creatures that step was aimed at (resolved from the NPC's menu). */
  readonly targetIds?: readonly EntityId[];
  /** With `source`: true when the acting creature is hostile to the player. */
  readonly hostile?: boolean;
}

export interface Resolution {
  readonly events: readonly CoreEvent[];
  readonly facts: readonly Fact[];
}

/** Ruleset-neutral. A concrete system validates its own attitude words. */
export interface SpawnRequest {
  readonly query: string;
  readonly count: number;
  readonly attitude?: string;
  /**
   * Combined count of every spawn in this turn, including this request.
   * Absent means this request is the whole turn. The rules reject a total above their cap.
   */
  readonly turnTotal?: number;
  /** `engaged` joins a fight. `nearby` stays in the area until the rules escalate them. Default engaged. */
  readonly proximity?: 'engaged' | 'nearby';
}

export interface SpawnCandidate {
  readonly id: string;
  readonly name: string;
}

export type SpawnResolution =
  | {
      readonly status: 'matched';
      readonly entities: readonly Entity[];
      readonly facts: readonly Fact[];
    }
  | { readonly status: 'not_found'; readonly query: string }
  | {
      readonly status: 'ambiguous';
      readonly query: string;
      readonly candidates: readonly SpawnCandidate[];
    }
  /** Spawning is refused while an encounter is active; nothing is changed. */
  | { readonly status: 'combat_active'; readonly query: string };

/** One engine-run step of an encounter, chosen by the rules (never by the model). */
export type CombatStep =
  | { readonly kind: 'action'; readonly request: ActionRequest }
  | { readonly kind: 'procedure'; readonly label: string; readonly procedure: Procedure };

/** Ids the model may use for a check. The system, not the model, picks the DC. */
export interface CheckCatalog {
  readonly abilities: readonly string[];
  readonly skills: readonly string[];
}

/** SRD-style difficulty bands. The numbers live in the rules package, not here. */
export type CheckDifficultyBand =
  'veryEasy' | 'easy' | 'medium' | 'hard' | 'veryHard' | 'nearlyImpossible';

/** Typed check context. No free-form model text. */
export interface CheckDcContext {
  readonly actorId: EntityId;
  readonly ability: string;
  readonly skill: string | null;
  readonly procedureId?: string;
  readonly difficulty?: CheckDifficultyBand;
}

export interface RuleSystem {
  readonly id: string;
  readonly checkCatalog?: CheckCatalog;
  availableActions(state: GameState, actorId: EntityId): ActionMenu;
  resolve(state: GameState, request: ResolvedRequest, rng: Rng): Resolution;
  /** Engine-triggered rolls (checks, saves, initiative). Not a player menu action. */
  runProcedure?(state: GameState, procedure: Procedure, rng: Rng): Resolution;
  /** The rules system owns the DC. The model never sends one. */
  resolveCheckDc?(state: GameState, context: CheckDcContext): number;
  /** Name a catalog entry. 0 or many matches ask the user; one match returns entities to spawn. */
  resolveSpawn?(state: GameState, request: SpawnRequest): SpawnResolution;
  /**
   * After a spawn commits during an encounter. Returns the procedure that adds
   * engaged reinforcements to the existing order, or null when nobody joins.
   */
  afterSpawn?(state: GameState, entityIds: readonly EntityId[]): Procedure | null;
  /**
   * Called before a targeted action. Returns the procedure that opens combat
   * (e.g. initiative) when the action starts a fight that is not under way yet.
   */
  encounterStart?(state: GameState, actorId: EntityId): Procedure | null;
  /**
   * The next step of an active encounter, or null when control belongs to the
   * player (or combat is over or suspended). Every step must advance combat state.
   */
  nextCombatStep?(state: GameState, playerActorId: EntityId): CombatStep | null;
  /**
   * Called after an actor finished a step by acting (the player's menu action, or an
   * `action` combat step). A returned procedure ends that turn. `null` means the
   * player can continue (legal moves remain) or no encounter is active.
   * `procedure` combat steps already end their own turn.
   */
  turnEnd?(state: GameState, actorId: EntityId): Procedure | null;
  /**
   * The actor's whole turn when they cannot choose from a menu (D&D: a Death Saving
   * Throw at 0 HP). Non-null means: run this procedure, skip the model, and treat the
   * player's text as flavor only.
   */
  playerTurnProcedure?(state: GameState, actorId: EntityId): Procedure | null;
  /** True when the actor is out of the game for good (D&D: dead). Terminal. */
  isActorDefeated?(state: GameState, actorId: EntityId): boolean;
  /** True when `entityId` is hostile to the player side (used by narration attribution). */
  isHostile?(state: GameState, entityId: EntityId): boolean;
  applySystemEvent?(state: GameState, event: SystemEvent): GameState;
}
