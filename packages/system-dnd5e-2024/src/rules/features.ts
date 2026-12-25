export const INNATE_SORCERY_ID = 'feature:innate-sorcery';

export interface FeatureSpec {
  readonly maxUses: number;
  readonly resetCadence: 'short' | 'long';
}

export const FEATURE_SPECS: Readonly<Record<string, FeatureSpec>> = {
  [INNATE_SORCERY_ID]: { maxUses: 2, resetCadence: 'long' },
};
