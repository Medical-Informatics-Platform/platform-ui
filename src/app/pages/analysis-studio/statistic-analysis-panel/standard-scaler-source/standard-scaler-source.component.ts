import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AnalysisStudioService } from '../../../../services/analysis-studio.service';
import { isOutlierEligibleVariable } from '../../../../core/outlier-rules';
import {
  COLUMN_CODE_PATTERN,
  TransformationStep,
  fitVariablePool,
  stepOutputNames,
} from '../../../../core/transformation-steps.utils';

/** Name exaflow registers the fitted StandardScaler preprocessing step under. */
const STANDARD_SCALER = 'standard_scaler';

type AppliedScalerStep = {
  source_variables: string[];
  new_column_names: string[];
};

/** Suggested output name for a source variable. */
function defaultScalerColumnName(code: string): string {
  return `${code}_scaled`;
}

/**
 * Builds standardized copies of numerical variables like the PCA card builds component
 * columns: pick distinct numerical source variables, name one output column per source,
 * and the step appends the scaled columns while keeping the sources. Each card edits one
 * `standard_scaler` step. Fitting happens inside the federated execution from pooled
 * sufficient statistics, so unlike the K-means and PCA cards no report run is needed here.
 */
@Component({
  selector: 'app-standard-scaler-source',
  imports: [FormsModule],
  templateUrl: './standard-scaler-source.component.html',
  styleUrl: './standard-scaler-source.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StandardScalerSourceComponent {
  private readonly studio = inject(AnalysisStudioService);

  /** Store step this editor writes; the Transformation stage passes one per card. */
  readonly stepId = input.required<string>();

  /**
   * Optional uniqueness check from the Transformation stage. When a name collides,
   * apply must not call upsertTransformation.
   */
  readonly columnNameError = input<(stepId: string, name: string) => string | null>();

  /** False when a later step reads this card's outputs (station Remove uses the same gate). */
  readonly canRemove = input(true);

  /** Tooltip when Remove is disabled because of dependents. */
  readonly removeTooltip = input('Remove');

  readonly error = signal<string | null>(null);
  /** Selected source variable codes, kept in pool order. */
  readonly selectedSources = signal<string[]>([]);
  /** Editable output column name per selected source code. */
  readonly columnNamesBySource = signal<Record<string, string>>({});

  readonly numericVariables = computed(() =>
    (this.studio.selectedVariables() as any[]).filter((variable) => isOutlierEligibleVariable(variable))
  );

  /**
   * Source pool: numerical CDEs plus numerical outputs of earlier transformation
   * steps. The current step's own outputs are excluded. Exaflow rejects categorical
   * sources, so the pool is numerical-only by construction.
   */
  readonly sourcePool = computed(() =>
    fitVariablePool(this.studio.appliedTransformations(), this.stepId(), [
      ...((this.studio.algorithmAssignableVariables() as any[]) ?? []),
      ...this.numericVariables(),
    ])
  );

  /**
   * Draft selections re-checked against the live pool: studio step views stay mounted,
   * so a variable removed upstream (step 1 or an earlier transformation) must never
   * reach a request. Stale codes stay invisible here; if the variable returns to the
   * pool the selection and its name come back.
   */
  readonly validSources = computed(() => {
    const poolCodes = new Set(this.sourcePool().map((variable) => String(variable.code)));
    return this.selectedSources().filter((code) => poolCodes.has(code));
  });

  readonly applied = computed((): AppliedScalerStep | null => {
    const step = this.studio.appliedTransformations().find((candidate) => candidate.id === this.stepId());
    if (!step || step.name !== STANDARD_SCALER) return null;
    const parameters = step.parameters as unknown as Partial<AppliedScalerStep> | undefined;
    if (!parameters || typeof parameters !== 'object') return null;
    const sources = parameters.source_variables;
    const names = parameters.new_column_names;
    if (!Array.isArray(sources) || !sources.length) return null;
    if (!Array.isArray(names) || names.length !== sources.length) return null;
    if (sources.some((source) => typeof source !== 'string' || !source.trim())) return null;
    if (names.some((name) => typeof name !== 'string' || !name.trim())) return null;
    return { source_variables: sources.map(String), new_column_names: names.map(String) };
  });

  toggleSource(code: string): void {
    this.error.set(null);
    const current = this.selectedSources();
    if (current.includes(code)) {
      this.selectedSources.set(current.filter((entry) => entry !== code));
      this.columnNamesBySource.update((names) => {
        const next = { ...names };
        delete next[code];
        return next;
      });
      return;
    }
    // Keep pool order so new_column_names always matches source_variables order.
    const order = this.sourcePool().map((variable) => String(variable.code));
    this.selectedSources.set(order.filter((entry) => entry === code || current.includes(entry)));
    this.columnNamesBySource.update((names) => ({
      ...names,
      [code]: names[code] ?? defaultScalerColumnName(code),
    }));
  }

  setColumnName(code: string, value: string): void {
    this.columnNamesBySource.update((current) => ({ ...current, [code]: value }));
  }

  columnNameFor(code: string): string {
    return this.columnNamesBySource()[code] ?? '';
  }

  defaultNameFor(code: string): string {
    return defaultScalerColumnName(code);
  }

  canApply(): boolean {
    const sources = this.validSources();
    if (!sources.length) return false;
    return sources.every((code) => this.columnNameFor(code).trim() !== '');
  }

  apply(): void {
    const sources = this.validSources();
    const names = sources.map((code) => this.columnNameFor(code).trim());
    if (!sources.length || names.some((name) => !name)) return;
    if (!this.validateNames(names)) return;
    this.store({ source_variables: sources, new_column_names: names });
  }

  private validateNames(names: string[]): boolean {
    for (const name of names) {
      if (!COLUMN_CODE_PATTERN.test(name)) {
        this.error.set('Use letters, digits and underscores, starting with a letter or underscore.');
        return false;
      }
    }
    if (new Set(names).size !== names.length) {
      this.error.set('Column names must be unique.');
      return false;
    }
    for (const name of names) {
      const nameError = this.columnNameError()?.(this.stepId(), name) ?? null;
      if (nameError) {
        this.error.set(nameError);
        return false;
      }
    }
    return true;
  }

  /** Writes this card's step, unless a later step reads a column the new parameters drop. */
  private store(parameters: Record<string, unknown>): void {
    const step = { id: this.stepId(), name: STANDARD_SCALER, parameters } as TransformationStep;
    const inUse = this.studio.outputsInUse(step.id, stepOutputNames(step));
    if (inUse.length) {
      this.error.set(`Used by a later step: ${inUse.join(', ')}`);
      return;
    }
    this.error.set(null);
    this.studio.upsertTransformation(step);
  }

  remove(): void {
    if (!this.canRemove()) return;
    this.error.set(null);
    this.studio.removeTransformation(this.stepId());
  }
}