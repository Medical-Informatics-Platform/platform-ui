/**
 * One ordered list of column-creating preprocessing steps (categorical, K-means,
 * PCA, and the standard scaler), replacing the per-name map the applied-preprocessing
 * store used to keep. Ports the Exaflow contract where every column-creating step is a
 * `*_column_creator` / `kmeans_cluster_creator` / `standard_scaler` step in request order.
 */

import { AnalysisPreprocessingStep } from '../models/backend-algorithms.model';
import { BackendFilter } from '../models/filters.model';
import { isOutlierEligibleVariable } from './outlier-rules';

/** Applied descriptive preprocessing config: a map of step name → parameters. */
export type PreprocessingConfig = Record<string, unknown>;

export type CreatorName =
  | 'categorical_column_creator'
  | 'kmeans_cluster_creator'
  | 'pca_column_creator'
  | 'standard_scaler';

export interface TransformationStep {
  id: string;
  name: CreatorName;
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
  'standard_scaler',
]);

/**
 * Creators whose `stepSourceVariables` are data CDEs the run reads, unlike
 * `categorical_column_creator`, whose sources are filter fields handled elsewhere. The
 * input-variable collector must list them: every CDE a step reads has to appear in
 * `inputdata.variables` or exaflow cannot resolve the step's parameters.
 */
export const DATA_CDE_CREATOR_NAMES: ReadonlySet<CreatorName> = new Set<CreatorName>([
  'kmeans_cluster_creator',
  'pca_column_creator',
  'standard_scaler',
]);

/**
 * The {@link DATA_CDE_CREATOR_NAMES} subset whose new CDE sources gain a `drop` strategy in
 * the missing-values step: K-means and PCA compute on complete rows, and the injected
 * strategies also keep a handler present (non-blank) when every role is a created column.
 * `standard_scaler` is deliberately absent: exaflow fits it from pooled sufficient
 * statistics that ignore missing values per source ("missing values are ignored during
 * fitting and remain missing in the output"), so dropping its source rows would change
 * the fitted distributions and contradict the documented behaviour. Its sources still
 * appear in `inputdata.variables` via {@link DATA_CDE_CREATOR_NAMES}.
 */
export const ROW_DROP_CREATOR_NAMES: ReadonlySet<CreatorName> = new Set<CreatorName>([
  'kmeans_cluster_creator',
  'pca_column_creator',
]);

/**
 * Field codes a step reads from: for a categorical step the CDEs referenced inside its rule
 * filters (not the rule keys, which are enumeration labels); for K-means/PCA the clustering
 * variables; for the standard scaler its source variables.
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
  if (step.name === 'standard_scaler') {
    return toArray(step.parameters['source_variables']);
  }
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
    if (!CREATOR_NAMES.has(step.name as CreatorName)) {
      singletons[step.name] = step.parameters;
      continue;
    }
    transformations.push({
      id: newStepId(),
      name: step.name as CreatorName,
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
