/**
 * One ordered list of column-creating preprocessing steps (categorical, K-means,
 * and PCA), in request order.
 */

import { AnalysisPreprocessingStep } from '../models/backend-algorithms.model';
import { BackendFilter } from '../models/filters.model';
import { isOutlierEligibleVariable } from './outlier-rules';

/** Applied descriptive preprocessing config: a map of step name → parameters. */
export type PreprocessingConfig = Record<string, unknown>;

export type CreatorName =
  | 'categorical_column_creator'
  | 'kmeans_cluster_creator'
  | 'pca_column_creator';

/** Recognized in older analyses so unavailable outputs and their dependents can be identified. */
export const RETIRED_STANDARD_SCALER = 'standard_scaler';

export interface TransformationStep {
  id: string;
  name: CreatorName | typeof RETIRED_STANDARD_SCALER;
  parameters: Record<string, unknown>;
}

/** Exaflow column codes: an identifier, not free text. */
export const COLUMN_CODE_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A random step id. `crypto.getRandomValues` works on plain-HTTP origins, unlike `randomUUID`. */
export function newStepId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export const CREATOR_NAMES: ReadonlySet<CreatorName> = new Set<CreatorName>([
  'categorical_column_creator',
  'kmeans_cluster_creator',
  'pca_column_creator',
]);

export function isStoredTransformationName(name: unknown): name is TransformationStep['name'] {
  return name === RETIRED_STANDARD_SCALER || (typeof name === 'string' && CREATOR_NAMES.has(name as CreatorName));
}

/**
 * Creators that compute on complete rows. Their source CDEs appear in `inputdata.variables`
 * and gain a missing-value drop strategy unless a strategy was selected for them.
 */
export const ROW_DROP_CREATOR_NAMES: ReadonlySet<TransformationStep['name']> = new Set([
  'kmeans_cluster_creator',
  'pca_column_creator',
]);

/**
 * Field codes a step reads from: for a categorical step the CDEs referenced inside its rule
 * filters (not the rule keys, which are enumeration labels); for K-means/PCA the clustering
 * variables.
 */
export function stepSourceVariables(step: TransformationStep): string[] {
  if (step.name === 'categorical_column_creator') {
    const rules = step.parameters['rules'];
    if (rules && typeof rules === 'object' && !Array.isArray(rules)) {
      const codes = new Set<string>();
      for (const filter of Object.values(rules as Record<string, BackendFilter>)) {
        collectFilterFieldCodes(filter, codes);
      }
      return [...codes];
    }
    return [];
  }
  if (step.name === 'kmeans_cluster_creator') {
    const reusable = step.parameters['reusable_preprocessing'] as
      | { cluster_variables?: unknown }
      | undefined;
    const variables = reusable?.cluster_variables;
    if (Array.isArray(variables)) return variables.map((v) => String(v));
    return toArray(step.parameters['variables']);
  }
  if (step.name === RETIRED_STANDARD_SCALER) return [];
  // pca_column_creator
  const base = step.parameters['reusable_preprocessing'] as
    | { base_parameters?: { variables?: unknown } }
    | undefined;
  const variables = base?.base_parameters?.variables;
  if (Array.isArray(variables)) return variables.map((v) => String(v));
  return toArray(step.parameters['variables']);
}

/** The names the step writes, from `new_column_names`. */
export function stepOutputNames(step: TransformationStep): string[] {
  const names = step.parameters['new_column_names'];
  return Array.isArray(names) ? names.map((name) => String(name)) : [];
}

/**
 * Steps that survive a pool change: a step reading a removed variable is dropped
 * whole, and so is every later step reading a dropped step's created column. A
 * surviving step that writes the same output name again makes its columns
 * available to later steps. Order and surviving step objects are preserved; the
 * input array is returned unchanged when nothing is removed.
 */
export function pruneStepsForRemovedVariables(
  steps: TransformationStep[],
  removedCodes: ReadonlySet<string>,
): TransformationStep[] {
  if (!steps.length || !removedCodes.size) return steps;
  const deadOutputs = new Set<string>();
  const survivors: TransformationStep[] = [];
  for (const step of steps) {
    const outputs = stepOutputNames(step);
    const readsDeadSource = stepSourceVariables(step)
      .some((code) => removedCodes.has(code) || deadOutputs.has(code));
    if (readsDeadSource) {
      outputs.forEach((name) => deadOutputs.add(name));
      continue;
    }
    // A surviving writer keeps its output names alive for later steps.
    outputs.forEach((name) => deadOutputs.delete(name));
    survivors.push(step);
  }
  return survivors.length === steps.length ? steps : survivors;
}

/**
 * Split backend preprocessing steps into the singleton steps (kept as a config map)
 * and the ordered column-creating transformations. Each transformation step gets a
 * fresh id so the store can reference it; the order is preserved exactly.
 */
export function splitPreprocessingSteps(
  steps: AnalysisPreprocessingStep[],
): { singletons: PreprocessingConfig; transformations: TransformationStep[] } {
  const singletons: PreprocessingConfig = {};
  const transformations: TransformationStep[] = [];

  for (const step of steps) {
    if (!isStoredTransformationName(step.name)) {
      singletons[step.name] = step.parameters;
      continue;
    }
    transformations.push({
      id: newStepId(),
      name: step.name,
      parameters: step.parameters,
    });
  }

  return { singletons, transformations };
}

/**
 * Fit-mode variable pool of a K-means/PCA card: numerical variables, where a created column
 * counts only when an earlier step writes it. The card's own outputs are left out.
 */
export function fitVariablePool(steps: TransformationStep[], stepId: string, candidates: any[]): any[] {
  const index = steps.findIndex((step) => step.id === stepId);
  const earlier = new Set((index === -1 ? steps : steps.slice(0, index)).flatMap((step) => stepOutputNames(step)));
  const own = new Set(index === -1 ? [] : stepOutputNames(steps[index]));
  const seen = new Set<string>();
  return candidates.filter((variable) => {
    const code = String(variable?.code ?? '');
    if (!code || seen.has(code) || own.has(code) || !isOutlierEligibleVariable(variable)) return false;
    if (variable?.isCreatedColumn && !earlier.has(code)) return false;
    seen.add(code);
    return true;
  });
}

/**
 * Codes picked from a fit pool: CDEs start selected and created columns start unselected
 * (clustering raw variables with components built from them is opt-in). A toggle flips the default.
 */
export function fitSelectedCodes(pool: any[], toggled: ReadonlySet<string>): string[] {
  return pool
    .filter((variable) => !!variable?.isCreatedColumn === toggled.has(String(variable.code)))
    .map((variable) => String(variable.code));
}

function toArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map((v) => String(v)) : [];
}

/** Collect the field codes referenced by a filter tree into the given set. */
function collectFilterFieldCodes(logic: unknown, codes: Set<string>): void {
  if (!logic || typeof logic !== 'object') return;
  const node = logic as { field?: unknown; id?: unknown; rules?: unknown };
  if (Array.isArray(node.rules)) {
    node.rules.forEach((child) => collectFilterFieldCodes(child, codes));
    return;
  }
  if (typeof node.field === 'string') {
    codes.add(node.field);
  } else if (typeof node.id === 'string') {
    codes.add(node.id);
  }
}
