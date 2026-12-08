import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, Subject, catchError, finalize, forkJoin, map, of, shareReplay, takeUntil, tap } from 'rxjs';
import { SessionStorageService } from './session-storage.service';
import { D3HierarchyNode, DataModel, Group, Variable } from '../models/data-model.interface';
import { mapSpecificationsToAlgorithmConfigs } from '../core/algorithm-mappers';
import { EnumMaps } from '../core/algorithm-result-enum-mapper';
import {
  AnalysisInputData,
  AnalysisPreprocessingStep,
  AnalysisRequest,
  AnalysisCreateRequest,
  RawPreprocessingStep,
} from '../models/backend-algorithms.model';
import { BackendFilter, BackendRule } from '../models/filters.model';
import { AnalysisRunSetup, RunSetupSummaryRow } from '../models/analysis-run-setup.model';
import { AlgorithmAvailability, AlgorithmConfig } from '../models/algorithm-definition.model';
import { BackendAnalysis } from '../models/backend-analysis.model';
import { ErrorService } from './error.service';
import { AlgorithmRulesService } from './algorithm-rules.service';
import { AlgorithmNames, HistogramBinningType } from '../core/constants/algorithm.constants';
import {
  omitEmptyOptionalParameters,
  parameterDefaultsFromSchema,
  serializeAlgorithmParameterValue,
} from '../core/algorithm-parameter.utils';
import { formatFilterExpression } from '../core/filter-display.utils';
import { coerceBackendRuleValues, coerceFilterLogicValues } from '../core/filter-logic.utils';
import { outlierStrategyLabel, outlierTailLabel } from '../core/outlier-rules';
import {
  buildEnumMapForVariables,
  findDataModelByCodeVersion,
  isFreeTextCde,
  specificationAcceptsVariableType,
} from '../core/data-model.utils';
import {
  UnavailableVariablesMap,
  collectVariableCodes,
  computeUnavailableVariables,
} from '../core/variable-availability.utils';
import {
  KMEANS_CLUSTER_CREATOR,
  kmeansCreatorVariables,
} from '../core/kmeans-cluster-source.utils';
import {
  CdeMetadataIssue,
  normalizeDataModelCdes,
  summarizeCdeMetadataIssues,
} from '../core/enumeration-codes.utils';
import { resolvePreprocessingOutputs } from '../core/preprocessing-outputs.utils';
import {
  CREATOR_NAMES,
  CreatorName,
  isStoredTransformationName,
  PreprocessingConfig,
  pruneStepsForRemovedVariables,
  RETIRED_STANDARD_SCALER,
  ROW_DROP_CREATOR_NAMES,
  stepOutputNames,
  stepSourceVariables,
  splitPreprocessingSteps,
  TransformationStep,
} from '../core/transformation-steps.utils';

export type { PreprocessingConfig };

type PathologyAccessWarningKind = 'no-pathologies' | 'no-access';

interface PathologyAccessWarning {
  kind: PathologyAccessWarningKind;
  title: string;
  message: string;
}

const MISSING_VALUES_HANDLER = 'missing_values_handler';
const OUTLIER_WINSORIZER = 'outlier_winsorizer';
const APPLIED_DESCRIPTIVE_PREPROCESSING = '__applied_descriptive_preprocessing__';
/** Session-storage key for the ordered column-creating transformation steps. */
const APPLIED_TRANSFORMATIONS = '__applied_transformations__';

/** Quick-preview / diagnostic algorithms hidden from the analysis algorithm picker. */
const ALGORITHM_PANEL_EXCLUDED = new Set<string>([
  AlgorithmNames.HISTOGRAM,
  AlgorithmNames.DESCRIBE,
  AlgorithmNames.OUTLIER_REPORT,
  AlgorithmNames.LINEAR_SVM,
  'cox_regression_stacked',
]);

@Injectable({ providedIn: 'root' })
export class AnalysisStudioService {
  private http = inject(HttpClient);
  private sessionStorage = inject(SessionStorageService);
  private errorService = inject(ErrorService);
  private algorithmRulesService = inject(AlgorithmRulesService);

  private apiUrl = '/services/data-models';
  private analysisUrl = '/services/analyses';
  private dataModels: any[] = [];
  private dataModelsLoaded = false;
  private dataModelsRequest$: Observable<any[]> | null = null;

  private selectedVariablesSignal = signal<any[]>(this.sessionStorage.getItem('selectedVariables') || []);
  private selectedFiltersSignal = signal<any[]>(this.sessionStorage.getItem('selectedFilters') || []);
  private _filterLogic = signal<BackendFilter | null>(this.sessionStorage.getItem('filterLogic'));
  private algorithmYSignal = signal<any[]>(this.sessionStorage.getItem('algorithmY') || []);
  private algorithmXSignal = signal<any[]>(this.sessionStorage.getItem('algorithmX') || []);

  /**
   * The selected-variable pool, refreshed from the loaded catalog the same way the role
   * computeds are: a draft restored from before a metadata migration can carry
   * pre-migration nodes (e.g. type `real`, legacy `text`), and the catalog is the source
   * of truth for what a variable is now. Without a catalog the stored nodes are kept.
   */
  readonly selectedVariables = computed(() => this.withLiveCreatedColumns(this.selectedVariablesSignal()));
  /** Filter chips too: a restored chip can carry pre-migration enumeration labels. */
  readonly selectedFilters = computed(() => this.withLiveCreatedColumns(this.selectedFiltersSignal()));
  /** Variables assigned to the y role on the Algorithm panel. */
  readonly algorithmY = computed(() => this.withLiveCreatedColumns(this.algorithmYSignal()));
  /** Covariates assigned to the x role on the Algorithm panel. */
  readonly algorithmX = computed(() => this.withLiveCreatedColumns(this.algorithmXSignal()));

  /** Current catalog node per variable code, used to refresh restored pool and role metadata. */
  private readonly catalogVariableByCode = computed(() => {
    const model = this.selectedDataModel();
    if (!model) return new Map<string, any>();
    const { allVariables } = this.convertToD3Hierarchy(model);
    const byCode = new Map<string, any>();
    for (const node of allVariables) {
      if (node?.code) byCode.set(String(node.code), node);
    }
    return byCode;
  });

  /**
   * A created-column role node is a snapshot (a saved analysis hydrates it with no
   * categories); swap in the live node so its categories follow the creator config.
   * A restored CDE role node can carry pre-migration metadata (e.g. type `real`);
   * the loaded catalog is the source of truth for what a variable is now.
   */
  private withLiveCreatedColumns(nodes: any[]): any[] {
    const live = new Map(this.transformationColumnNodes().map((node) => [node.code, node]));
    const catalog = this.catalogVariableByCode();
    return nodes.map((node) => {
      if (node?.isCreatedColumn) return live.get(node.code) || node;
      return (node?.code ? catalog.get(String(node.code)) : undefined) || node;
    });
  }

  /**
   * Assignable pool for the Algorithm role UI: the data-model variable pool, the
   * synthetic node for the applied transformation column, plus any synthetic
   * derived role nodes hydrated from a saved analysis. Synthetic nodes never
   * belong in the variables-panel pool (real CDE nodes only).
   */
  readonly algorithmAssignableVariables = computed(() => {
    const nodes = this.selectedVariables().filter((v) => !isFreeTextCde(v));
    const created = this.transformationColumnNodes();
    if (created.length) {
      const knownCodes = new Set(nodes.map((v) => v?.code));
      for (const node of created) {
        if (node?.code && !knownCodes.has(node.code)) {
          nodes.push(node);
          knownCodes.add(node.code);
        }
      }
    } else {
      // No live transformation creator: re-include synthetic derived nodes that
      // were hydrated into the y/x roles (e.g. editing a saved analysis that
      // has a created column but no active transformation step). Synthetic nodes
      // never belong in the variables-panel pool (real CDE nodes only).
      const knownCodes = new Set(nodes.map((v) => v?.code));
      for (const role of [this.algorithmY(), this.algorithmX()]) {
        for (const node of role) {
          if (node?.isCreatedColumn && !knownCodes.has(node.code)) {
            nodes.push(node);
            knownCodes.add(node.code);
          }
        }
      }
    }
    return nodes;
  });

  getCategoricalEnumMaps(): EnumMaps {
    const items = [
      ...this.algorithmAssignableVariables(),
      ...this.selectedFilters(),
    ];
    return buildEnumMapForVariables(items);
  }

  private selectedDatasetsSignal = signal<string[]>(this.sessionStorage.getItem('selectedDatasets') || []);
  /** Set when an empty dataset write is a reconciliation, not a user reset; the reset effect consumes it. */
  private datasetResetSuppressed = false;
  /** Stateless previews: computed and returned, nothing kept. */
  private previewUrl = '/services/analyses/preview';
  /** Studio runs: the backend keeps a successful result here so saving never re-executes it. */
  private runsUrl = '/services/analyses/runs';

  lastUsedAlgorithm = signal<string | null>(this.sessionStorage.getItem('lastUsedAlgorithm') || null);
  selectedDatasets = computed(() => this.selectedDatasetsSignal());
  backendAlgorithms = signal<Record<string, AlgorithmConfig>>({});
  /** Preprocessing step name → its specification (parameters schema + outputs), from the catalog. */
  private preprocessingSpecs = signal<Record<string, RawPreprocessingStep>>({});
  /** True once `/services/specifications/preprocessing` has been fetched successfully. */
  private preprocessingCatalogLoaded = signal(false);
  selectedDataModel = signal<DataModel | null>(this.sessionStorage.getItem('selectedDataModel'));
  readonly crossSectionalModels = signal<DataModel[]>([]);
  readonly longitudinalModels = signal<DataModel[]>([]);
  readonly availableDatasets = signal<{ code: string; label: string }[]>([]);
  /**
   * Variable code → labels of the selected datasets that lack it, from the data model's
   * `datasetsVariables`. Views gray these out and refuse to select them; nothing already
   * in the pool is removed when a dataset change makes a variable unavailable.
   */
  readonly unavailableVariables = computed<UnavailableVariablesMap>(() => {
    const model = this.selectedDataModel();
    return computeUnavailableVariables(
      model?.datasetsVariables,
      this.selectedDatasets(),
      collectVariableCodes(model),
      this.availableDatasets()
    );
  });
  private pathologyAccessWarningSignal = signal<PathologyAccessWarning | null>(null);
  private readonly cdeMetadataIssuesSignal = signal<CdeMetadataIssue[]>([]);
  /** Catalog metadata that does not follow the CDE contract (retired fields, non-integer codes). */
  readonly cdeMetadataIssues = this.cdeMetadataIssuesSignal.asReadonly();
  readonly pathologyAccessWarning = this.pathologyAccessWarningSignal.asReadonly();

  private currentAnalysisUUIDSignal = signal<string | null>(null);
  readonly currentAnalysisUUID = this.currentAnalysisUUIDSignal.asReadonly();

  private editingExistingAnalysisSignal = signal(false);
  readonly editingExistingAnalysis = this.editingExistingAnalysisSignal.asReadonly();

  readonly isShared = signal<boolean>(false);

  private readonly _isRunning = signal(false);
  readonly isRunning = this._isRunning.asReadonly();

  private readonly _isSaving = signal(false);
  readonly isSaving = this._isSaving.asReadonly();

  /**
   * Run outcome for the Execution Results step. Lives here (not on the algorithm panel)
   * because the result outlives the parameters view and is read from another step.
   */
  readonly runResult = signal<any | null>(null);
  /**
   * Backend id of the kept run that produced `runResult`. Saving persists that run as it is,
   * so the saved analysis is exactly the reviewed result and nothing is executed again.
   */
  readonly runId = signal<string | null>(null);
  readonly runError = signal<string | null>(null);
  readonly lastRunSchema = signal<any[]>([]);
  /** Execution unlocks the first time a run is dispatched in this studio session. */
  readonly hasRunStarted = signal(false);
  readonly runStatusText = signal('Processing analysis...');
  /**
   * Frozen inputs of the run that produced `runResult`; null until a run is dispatched.
   * Read this instead of live state: editing a parameter does not clear a result that is
   * already on screen, so live state can describe a run that never happened. Not persisted,
   * exactly like `runResult`.
   */
  readonly runSetup = signal<AnalysisRunSetup | null>(null);
  /** Save As toast host: rendered by the Execution step, triggered from anywhere. */
  readonly saveSucceeded = signal(false);
  /** Why the last save failed, shown next to the Save As form; null while none failed. */
  readonly saveError = signal<string | null>(null);

  notifySaveSucceeded(): void {
    this.saveError.set(null);
    this.saveSucceeded.set(true);
    setTimeout(() => this.saveSucceeded.set(false), 8000);
  }

  /** code → human label for every variable the algorithm can see, shared by result views. */
  readonly variableLabelMap = computed(() => {
    const map: Record<string, string> = {};
    [...this.algorithmAssignableVariables(), ...this.selectedFilters()].forEach((item) => {
      if (item?.code && item?.label) map[item.code] = item.label;
    });
    return map;
  });
  private dataExclusionWarningsSignal = signal<string[]>([]);
  readonly dataExclusionWarnings = this.dataExclusionWarningsSignal.asReadonly();
  private excludedDatasetsSignal = signal<string[]>([]);
  readonly excludedDatasets = this.excludedDatasetsSignal.asReadonly();

  /**
   * Freezes what the next run will send. The algorithm panel calls this once the final
   * parameter values are stored, so datasets, filters, roles, preprocessing and parameters
   * are all read from the same instant the request is built from.
   */
  captureRunSetup(algorithmName: string): void {
    const configuredParameters = this.algorithmConfigurations()[algorithmName] ?? {};
    this.runSetup.set({
      algorithmKey: algorithmName,
      dataModel: this.selectedDataModel()?.label ?? this.selectedDataModel()?.code ?? null,
      datasets: [...this.selectedDatasets()],
      outcome: this.roleCodes(this.algorithmY()),
      covariates: this.roleCodes(this.algorithmX()),
      filterLogic: this.filterLogic(),
      preprocessing: this.getEffectivePreprocessingEntries(algorithmName, this.variableLabelMap(), this.getCategoricalEnumMaps()),
      parameters: { ...configuredParameters },
    });
  }

  private roleCodes(nodes: any[]): string[] {
    return (nodes ?? []).map((node) => String(node?.code ?? '').trim()).filter(Boolean);
  }

  // teardown for transient requests
  private destroy$ = new Subject<void>();

  private readonly crossValidationVariants: Record<string, string> = {
    linear_regression: 'linear_regression_cv',
    logistic_regression: 'logistic_regression_cv',
    naive_bayes_gaussian: 'naive_bayes_gaussian_cv',
    naive_bayes_categorical: 'naive_bayes_categorical_cv',
  };

  private readonly crossValidationBases: Record<string, string> = Object.entries(
    this.crossValidationVariants
  ).reduce((acc, [base, cv]) => {
    acc[cv] = base;
    return acc;
  }, {} as Record<string, string>);

  /** The specifications request, made once. Edit hydration waits on it before it resolves the saved algorithm. */
  private readonly catalogLoaded$ = this.loadBackendAlgorithms().pipe(shareReplay(1));

  constructor() {
    this.catalogLoaded$.subscribe();




    // Reset filters when no filter variables OR no rules
    effect(() => {
      const vars = this.selectedFiltersSignal();
      const logic = this._filterLogic();

      const noVars = !vars || vars.length === 0;
      const noRules = !logic || !Array.isArray(logic.rules) || logic.rules.length === 0;

      if (noVars || noRules) {
        if (this._filterLogic()) {
          this._filterLogic.set(null);
        }
      }
    });

    effect(() => {
      const selected = this.selectedDatasetsSignal();
      if (!selected) return;

      // Consume the flag on every flush: a suppressed write must not stay armed for a
      // later user reset when a nonempty write intervenes before the effect runs.
      const suppressed = this.datasetResetSuppressed;
      this.datasetResetSuppressed = false;

      // untracked: setVariables/prune used to write new y/x arrays and retrigger this effect.
      if (selected.length === 0) {
        untracked(() => {
          // A reconciliation that drops dataset codes the catalog no longer knows must not
          // read as a user reset: the draft keeps its variables and filters, so picking
          // replacement datasets does not destroy work in progress.
          if (suppressed) return;
          if (!this.selectedVariablesSignal().length && !this.selectedFiltersSignal().length) {
            return;
          }
          console.warn('No datasets selected — resetting state');
          this.setVariables([]);
          this.setFilters([]);
        });
      } else {
        untracked(() => this.refreshDataModel());
      }
    });

    // --- State Persistence ---
    const persistencePairs: Array<[string, () => unknown]> = [
      ['selectedVariables', () => this.selectedVariablesSignal()],
      ['selectedFilters', () => this.selectedFiltersSignal()],
      ['selectedDatasets', () => this.selectedDatasetsSignal()],
      ['selectedDataModel', () => this.selectedDataModel()],
      ['filterLogic', () => this._filterLogic()],
      ['algorithmY', () => this.algorithmYSignal()],
      ['algorithmX', () => this.algorithmXSignal()],
      ['algorithmConfigurations', () => this.algorithmConfigurations()],
      ['algorithmPreprocessingConfigurations', () => this.algorithmPreprocessingConfigurations()],
      ['lastUsedAlgorithm', () => this.lastUsedAlgorithm()],
    ];
    for (const [key, read] of persistencePairs) {
      effect(() => {
        this.sessionStorage.setItem(key, read());
      });
    }
  }
  setAlgorithmY(nodes: any[]): void {
    this.setRole('y', nodes);
  }

  setAlgorithmX(nodes: any[]): void {
    this.setRole('x', nodes);
  }

  private setRole(role: 'y' | 'x', nodes: any[]): void {
    const unique = this.uniqueByCode(nodes);
    const thisSignal = role === 'y' ? this.algorithmYSignal : this.algorithmXSignal;
    const otherSignal = role === 'y' ? this.algorithmXSignal : this.algorithmYSignal;
    thisSignal.set(unique);
    const codes = new Set(unique.map((v) => v.code));
    otherSignal.set(otherSignal().filter((v) => !codes.has(v.code)));
  }

  private uniqueByCode(nodes: any[]): any[] {
    const seen = new Set<string>();
    const out: any[] = [];
    for (const node of nodes ?? []) {
      const code = node?.code;
      if (code === null || code === undefined || code === '') continue;
      const key = String(code);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(node);
    }
    return out;
  }

  /** Codes of derived columns (e.g. transformation output) that must not be sent as source CDEs. */
  private derivedVariableCodes(): Set<string> {
    const codes = new Set<string>();
    for (const node of this.transformationColumnNodes()) {
      if (node?.code) codes.add(String(node.code));
    }
    return codes;
  }

  /** Minimal synthetic node for a derived column code found in a saved analysis. */
  private syntheticDerivedNode(code: string): any {
    return {
      code,
      label: code,
      name: code,
      type: 'nominal',
      enumerations: [],
      isCreatedColumn: true,
    };
  }

  /**
   * Collapse created-column enumerations to their backend-stored shape: Exaflow keeps them as a
   * `{code: code}` map, so a rule key equal to the default enumeration appears once.
   */
  private static dedupeEnumerations(enumerations: { code: string; label: string }[]): { code: string; label: string }[] {
    const seen = new Set<string>();
    const out: { code: string; label: string }[] = [];
    for (const entry of enumerations) {
      const code = String(entry?.code ?? '');
      if (!code || seen.has(code)) continue;
      seen.add(code);
      out.push(entry);
    }
    return out;
  }

  /**
   * Synthetic node for every applied transformation column, exposed in the assignable pool.
   * The created column codes always come from `new_column_names` (so they are detected as
   * derived even before the catalog specs load); the category enumerations come from the generic
   * `resolvePreprocessingOutputs` (Task 1) when its spec outputs are available.
   */
  private transformationColumnNodes(): any[] {
    const nodes: any[] = [];
    for (const step of this.requestableTransformations()) {
      const spec = this.preprocessingSpecs()[step.name];
      const resolved = spec?.outputs
        ? resolvePreprocessingOutputs(spec.outputs, step.parameters, spec.parameters)
        : null;
      const names = stepOutputNames(step);
      for (let i = 0; i < names.length; i++) {
        const column = resolved?.[i];
        // Exaflow stores a created column's enumerations as a `{code: code}` map, so a
        // rule key equal to the default enumeration collapses to one category. Dedupe here
        // to match the backend's stored shape.
        nodes.push({
          code: names[i],
          label: names[i],
          name: names[i],
          // Without a resolved spec (catalog pending or failed) PCA scores are still numerical.
          type: (column ? column.stattype === 'numerical' : step.name === 'pca_column_creator') ? 'continuous' : 'nominal',
          enumerations: AnalysisStudioService.dedupeEnumerations(column?.enumerations ?? []),
          isCreatedColumn: true,
        });
      }
    }
    return nodes;
  }

  /**
   * Transformation steps that reach the next request: carrying at least one output name, and
   * (once the catalog has loaded) present in `/services/specifications/preprocessing`.
   * Incomplete drafts and unavailable creators stay in the store for the stage UI. A step left
   * out takes its columns with it, so later steps that read them are left out too.
   */
  private requestableTransformations(): TransformationStep[] {
    const specs = this.preprocessingSpecs();
    const catalogLoaded = this.preprocessingCatalogLoaded();
    const leftOut = new Set<string>();
    return this.appliedTransformationsSignal().filter((step) => {
      const outputs = stepOutputNames(step);
      const sent = step.name !== RETIRED_STANDARD_SCALER
        && outputs.length > 0
        && (!catalogLoaded || !!specs[step.name])
        && !stepSourceVariables(step).some((code) => leftOut.has(code));
      if (!sent) outputs.forEach((name) => leftOut.add(name));
      return sent;
    });
  }

  /** Datasets the next analysis request sends: the selection minus excluded datasets. */
  requestDatasets(): string[] {
    return this.selectedDatasetsSignal().filter((ds) => !this.excludedDatasetsSignal().includes(ds));
  }

  /**
   * Created-column codes the run's roles or requestable steps depend on, but that no
   * requestable transformation produces: their creator step is stored yet inert (old catalog,
   * or an upstream step left out). The request would send those codes as raw CDEs, so the run
   * gate blocks on them instead. Empty while the catalog is loading and whenever every
   * dependency has a live creator.
   */
  unavailableCreatedColumnDependencies(): string[] {
    const requestable = this.requestableTransformations();
    const requestableIds = new Set(requestable.map((step) => step.id));
    const produced = new Set(requestable.flatMap((step) => stepOutputNames(step)));
    const inertOutputs = new Set<string>();
    for (const step of this.appliedTransformationsSignal()) {
      if (requestableIds.has(step.id)) continue;
      for (const name of stepOutputNames(step)) inertOutputs.add(name);
    }
    if (!inertOutputs.size) return [];
    const dangling = new Set<string>();
    const consider = (code: unknown): void => {
      const normalized = String(code ?? '').trim();
      if (normalized && inertOutputs.has(normalized) && !produced.has(normalized)) {
        dangling.add(normalized);
      }
    };
    for (const node of [...this.algorithmY(), ...this.algorithmX()]) consider(node?.code);
    for (const step of requestable) {
      for (const code of stepSourceVariables(step)) consider(code);
    }
    return Array.from(dangling);
  }

  /** Cohort filters the next analysis request sends, or null when there are no rules. */
  requestFilters(filterOverride?: BackendFilter | null): BackendFilter | null {
    const filterLogic = this.resolveFilterPayload(filterOverride);
    return filterLogic && Array.isArray(filterLogic.rules) && filterLogic.rules.length > 0
      ? filterLogic
      : null;
  }

  getActiveDataModelCode(): string {
    const model = this.selectedDataModel();
    if (!model?.code || !model?.version) {
      console.warn('No active data model found.');
      return 'unknown';
    }
    return `${model.code}:${model.version}`;
  }

  refreshDataModel() {
    const selected = this.selectedDatasetsSignal();
    if (!selected || selected.length === 0) return;

    this.loadAllDataModels()
      .pipe(takeUntil(this.destroy$))
      .subscribe(models => {
        const active = models.filter(m => selected.includes(m.code));
        if (!active.length) return;
        const model = active[0];
        this.selectedDataModel.set(model);

      });
  }


  /**
   * `preserveDraft` marks an empty write that is not a user reset (the variables panel
   * dropping dataset codes the catalog no longer knows): the reset effect skips it, so the
   * draft's variables and filters survive until the user picks replacement datasets.
   */
  setSelectedDatasets(datasets: string[], options?: { preserveDraft?: boolean }): void {
    if (options?.preserveDraft && datasets.length === 0 && this.selectedDatasetsSignal().length > 0) {
      this.datasetResetSuppressed = true;
    }
    this.selectedDatasetsSignal.set(datasets);
    this.clearDataExclusionWarnings();
  }

  /**
   * Names of the algorithms that can take a variable of this CDE type in at least one input slot.
   * Slots match types one-to-one, so a nominal variable does not enable an algorithm whose only
   * categorical slot is binary.
   */
  algorithmEnabled(variableType: string): string[] {
    // Normalize to array because incoming variable metadata may be scalar or array.
    const varTypes = Array.isArray(variableType) ? variableType : [variableType];
    return Object.values(this.backendAlgorithms())
      .filter((algo) => {
        const slots = [algo.inputdata?.y, algo.inputdata?.x].filter((slot) => !!slot);
        return slots.some((slot) => varTypes.some((type) => specificationAcceptsVariableType(slot, type)));
      })
      .map((algo) => algo.name);
  }

  // adds variables and adds enumerations for the algorithm panel
  addVariableAndEnrich(node: any): void {
    const currentVars = this.selectedVariables();
    if (currentVars.some(v => v.code === node.code)) {
      return;
    }

    const enabledAlgos = this.algorithmEnabled(node.type);

    const enrichedNode = {
      ...node,
      code: node.code,
      label: node.label,
      name: node.name,
      enumerations: node.enumerations,
      supportedAlgos: enabledAlgos,
    };

    // update signal
    this.selectedVariablesSignal.set([...currentVars, enrichedNode]);
    this.pruneRolesToAssignable();
  }

  setVariables(vars: D3HierarchyNode[]) {
    const previous = this.selectedVariablesSignal();
    this.selectedVariablesSignal.set(vars);
    this.pruneTransformationsForRemovedVariables(previous, vars);
    this.pruneRolesToAssignable();
    this.clearDataExclusionWarnings();
  }

  /**
   * A variable removed from the pool invalidates every transformation step that
   * reads it, and every later step reading a removed step's created column. Drop
   * them in one write so the stage cards, sessionStorage, and the next request
   * never carry a stale source. Steps applied after this point (saved-analysis
   * hydration applies its steps after setting the pool) are not subject to it.
   */
  private pruneTransformationsForRemovedVariables(previous: any[], next: any[]): void {
    const steps = this.appliedTransformationsSignal();
    if (!steps.length) return;
    const nextCodes = new Set(next.map((variable) => String(variable?.code ?? '')));
    const removed = new Set(
      previous
        .map((variable) => String(variable?.code ?? ''))
        .filter((code) => code && !nextCodes.has(code)),
    );
    if (!removed.size) return;
    const survivors = pruneStepsForRemovedVariables(steps, removed);
    if (survivors.length === steps.length) return;
    this.applyTransformations(survivors);
  }


  setFilters(filters: D3HierarchyNode[]): void {
    this.selectedFiltersSignal.set(filters);
    this.clearDataExclusionWarnings();
  }

  /** Pathology/data-model change invalidates variables, datasets, and review state. */
  clearSelectionsForDataModelChange(): void {
    this.setVariables([]);
    this.setFilters([]);
    this.setSelectedDatasets([]);
    this.setFilterLogic(null);
  }

  /** Keep y/x roles limited to currently-assignable items (pool + created column). */
  private pruneRolesToAssignable(): void {
    untracked(() => {
      const assignable = new Set(this.algorithmAssignableVariables().map((v) => v.code));
      const y = this.algorithmYSignal();
      const nextY = y.filter((v) => assignable.has(v.code));
      if (nextY.length !== y.length) {
        this.algorithmYSignal.set(nextY);
      }
      const x = this.algorithmXSignal();
      const nextX = x.filter((v) => assignable.has(v.code));
      if (nextX.length !== x.length) {
        this.algorithmXSignal.set(nextX);
      }
    });
  }

  setDataExclusionWarnings(warnings: string[], excludedDatasets: string[] = []): void {
    const sanitized = Array.from(
      new Set((warnings ?? [])
        .map((warning) => String(warning ?? '').trim())
        .filter((warning) => warning.length > 0))
    );
    this.dataExclusionWarningsSignal.set(sanitized);
    this.excludedDatasetsSignal.set(excludedDatasets);
  }

  clearDataExclusionWarnings(): void {
    this.dataExclusionWarningsSignal.set([]);
    this.excludedDatasetsSignal.set([]);
  }

  selectedAlgorithm = signal<AlgorithmConfig | null>(
    this.sessionStorage.getItem<AlgorithmConfig>('selectedAlgorithm') ?? null
  );

  algorithmConfigurations = signal<Record<string, Record<string, any>>>(
    this.sessionStorage.getItem('algorithmConfigurations') || {}
  );
  algorithmPreprocessingConfigurations = signal<Record<string, PreprocessingConfig | null>>(
    this.sessionStorage.getItem('algorithmPreprocessingConfigurations') || {}
  );
  readonly appliedPreprocessingConfig = computed(
    () => this.mergedAppliedPreprocessingConfig()
  );

  /**
   * Singletons from the applied config plus the ordered transformation steps, grouped by name.
   * The ordered list is the source of truth for column creators; the singletons stay put.
   * The request itself emits the ordered list separately via
   * `preprocessingStepsWithTransformations`, so this view is only for the panel's read paths.
   */
  private mergedAppliedPreprocessingConfig(): PreprocessingConfig | null {
    const singletons = this.algorithmPreprocessingConfigurations()[APPLIED_DESCRIPTIVE_PREPROCESSING] ?? {};
    const merged = AnalysisStudioService.withCreatorLists(singletons, this.appliedTransformationsSignal());
    return Object.keys(merged).length ? merged : null;
  }

  /** Name-keyed view of ordered steps: each creator name holds the list of its steps, in order. */
  private static withCreatorLists(
    base: PreprocessingConfig,
    steps: AnalysisPreprocessingStep[],
  ): PreprocessingConfig {
    const merged: PreprocessingConfig = { ...base };
    for (const step of steps) {
      if (!isStoredTransformationName(step.name)) {
        merged[step.name] = step.parameters;
        continue;
      }
      const existing = merged[step.name];
      merged[step.name] = [...(Array.isArray(existing) ? existing : []), step.parameters];
    }
    return merged;
  }

  /**
   * Ordered column-creating steps (categorical, K-means, and PCA), stored under
   * their own session key. The singletons (missing values, outlier, longitudinal) stay in
   * `appliedPreprocessingConfig`. The request emits singletons first, then these in order.
   */
  private appliedTransformationsSignal = signal<TransformationStep[]>(
    this.loadTransformationsFromSession()
  );
  readonly appliedTransformations = this.appliedTransformationsSignal.asReadonly();

  private loadTransformationsFromSession(): TransformationStep[] {
    const stored = this.sessionStorage.getItem<unknown>(APPLIED_TRANSFORMATIONS);
    return Array.isArray(stored)
      ? stored.filter((step): step is TransformationStep =>
          !!step && typeof step === 'object' && isStoredTransformationName(step.name)
        )
      : [];
  }

  /**
   * Latest applied transformation steps, with a stable id when the caller passes one. Used by
   * upsert/remove so the same step keeps its identity across edits.
   */
  private applyTransformations(steps: TransformationStep[]): void {
    const previous = this.appliedTransformationsSignal();
    this.appliedTransformationsSignal.set(steps);
    this.sessionStorage.setItem(APPLIED_TRANSFORMATIONS, steps);
    this.pruneOrphanedCreatedRoles(previous, steps);
    this.pruneRolesToAssignable();
  }

  /**
   * A created column that the outgoing steps wrote and no incoming step writes anymore
   * leaves its y/x role stale. Pool-based pruning cannot catch it: with no live creator,
   * the assignable pool re-includes such role nodes (saved-analysis hydration), so the
   * role would keep itself alive. Drop orphaned created-column roles here; CDE roles
   * are never touched.
   */
  private pruneOrphanedCreatedRoles(
    previous: TransformationStep[],
    steps: TransformationStep[],
  ): void {
    if (!previous.length) return;
    const incoming = new Set(steps.flatMap((step) => stepOutputNames(step)));
    const orphaned = new Set(
      previous.flatMap((step) => stepOutputNames(step)).filter((code) => !incoming.has(code)),
    );
    if (!orphaned.size) return;
    const isOrphan = (node: any): boolean =>
      node?.isCreatedColumn === true && orphaned.has(String(node?.code ?? ''));
    const y = this.algorithmYSignal();
    const nextY = y.filter((node) => !isOrphan(node));
    if (nextY.length !== y.length) this.algorithmYSignal.set(nextY);
    const x = this.algorithmXSignal();
    const nextX = x.filter((node) => !isOrphan(node));
    if (nextX.length !== x.length) this.algorithmXSignal.set(nextX);
  }

  /**
   * Insert or replace a transformation step by id (same id replaces in place; a fresh id appends).
   * Returns false, writing nothing, when the replacement drops a column a later step reads.
   */
  upsertTransformation(step: TransformationStep): boolean {
    if (step.name === RETIRED_STANDARD_SCALER) return false;
    const current = this.appliedTransformationsSignal();
    const index = current.findIndex((existing) => existing.id === step.id);
    const existing = index === -1 ? undefined : current[index];
    if (existing !== undefined && JSON.stringify(existing) === JSON.stringify(step)) return true;
    if (index !== -1 && this.outputsInUse(step.id, stepOutputNames(step)).length) return false;
    // Replace in place to keep request-order/dependency guarantees; append only when new.
    const next = index === -1
      ? [...current, step]
      : current.map((existing, i) => (i === index ? step : existing));
    this.applyTransformations(next);
    return true;
  }

  /** This step's columns that a later step reads and that `nextOutputs` no longer writes. */
  outputsInUse(id: string, nextOutputs: string[]): string[] {
    const step = this.appliedTransformationsSignal().find((candidate) => candidate.id === id);
    if (!step) return [];
    const read = new Set(this.transformationDependents(id).flatMap((dependent) => stepSourceVariables(dependent)));
    const kept = new Set(nextOutputs);
    return stepOutputNames(step).filter((name) => read.has(name) && !kept.has(name));
  }

  /** Whether `/services/specifications/preprocessing` includes this creator (chooser + request gate). */
  hasPreprocessingSpec(name: string): boolean {
    return !!this.preprocessingSpecs()[name];
  }

  /**
   * Whether the preprocessing catalog fetch has completed successfully. Empty specs before
   * that mean "not loaded yet", not "every creator is missing".
   */
  catalogLoaded(): boolean {
    return this.preprocessingCatalogLoaded();
  }

  /** Creator names present in the preprocessing catalog, in CREATOR_NAMES order. */
  availableCreatorNames(): CreatorName[] {
    return [...CREATOR_NAMES].filter((name) => this.hasPreprocessingSpec(name));
  }

  /** Remove a transformation step by id. */
  removeTransformation(id: string): void {
    const remaining = this.appliedTransformationsSignal().filter((step) => step.id !== id);
    if (remaining.length === this.appliedTransformationsSignal().length) return;
    this.applyTransformations(remaining);
  }

  /** Remove every transformation step in one write. */
  clearTransformations(): void {
    if (this.appliedTransformationsSignal().length) this.applyTransformations([]);
  }

  /** Later steps whose sources include this step's output codes. */
  transformationDependents(id: string): TransformationStep[] {
    const step = this.appliedTransformationsSignal().find((candidate) => candidate.id === id);
    if (!step) return [];
    const outputs = new Set(stepOutputNames(step));
    if (!outputs.size) return [];
    const index = this.appliedTransformationsSignal().indexOf(step);
    return this.appliedTransformationsSignal()
      .slice(index + 1)
      .filter((candidate) => stepSourceVariables(candidate).some((code) => outputs.has(code)));
  }

  setAppliedDescriptivePreprocessing(preprocessing: PreprocessingConfig | null): void {
    this.algorithmPreprocessingConfigurations.set({
      ...this.algorithmPreprocessingConfigurations(),
      [APPLIED_DESCRIPTIVE_PREPROCESSING]: this.normalizePreprocessingConfig(preprocessing),
    });
    this.pruneRolesToAssignable();
  }

  getAppliedDescriptivePreprocessing(): PreprocessingConfig | null {
    return this.normalizePreprocessingConfig(this.appliedPreprocessingConfig());
  }

  hasAppliedDescriptivePreprocessing(): boolean {
    const applied = this.algorithmPreprocessingConfigurations()[APPLIED_DESCRIPTIVE_PREPROCESSING];
    return !!applied && Object.keys(applied).length > 0;
  }

  /**
   * Whether the next run for this algorithm carries a missing-value strategy.
   * Same truth source as the run payload: a stored config, otherwise the
   * request-time per-variable drop default (describe/outlier-report send none).
   */
  hasRequestPreprocessingForRun(algorithmName: string): boolean {
    if (algorithmName === AlgorithmNames.DESCRIBE || algorithmName === AlgorithmNames.OUTLIER_REPORT) return true;
    return this.getEffectivePreprocessingSummary(algorithmName) !== 'none';
  }

  async setAlgorithm(algorithm: AlgorithmConfig) {
    const algo = this.backendAlgorithms()[algorithm.name];
    if (!algo) {
      console.error("Algorithm not found:", algorithm.name);
      return;
    }

    const algorithmY = this.algorithmY();
    if (algorithmY.length !== 1) {
      console.warn("Enrichment skipped: need exactly 1 algorithm variable for enums.");
      this.selectedAlgorithm.set(algo);
      this.sessionStorage.setItem('selectedAlgorithm', algo);
      return;
    }

    const selectedY = algorithmY[0];
    let enums = selectedY.enumerations ?? [];

    const enrichedConfig = algo.configSchema.map((field) => {
      if (field.type === 'select' && (!field.options || field.options.length === 0)) {
        return { ...field, options: [...enums] }; // avoid shared reference
      }
      return field;
    });

    const enrichedAlgo = { ...algo, configSchema: enrichedConfig };
    this.selectedAlgorithm.set(enrichedAlgo);
    this.sessionStorage.setItem('selectedAlgorithm', enrichedAlgo);
  }

  loadBackendAlgorithms(): Observable<Record<string, AlgorithmConfig>> {
    return forkJoin({
      inputdata: this.http.get('/services/specifications/inputdata'),
      preprocessing: this.http.get('/services/specifications/preprocessing'),
      algorithms: this.http.get('/services/specifications/algorithms'),
    }).pipe(
      map(({ inputdata, preprocessing, algorithms }) => {
        const supportedPreprocessing = (preprocessing as RawPreprocessingStep[] ?? [])
          .filter((step) => step?.name !== RETIRED_STANDARD_SCALER);
        const mapped = mapSpecificationsToAlgorithmConfigs(
          inputdata as any,
          supportedPreprocessing,
          algorithms as any[],
        );

        this.backendAlgorithms.set(mapped);
        this.refreshSelectedAlgorithmFromCatalog(mapped);
        const specs = supportedPreprocessing.reduce(
          (acc, step) => {
            if (step?.name) acc[step.name] = step;
            return acc;
          },
          {} as Record<string, RawPreprocessingStep>,
        );
        this.preprocessingSpecs.set(specs);
        this.preprocessingCatalogLoaded.set(true);
        return mapped;
      }),
      catchError((error) => {
        console.error('Failed to fetch backend specifications:', error);
        // Leave catalogLoaded false so UI does not treat empty specs as "unavailable"
        // and requestableTransformations still includes incomplete-catalog steps.
        return of({});
      })
    );
  }

  private refreshSelectedAlgorithmFromCatalog(mapped: Record<string, AlgorithmConfig>): void {
    const selected = this.selectedAlgorithm();
    if (!selected) return;
    const fresh = mapped[selected.name];
    if (!fresh) return;

    const refreshed = {
      ...fresh,
      configSchema: selected.configSchema?.length ? selected.configSchema : fresh.configSchema,
    };
    this.selectedAlgorithm.set(refreshed);
    this.sessionStorage.setItem('selectedAlgorithm', refreshed);
  }

  getCrossValidationVariant(baseName: string): string | null {
    return this.crossValidationVariants[baseName] ?? null;
  }

  getCrossValidationBase(name: string): string | null {
    if (this.crossValidationBases[name]) return this.crossValidationBases[name];
    if (name.endsWith('_cv')) {
      return name.slice(0, -3);
    }
    return null;
  }

  isCrossValidationAlgorithm(name: string): boolean {
    return (
      name in this.crossValidationBases ||
      name.endsWith('_cv')
    );
  }

  isCrossValidationOnly(name: string): boolean {
    if (!this.isCrossValidationAlgorithm(name)) return false;
    const base = this.getCrossValidationBase(name);
    return !!base && !this.backendAlgorithms()[base];
  }

  availableGroupedAlgorithms = computed(() => {
    // Explicitly read role signals to establish reactive dependencies.
    this.algorithmY();
    this.algorithmX();

    return Object.values(this.backendAlgorithms())
      .filter(algo => !ALGORITHM_PANEL_EXCLUDED.has(algo.name))
      .filter(algo => {
        if (!this.isCrossValidationAlgorithm(algo.name)) return true;
        const base = this.getCrossValidationBase(algo.name);
        return !base || !this.backendAlgorithms()[base];
      })
      .reduce((acc, algo) => {
        const cat = algo.category || 'Other';
        if (!acc[cat]) acc[cat] = [];
        const availability = this.getAlgorithmAvailability(algo.name);
        acc[cat].push({
          ...algo,
          availability,
          isDisabled: !availability.available,
        });
        return acc;
      }, {} as Record<string, AlgorithmConfig[]>);
  });

  getAlgorithmAvailability(name: string): AlgorithmAvailability {
    const algo = this.backendAlgorithms()[name];
    const emptyAvailability: AlgorithmAvailability = {
      available: false,
      summary: 'Algorithm is not in the backend catalog.',
      details: [],
    };
    if (!algo?.inputdata) return emptyAvailability;

    return this.algorithmRulesService.evaluateAlgorithmAvailability(algo, {
      y: this.algorithmY(),
      x: this.algorithmX(),
    });
  }

  isAlgorithmAvailable(name: string): boolean {
    return this.getAlgorithmAvailability(name).available;
  }

  private buildSharedInputDataPayload(
    algo: AlgorithmConfig,
    filtersPayload: BackendFilter | null,
    datasetsOverride?: string[] | null,
    extraVariableCodes?: string[] | null,
  ): AnalysisInputData {
    const inputdata = algo.inputdata ?? {};
    const datasets = datasetsOverride ?? this.requestDatasets();
    const variables = this.collectSourceVariables(filtersPayload, extraVariableCodes);

    return {
      data_model: this.getActiveDataModelCode(),
      datasets,
      validation_datasets: algo.requires_validation_datasets ? datasets : null,
      filters: (
        Object.prototype.hasOwnProperty.call(inputdata, 'filter') ||
        Object.prototype.hasOwnProperty.call(inputdata, 'filters')
      ) ? filtersPayload : null,
      variables,
    };
  }

  private collectSourceVariables(
    filtersPayload: BackendFilter | null,
    extraCodes: string[] | null = null,
  ): string[] {
    const derived = this.derivedVariableCodes();
    return Array.from(
      new Set(
        [
          // Pool CDEs (including unassigned members used as transformation sources).
          ...this.selectedVariables().map((v) => v.code),
          // Analysis filter fields.
          ...this.collectFilterVariableCodes(filtersPayload),
          // Source CDEs referenced by every requestable transformation step (categorical rules,
          // K-means and PCA sources). Inactive steps do not contribute source CDEs.
          ...this.requestableTransformations().flatMap((step) => stepSourceVariables(step)),
          // Previewed CDEs (histogram inspect happens before add-to-pool).
          ...this.toArray(extraCodes),
        ]
          .map((code) => String(code).trim())
          .filter((code) => code && !derived.has(code)),
      ),
    );
  }

  private preprocessingConfigToSteps(
    config: PreprocessingConfig | null | undefined,
  ): AnalysisPreprocessingStep[] | null {
    if (!config) return null;
    // An array value (e.g. several categorical_column_creator configs) expands to
    // one ordered step per entry; the engine accepts repeated steps with the same name.
    const steps: AnalysisPreprocessingStep[] = [];
    for (const [name, parameters] of Object.entries(config)) {
      if (Array.isArray(parameters)) {
        for (const item of parameters) {
          if (item && typeof item === 'object') {
            steps.push({ name, parameters: item as Record<string, unknown> });
          }
        }
        continue;
      }
      if (parameters && typeof parameters === 'object') {
        steps.push({ name, parameters: parameters as Record<string, unknown> });
      }
    }
    return steps.length ? steps : null;
  }

  private buildAnalysisRequest(
    name: string,
    analysis: AnalysisRequest,
  ): AnalysisCreateRequest {
    const preprocessing = analysis.preprocessing;
    if (preprocessing?.some((step) => step.name === RETIRED_STANDARD_SCALER)) {
      const supported = preprocessing.filter((step) => step.name !== RETIRED_STANDARD_SCALER);
      return { name, analysisRequest: { ...analysis, preprocessing: supported.length ? supported : null } };
    }
    return {
      name,
      analysisRequest: analysis,
    };
  }

  private rolePayload(
    algo: AlgorithmConfig,
    role: 'y' | 'x',
    codes: string[]
  ): string[] | null {
    const req = algo.inputdata?.[role];
    if (!req) return null;
    if (!codes || codes.length === 0) return null;
    return codes;
  }

  private resolveAlgorithmConfig(algorithmName: string): AlgorithmConfig | undefined {
    const algorithms = this.backendAlgorithms();
    const direct = algorithms[algorithmName];
    if (direct) return direct;

    if (algorithmName === AlgorithmNames.HISTOGRAM) {
      return algorithms[AlgorithmNames.HISTOGRAM];
    }

    return undefined;
  }

  /**
   * Cohort filters for one request. `undefined` keeps the stored rules, `null`
   * means "run with no rules" (the step-0 source snapshot), and a filter object
   * replaces the store without touching it — the Cohort Filtering preview.
   */
  private resolveFilterPayload(filterOverride?: BackendFilter | null): BackendFilter | null {
    const logic = filterOverride === undefined ? this._filterLogic() : filterOverride;
    // The editor coerces values on save, but logic hydrated from a stored analysis or an
    // older session can still carry strings; the run boundary coerces against the columns
    // the backend holds (idempotent for already-coerced values).
    return coerceFilterLogicValues(logic, this.catalogVariableByCode());
  }

  buildRequestBody(
    algorithmName: string | null = null,
    yVariables: string[] | null = null,
    xVariables: string[] | null = null,
    effectiveAlgorithmName: string | null = null,
    customName: string | null = null,
    bins: number | null = null,
    preprocessingOverride?: PreprocessingConfig | null,
    filterOverride?: BackendFilter | null
  ): any {
    let algoConfig: AlgorithmConfig | undefined;

    if (algorithmName) {
      algoConfig = this.resolveAlgorithmConfig(algorithmName);
    } else {
      algoConfig = this.selectedAlgorithm() ?? undefined;
    }

    if (!algoConfig) {
      throw new Error('No algorithm config found for ' + algorithmName);
    }

    const requestAlgorithmName = effectiveAlgorithmName ?? algoConfig.name;
    const expName = customName ?? `analysis_${requestAlgorithmName.replace(/\s+/g, '_')}`;

    // unified signals
    const variables = yVariables?.length
      ? yVariables
      : this.algorithmY().map((v) => v.code);

    const covariates =
      xVariables ?? this.algorithmX().map((c) => c.code);

    const allConfigs = this.algorithmConfigurations();
    let config = { ...(allConfigs[algoConfig.name ?? ''] || {}) };
    const isCvRequest = this.isCrossValidationAlgorithm(requestAlgorithmName);
    if (isCvRequest && config['n_splits'] === undefined) {
      config['n_splits'] = 5;
    }
    if (!isCvRequest && config['n_splits'] !== undefined) {
      delete config['n_splits'];
    }
    config = this.normalizeParameterConfig(algoConfig, config);


    // filters logic - a `null` filterOverride is the step-0 source snapshot,
    // which previews the selection with no cohort filter attached.
    const yPayload = this.rolePayload(algoConfig, 'y', variables);
    const xPayload = this.rolePayload(algoConfig, 'x', covariates);
    const filtersPayload = this.requestFilters(filterOverride);

    // special case for histogram (transient preview)
    if (algorithmName === AlgorithmNames.HISTOGRAM) {
      const histogramY = yVariables?.length ? yVariables : null;
      // Grouping is optional x. Do not fall back to algorithm-panel covariates, and
      // do not add a missing-value drop for x: that would drop rows from the overall
      // total. Exaflow requires the missing_values_handler step, not a strategy per x.
      const histogramX = xVariables?.length ? xVariables : null;
      const histogramPreprocessing = this.resolveHistogramPreprocessing(
        requestAlgorithmName,
        histogramY,
        preprocessingOverride
      );
      const extraCodes = [...(histogramY ?? []), ...(histogramX ?? [])];
      const inputdata = this.buildSharedInputDataPayload(
        algoConfig,
        filtersPayload,
        this.selectedDatasetsSignal(),
        extraCodes,
      );
      return this.buildAnalysisRequest(
        expName,
        {
          inputdata,
          preprocessing: this.preprocessingConfigToSteps(histogramPreprocessing),
          algorithm: {
            name: requestAlgorithmName,
            y: histogramY,
            x: histogramX,
            parameters: {
              histogram_type: HistogramBinningType.WILKINSON,
              ...(bins ? { bins } : {}),
            },
          },
        },
      );
    }
    // Singletons first (missing values, outlier, longitudinal), then the ordered column-creating
    // transformations. Every K-means/PCA source that is not an earlier output gets a drop strategy
    // and goes into inputdata.variables; created columns never do.
    const singletons = this.resolveSingletonsPreprocessing(
      requestAlgorithmName,
      yPayload,
      xPayload,
      this.appliedPreprocessingConfig()
    );
    return this.buildAnalysisRequest(
      expName,
      {
        inputdata: this.buildSharedInputDataPayload(
          algoConfig,
          filtersPayload,
          undefined,
          this.transformationSourceCodesForInput(),
        ),
        preprocessing: this.preprocessingStepsWithTransformations(singletons),
        algorithm: {
          name: requestAlgorithmName,
          x: xPayload,
          y: yPayload,
          parameters: config,
        },
      },
    );
  }

  /**
   * Request-time singletons for the run: the applied singletons plus the per-variable drop
   * default, with the column-creating transformations stripped out (they are appended in order
   * by `preprocessingStepsWithTransformations`).
   */
  private resolveSingletonsPreprocessing(
    algorithmName: string,
    yPayload: string[] | string | null,
    xPayload: string[] | string | null,
    explicitPreprocessing: unknown = null,
  ): PreprocessingConfig | null {
    return this.singletonsFromConfig(
      this.resolveRequestPreprocessing(algorithmName, yPayload, xPayload, explicitPreprocessing),
    );
  }

  private singletonsFromConfig(config: PreprocessingConfig | null): PreprocessingConfig | null {
    if (!config) return null;
    const singletons: PreprocessingConfig = {};
    for (const [key, value] of Object.entries(config)) {
      if (!isStoredTransformationName(key)) singletons[key] = value;
    }
    return Object.keys(singletons).length ? singletons : null;
  }

  /**
   * Build the request preprocessing steps: the singletons in their stored order, then the ordered
   * column-creating transformations. Row-drop creator sources (K-means, PCA) that are not an
   * earlier output are real CDEs the run reads, so each gains a `drop` strategy in the
   * missing-values step unless an explicit strategy was selected for it on the experiment. This
   * keeps a handler present (non-blank) even when every role is a created column.
   */
  private preprocessingStepsWithTransformations(
    singletons: PreprocessingConfig | null,
  ): AnalysisPreprocessingStep[] | null {
    const steps = this.preprocessingConfigToSteps(singletons) ?? [];
    const outputs = new Set<string>();
    for (const step of this.requestableTransformations()) {
      if (ROW_DROP_CREATOR_NAMES.has(step.name)) {
        const newSources = stepSourceVariables(step).filter((code) => !outputs.has(code));
        if (newSources.length) this.addTransformationDrops(steps, newSources);
      }
      steps.push({ name: step.name, parameters: this.coerceTransformationStepParameters(step.parameters) });
      for (const name of stepOutputNames(step)) outputs.add(name);
    }
    return steps.length ? steps : null;
  }

  /**
   * Creator steps can carry filter trees in their parameters (a categorical creator's
   * `rules` map). Their values follow the same column typing as cohort filters; a step
   * saved before the migration can still carry string codes, so the run boundary coerces
   * them against the catalog columns (idempotent).
   */
  private coerceTransformationStepParameters(parameters: Record<string, unknown>): Record<string, unknown> {
    const rules = parameters['rules'];
    if (!rules || typeof rules !== 'object' || Array.isArray(rules)) return parameters;
    const variableByCode = this.catalogVariableByCode();
    const nextRules: Record<string, unknown> = {};
    for (const [category, filter] of Object.entries(rules as Record<string, unknown>)) {
      nextRules[category] = this.coerceCategoryFilter(filter, variableByCode);
    }
    return { ...parameters, rules: nextRules };
  }

  private coerceCategoryFilter(filter: unknown, variableByCode: ReadonlyMap<string, any>): unknown {
    if (!filter || typeof filter !== 'object') return filter;
    if (Array.isArray((filter as BackendFilter).rules)) {
      return coerceFilterLogicValues(filter as BackendFilter, variableByCode) ?? filter;
    }
    const field = (filter as BackendRule).field;
    if (typeof field === 'string' && field) {
      return coerceBackendRuleValues(filter as BackendRule, variableByCode);
    }
    return filter;
  }

  /**
   * Describe/preview preprocessing that matches a run: singletons first, then ordered creators.
   * Creator keys in `singletons` are stripped so PCA/K-means are not collapsed into a name map.
   */
  buildTransformationDescribePreprocessing(
    singletons: PreprocessingConfig | null = null,
  ): AnalysisPreprocessingStep[] | null {
    return this.preprocessingStepsWithTransformations(this.singletonsFromConfig(singletons));
  }

  /** Add a `drop` strategy for the given codes to the request's missing-values step. */
  private addTransformationDrops(steps: AnalysisPreprocessingStep[], codes: string[]): void {
    // Never emit a handler with blank strategies: exaflow rejects an empty `Strategies` param.
    if (!codes.length) return;
    const missing = steps.find((step) => step.name === MISSING_VALUES_HANDLER);
    if (!missing) {
      steps.unshift({
        name: MISSING_VALUES_HANDLER,
        parameters: { strategies: Object.fromEntries(codes.map((code) => [code, 'drop'])) },
      });
      return;
    }
    const strategies = { ...((missing.parameters['strategies'] as Record<string, unknown>) ?? {}) };
    for (const code of codes) {
      if (strategies[code] === undefined) strategies[code] = 'drop';
    }
    missing.parameters = { ...missing.parameters, strategies };
  }

  /**
   * Source CDEs the K-means and PCA steps read from that are not an earlier output.
   * A missing-values strategy key must exist in `inputdata.variables`.
   * Categorical sources are filter fields handled elsewhere and are intentionally excluded.
   * Created columns (e.g. `pca_pc*`) never appear here.
   */
  transformationSourceCodesForInput(): string[] {
    const outputs = new Set<string>();
    const sources: string[] = [];
    for (const step of this.requestableTransformations()) {
      if (ROW_DROP_CREATOR_NAMES.has(step.name)) {
        for (const code of stepSourceVariables(step)) {
          if (!outputs.has(code) && !sources.includes(code)) sources.push(code);
        }
      }
      for (const name of stepOutputNames(step)) outputs.add(name);
    }
    return sources;
  }

  private normalizeParameterConfig(
    algoConfig: AlgorithmConfig,
    config: Record<string, any>
  ): Record<string, any> {
    const normalized = { ...config };
    const numericKeys = new Set(
      (algoConfig.configSchema ?? [])
        .filter((field: any) => field?.type === 'number')
        .map((field: any) => String(field.key))
    );

    numericKeys.forEach((key) => {
      const value = normalized[key];
      if (typeof value !== 'string') return;
      const trimmed = value.trim();
      if (!trimmed) return;
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) normalized[key] = parsed;
    });

    (algoConfig.configSchema ?? []).forEach((field: any) => {
      if (field?.type !== 'select' && field?.type !== 'multi-select') return;
      const key = String(field.key);
      if (!(key in normalized)) return;
      normalized[key] = serializeAlgorithmParameterValue(normalized[key], field);
    });

    if (normalized['positive_class'] !== undefined && normalized['positive_class'] !== null && normalized['positive_class'] !== '') {
      normalized['positive_class'] = serializeAlgorithmParameterValue(normalized['positive_class'], {
        key: 'positive_class',
        type: 'select',
      });
    }

    if (normalized['event_var'] !== undefined && normalized['event_var'] !== null && normalized['event_var'] !== '') {
      normalized['event_var'] = serializeAlgorithmParameterValue(normalized['event_var'], {
        key: 'event_var',
        type: 'select',
      });
    }

    return omitEmptyOptionalParameters(
      normalized,
      algoConfig.configSchema ?? []
    ) as Record<string, any>;
  }

  private resolveHistogramPreprocessing(
    algorithmName: string,
    histogramY: string[] | null,
    preprocessingOverride: PreprocessingConfig | null | undefined
  ): PreprocessingConfig | null {
    if (preprocessingOverride === undefined) {
      return this.resolveRequestPreprocessing(algorithmName, histogramY, null, null);
    }
    if (preprocessingOverride === null) {
      return null;
    }

    const normalized = this.normalizePreprocessingConfig(preprocessingOverride);
    if (!normalized) {
      return this.resolveRequestPreprocessing(algorithmName, histogramY, null, null);
    }
    if (!histogramY?.length) {
      return normalized;
    }

    return (
      this.filterPreprocessingConfigForVariables(normalized, histogramY)
      ?? this.resolveRequestPreprocessing(algorithmName, histogramY, null, null)
    );
  }

  private resolveRequestPreprocessing(
    algorithmName: string,
    yPayload: string[] | string | null,
    xPayload: string[] | string | null,
    explicitPreprocessing: unknown = null
  ): PreprocessingConfig | null {
    if (
      algorithmName === AlgorithmNames.DESCRIBE ||
      algorithmName === AlgorithmNames.OUTLIER_REPORT
    ) {
      return null;
    }

    // Created columns are not CDEs: Exaflow rejects missing-value strategies for them.
    const derived = this.derivedVariableCodes();
    const variables = Array.from(
      new Set(
        [...this.toArray(yPayload), ...this.toArray(xPayload)]
          .map((code) => String(code).trim())
          .filter((code) => code && !derived.has(code))
      )
    );
    // Exaflow rejects a missing-values handler whose strategies are blank, so the
    // drop default exists only when at least one CDE variable is actually in the roles.
    const dropDefault: PreprocessingConfig | null = variables.length
      ? {
          [MISSING_VALUES_HANDLER]: {
            strategies: Object.fromEntries(variables.map((code) => [code, 'drop'])),
          },
        }
      : null;

    const explicit = this.normalizePreprocessingConfig(explicitPreprocessing);
    if (explicit) {
      // A config holding only created-column steps has no missing-value step, and
      // algorithms such as logistic_regression require one. Keep the drop default, run first.
      if (explicit[MISSING_VALUES_HANDLER]) return explicit;
      return dropDefault ? { ...dropDefault, ...explicit } : explicit;
    }

    return dropDefault;
  }

  private normalizePreprocessingConfig(value: unknown): PreprocessingConfig | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return Object.keys(value as PreprocessingConfig).length > 0 ? { ...(value as PreprocessingConfig) } : null;
  }

  /** Keep only preprocessing entries for variables present in the algorithm input (y/x). */
  private filterPreprocessingConfigForVariables(
    preprocessing: PreprocessingConfig,
    variableCodes: string[]
  ): PreprocessingConfig | null {
    const allowed = new Set(
      variableCodes.map((code) => String(code).trim()).filter((code) => code.length > 0)
    );
    if (!allowed.size) return null;

    const filtered: PreprocessingConfig = {};

    const missing = preprocessing[MISSING_VALUES_HANDLER];
    if (missing && typeof missing === 'object' && !Array.isArray(missing)) {
      const next = this.filterPreprocessingStepRecordMaps(
        missing as Record<string, unknown>,
        allowed,
        ['strategies', 'fill_values']
      );
      if (next) filtered[MISSING_VALUES_HANDLER] = next;
    }

    const outlier = preprocessing[OUTLIER_WINSORIZER];
    if (outlier && typeof outlier === 'object' && !Array.isArray(outlier)) {
      const next = this.filterPreprocessingStepRecordMaps(
        outlier as Record<string, unknown>,
        allowed,
        ['strategies', 'tails', 'folds']
      );
      if (next) filtered[OUTLIER_WINSORIZER] = next;
    }

    const longitudinal = preprocessing['longitudinal_transformer'];
    if (longitudinal && typeof longitudinal === 'object' && !Array.isArray(longitudinal)) {
      const longitudinalRecord = longitudinal as Record<string, unknown>;
      const strategies = longitudinalRecord['strategies'];
      if (strategies && typeof strategies === 'object' && !Array.isArray(strategies)) {
        const filteredStrategies = Object.fromEntries(
          Object.entries(strategies as Record<string, unknown>).filter(([code]) => allowed.has(code))
        );
        if (Object.keys(filteredStrategies).length) {
          filtered['longitudinal_transformer'] = {
            ...(longitudinalRecord['visit1'] !== undefined ? { visit1: longitudinalRecord['visit1'] } : {}),
            ...(longitudinalRecord['visit2'] !== undefined ? { visit2: longitudinalRecord['visit2'] } : {}),
            strategies: filteredStrategies,
          };
        }
      }
    }

    return Object.keys(filtered).length > 0 ? filtered : null;
  }

  private filterPreprocessingStepRecordMaps(
    step: Record<string, unknown>,
    allowed: Set<string>,
    perVariableKeys: string[]
  ): Record<string, unknown> | null {
    const next: Record<string, unknown> = {};
    let hasContent = false;

    Object.entries(step).forEach(([key, value]) => {
      if (perVariableKeys.includes(key) && value && typeof value === 'object' && !Array.isArray(value)) {
        const filteredMap = Object.fromEntries(
          Object.entries(value as Record<string, unknown>).filter(([code]) => allowed.has(code))
        );
        if (Object.keys(filteredMap).length > 0) {
          next[key] = filteredMap;
          hasContent = true;
        }
        return;
      }
      next[key] = value;
      hasContent = true;
    });

    return hasContent ? next : null;
  }

  /**
   * Effective preprocessing of a run for `algorithmName` as labelled rows — the same truth
   * source as the request payload, including the defaults Exaflow applies anyway.
   */
  getEffectivePreprocessingEntries(
    algorithmName: string | null | undefined,
    labelMap: Record<string, string> = {},
    enumMaps: EnumMaps = {}
  ): RunSetupSummaryRow[] {
    if (!algorithmName) return [];
    const poolCodes = this.selectedVariables().map((variable) => variable.code);
    const steps = this.preprocessingStepsWithTransformations(
      this.resolveSingletonsPreprocessing(algorithmName, poolCodes, [], this.appliedPreprocessingConfig()),
    );
    return this.formatPreprocessingEntries(
      AnalysisStudioService.withCreatorLists({}, steps ?? []),
      labelMap,
      enumMaps,
    );
  }

  getEffectivePreprocessingSummary(algorithmName: string | null | undefined): string {
    return this.summarizePreprocessingEntries(this.getEffectivePreprocessingEntries(algorithmName));
  }

  formatPreprocessingConfig(
    preprocessing: unknown,
    labelMap: Record<string, string> = {},
    enumMaps: EnumMaps = {}
  ): string {
    return this.summarizePreprocessingEntries(this.formatPreprocessingEntries(preprocessing, labelMap, enumMaps));
  }

  /** `Label: value` rows as the multi-line summary text, or 'none' when nothing was set. */
  private summarizePreprocessingEntries(entries: RunSetupSummaryRow[]): string {
    return entries.length
      ? entries.map((entry) => `${entry.label}: ${entry.value}`).join('\n')
      : 'none';
  }

  /** `enumMaps` labels the category values in created-column rules; codes show without it. */
  formatPreprocessingEntries(
    preprocessing: unknown,
    labelMap: Record<string, string> = {},
    enumMaps: EnumMaps = {}
  ): RunSetupSummaryRow[] {
    return this.summarizePreprocessingConfig(this.normalizePreprocessingConfig(preprocessing), labelMap, enumMaps);
  }

  private summarizePreprocessingConfig(
    preprocessing: PreprocessingConfig | null,
    labelMap: Record<string, string> = {},
    enumMaps: EnumMaps = {}
  ): RunSetupSummaryRow[] {
    if (!preprocessing) return [];

    const entries: RunSetupSummaryRow[] = [];
    const missingValues = preprocessing[MISSING_VALUES_HANDLER] as { strategies?: Record<string, unknown> } | undefined;
    const strategies = missingValues?.strategies ?? {};
    const strategyEntries = Object.entries(strategies);
    if (strategyEntries.length) {
      const labels = strategyEntries.map(([code, strategy]) =>
        `${this.preprocessingVariableLabel(code, labelMap)}: ${this.humanizePreprocessingValue(String(strategy))}`
      );
      entries.push({ label: 'Missing values', value: labels.join(', '), lines: labels });
    }

    const outlier = preprocessing[OUTLIER_WINSORIZER] as {
      strategies?: Record<string, unknown>;
      tails?: Record<string, unknown>;
      folds?: Record<string, unknown>;
    } | undefined;
    const outlierStrategies = outlier?.strategies ?? {};
    const outlierEntries = Object.entries(outlierStrategies);
    if (outlierEntries.length) {
      const labels = outlierEntries.map(([code, strategy]) => {
        const tail = String(outlier?.tails?.[code] ?? 'both');
        const fold = outlier?.folds?.[code];
        const foldText = fold === undefined || fold === null || fold === '' ? 'fold unavailable' : `fold ${fold}`;
        return `${this.preprocessingVariableLabel(code, labelMap)}: ${outlierStrategyLabel(String(strategy))}, ${outlierTailLabel(tail)} ${tail === 'both' ? 'tails' : 'tail'}, ${foldText}`;
      });
      entries.push({ label: 'Outlier winsorizer', value: labels.join('; '), lines: labels });
    }

    const longitudinal = preprocessing['longitudinal_transformer'] as Record<string, unknown> | undefined;
    if (longitudinal) {
      const visit1 = longitudinal['visit1'];
      const visit2 = longitudinal['visit2'];
      const visitLabel = visit1 && visit2 ? ` (${visit1} to ${visit2})` : '';
      const longitudinalStrategies = longitudinal['strategies'] as Record<string, unknown> | undefined;
      const strategyEntries = Object.entries(longitudinalStrategies ?? {});
      const strategySummary = strategyEntries.length
        ? strategyEntries.map(
          ([code, strategy]) =>
            `${this.preprocessingVariableLabel(code, labelMap)}: ${this.humanizeLongitudinalStrategy(String(strategy))}`
        )
          .join(', ')
        : 'configured';
      entries.push({ label: 'Longitudinal transformation', value: `${strategySummary}${visitLabel}` });
    }

    const knownKeys = new Set([MISSING_VALUES_HANDLER, OUTLIER_WINSORIZER, 'longitudinal_transformer']);
    Object.keys(preprocessing)
      .filter((key) => !knownKeys.has(key))
      .forEach((key) => {
        const creators = (Array.isArray(preprocessing[key]) ? preprocessing[key] : [preprocessing[key]]) as
          Array<Record<string, unknown> | undefined>;
        const label = (codes: string[]) => codes.map((code) => this.preprocessingVariableLabel(code, labelMap));
        if (key === KMEANS_CLUSTER_CREATOR) {
          for (const creator of creators) {
            const names = creator?.['new_column_names'];
            const code = Array.isArray(names) ? String(names[0] ?? '').trim() : '';
            const variables = label(kmeansCreatorVariables(creator));
            const lines = [code || 'configured'];
            if (variables.length) lines.push(`Clustered on ${variables.join(', ')}`);
            entries.push({ label: 'K-means cluster column', value: lines.join('; '), lines });
          }
          return;
        }
        if (key === 'pca_column_creator') {
          for (const creator of creators) {
            const step = { id: '', name: key, parameters: creator ?? {} } as TransformationStep;
            const components = creator?.['selected_components'];
            const lines = [stepOutputNames(step).join(', ') || 'configured'];
            const from = label(stepSourceVariables(step));
            if (Array.isArray(components) && components.length) {
              lines.push(`Components ${components.join(', ')}${from.length ? ` from ${from.join(', ')}` : ''}`);
            }
            entries.push({ label: 'PCA component columns', value: lines.join('; '), lines });
          }
          return;
        }
        if (key === 'categorical_column_creator') {
          const lines = this.categoricalCreatorLines(preprocessing[key], labelMap, enumMaps);
          entries.push({ label: 'Nominal column', value: lines.join('; ') || 'configured', lines });
          return;
        }
        entries.push({ label: key.replace(/_/g, ' '), value: 'configured' });
      });

    return entries;
  }

  private categoricalCreatorLines(value: unknown, labelMap: Record<string, string>, enumMaps: EnumMaps): string[] {
    const creators = Array.isArray(value) ? value : [value];
    return creators.flatMap((creator) => {
      if (!creator || typeof creator !== 'object') return [];
      const config = creator as {
        code?: unknown;
        new_column_names?: unknown;
        rules?: Record<string, BackendFilter>;
        default_enumeration?: unknown;
      };
      const lines: string[] = [];
      const code = Array.isArray(config.new_column_names) ? String(config.new_column_names[0] ?? '').trim() : '';
      if (code) lines.push(this.preprocessingVariableLabel(code, labelMap));
      for (const [category, filter] of Object.entries(config.rules ?? {})) {
        const expression = formatFilterExpression(filter, { labelMap, enumMaps });
        lines.push(expression ? `${category}: ${expression}` : category);
      }
      const fallback = String(config.default_enumeration ?? '').trim();
      if (fallback) lines.push(`else ${fallback}`);
      return lines;
    });
  }

  private preprocessingVariableLabel(code: string, labelMap: Record<string, string>): string {
    return labelMap[code] ?? code;
  }

  private humanizePreprocessingValue(value: string): string {
    switch (value) {
      case 'drop':
        return 'remove rows';
      case 'mean':
        return 'mean imputation';
      case 'median':
        return 'median imputation';
      case 'constant':
        return 'constant value';
      default:
        return value.replace(/_/g, ' ');
    }
  }

  private humanizeLongitudinalStrategy(value: string): string {
    switch (value) {
      case 'diff':
        return 'difference between visits';
      case 'first':
        return 'use first visit';
      case 'second':
        return 'use second visit';
      default:
        return value.replace(/_/g, ' ');
    }
  }

  loadAllDataModels(): Observable<any[]> {
    if (this.dataModelsLoaded) {
      return of(this.dataModels);
    }

    if (!this.dataModelsRequest$) {
      this.dataModelsRequest$ = this.http.get<any[]>(this.apiUrl).pipe(
        map((models) => this.normalizeCatalogModels(models)),
        tap((models) => {
          this.pathologyAccessWarningSignal.set(null);
          this.dataModels = models;
          this.dataModelsLoaded = true;
        }),
        catchError((err) => {
          const warning = this.resolvePathologyAccessWarning(err);
          if (warning) {
            this.pathologyAccessWarningSignal.set(warning);
            this.clearLoadedDataModelState();
            return of([]);
          }

          this.pathologyAccessWarningSignal.set(null);
          console.error('Error fetching data models:', err);
          this.errorService.setError('Failed to load data models. Please try again.');
          return of([]);
        }),
        finalize(() => {
          this.dataModelsRequest$ = null;
        }),
        shareReplay({ bufferSize: 1, refCount: false })
      );
    }

    return this.dataModelsRequest$;
  }

  /**
   * The catalog boundary for CDE metadata: converts retired type names and string/number codes to
   * the current shape and tells the user once when the metadata does not follow the CDE contract.
   */
  private normalizeCatalogModels(models: any[]): any[] {
    if (!Array.isArray(models)) return [];
    const issues: CdeMetadataIssue[] = [];
    const normalized = models.map((model) => {
      const result = normalizeDataModelCdes(model);
      issues.push(...result.issues);
      return result.model;
    });
    this.cdeMetadataIssuesSignal.set(issues);
    if (issues.length > 0) {
      console.warn('Data model metadata does not follow the CDE contract:', issues);
      this.errorService.setError(summarizeCdeMetadataIssues(issues));
    }
    return normalized;
  }

  private clearLoadedDataModelState(): void {
    this.dataModels = [];
    this.dataModelsLoaded = false;
    this.crossSectionalModels.set([]);
    this.longitudinalModels.set([]);
    this.availableDatasets.set([]);
    this.selectedDataModel.set(null);
    this.selectedDatasetsSignal.set([]);
    // Through setVariables so the transformation cascade runs: steps sourced from
    // the cleared pool must not survive into a later session with access restored.
    this.setVariables([]);
    this.algorithmYSignal.set([]);
    this.algorithmXSignal.set([]);
    this.selectedFiltersSignal.set([]);
    this.selectedAlgorithm.set(null);
  }

  private resolvePathologyAccessWarning(err: any): PathologyAccessWarning | null {
    const status = Number(err?.status ?? 0);

    if (status === 404) {
      return {
        kind: 'no-pathologies',
        title: 'No Pathologies Available',
        message: 'This federation does not currently expose any pathologies to the platform.',
      };
    }

    if (status === 403) {
      return {
        kind: 'no-access',
        title: 'No Access to Federation Pathologies',
        message: 'You do not have access to any of the pathologies available in this federation.',
      };
    }

    return null;
  }

  getAllDataModels(): Observable<any[]> {
    return this.loadAllDataModels();
  }

  convertToD3Hierarchy(data: DataModel): {
    hierarchy: D3HierarchyNode;
    allVariables: D3HierarchyNode[];
    allDatasets: any[];
  } {
    const convertVariables = (vars: Variable[] = []): D3HierarchyNode[] =>
      vars.map((v) => ({
        label: v.label,
        code: v.code ?? '',
        value: 1,
        type: v.type ?? 'unknown',
        description: v.description ?? '',
        enumerations: v.enumerations ?? [],
        methodology: v.methodology,
        units: v.units,
        minValue: v.minValue,
        maxValue: v.maxValue,
      }));

    const convertGroups = (groups: Group[] = []): D3HierarchyNode[] =>
      groups.map((g) => ({
        label: g.label,
        code: g.code ?? '',
        children: [
          ...convertVariables(g.variables ?? []),
          ...convertGroups(g.groups ?? []),
        ],
      }));

    const extractFlat = (node: any, list: D3HierarchyNode[] = []): D3HierarchyNode[] => {
      if (node.children) node.children.forEach((child: any) => extractFlat(child, list));
      else if (node.label) list.push(node);
      return list;
    };

    const hierarchy: D3HierarchyNode = {
      label: data.label,
      code: data.code ?? '',
      children: [
        ...convertVariables(data.variables ?? []),
        ...convertGroups(data.groups ?? []),
      ],
    };

    const allVariables = extractFlat(hierarchy);

    const datasetSource: any = (data as any).datasets;
    let allDatasets: any[] = [];
    if (Array.isArray(datasetSource)) {
      allDatasets = datasetSource;
    } else if (datasetSource && typeof datasetSource === 'object') {
      if (Array.isArray(datasetSource.enumerations)) {
        allDatasets = datasetSource.enumerations;
      } else if (Array.isArray(datasetSource.values)) {
        allDatasets = datasetSource.values;
      } else if (Array.isArray(datasetSource.items)) {
        allDatasets = datasetSource.items;
      }
    }

    return {
      hierarchy,
      allVariables,
      allDatasets,
    };
  }

  private isTransientAlgorithm(name: string): boolean {
    return (
      name === AlgorithmNames.HISTOGRAM ||
      name === AlgorithmNames.DESCRIBE ||
      name === AlgorithmNames.OUTLIER_REPORT
    );
  }

  private normalizeResponse(algoName: string, resp: any): any {
    if (this.isTransientAlgorithm(algoName) && resp && !resp.result) {
      return { result: resp };
    }
    return resp;
  }

  private normalizeTransientResponse(resp: any): any {
    if (!resp) return null;
    if (resp.result !== undefined || resp.status !== undefined) return resp;
    return { result: resp };
  }

  private submitPreviewRequest(requestBody: any, cacheHandler?: (result: any) => void): Observable<any> {
    return this.http.post<any>(this.previewUrl, requestBody).pipe(
      tap((resp) => {
        if (cacheHandler && resp) cacheHandler(resp);
      }),
      catchError(() => {
        this.errorService.setError('Quick preview failed. Please retry.');
        return of(null);
      })
    );
  }

  //Runs preview algorithm calls.
  //Used for fetching quick results like histograms or descriptive stats.
  getAlgorithmResults(
    algorithmName: string,
    nodeCodes: string[] | null = null,
    bins: number | null = null,
    preprocessingOverride?: PreprocessingConfig | null,
    filterOverride?: BackendFilter | null,
    groupingCodes: string[] | null = null
  ): Observable<any> {
    if (algorithmName === AlgorithmNames.HISTOGRAM) {
      const requestBody = this.buildRequestBody(
        algorithmName,
        nodeCodes,
        groupingCodes?.length ? groupingCodes : null,
        null,
        null,
        bins,
        preprocessingOverride,
        filterOverride
      );
      return this.submitPreviewRequest(requestBody).pipe(
        map(resp => this.normalizeResponse(algorithmName, resp))
      );
    }

    // other algorithms: ignore nodeCodes
    const requestBody = this.buildRequestBody(algorithmName);
    return this.submitPreviewRequest(requestBody);
  }

  /**
   * Outcome codes for a describe run: Exaflow rejects free-text CDEs (categorical without
   * enumerations) as inputs, so they never count towards `y`.
   */
  private descriptiveOutcomeCodes(variableCodes: string[]): string[] {
    const freeText = new Set(this.selectedVariables().filter(isFreeTextCde).map((v) => v.code));
    return variableCodes.filter((code) => !freeText.has(code));
  }

  private buildDescriptiveRequestBody(
    variableCodes: string[],
    preprocessing: PreprocessingConfig | AnalysisPreprocessingStep[] | null = null,
    sourceVariableCodes: string[] | null = null,
    filterOverride?: BackendFilter | null
  ): AnalysisCreateRequest {
    // A `null` filterOverride is the step-0 source snapshot: the same describe
    // run with no cohort filter attached, i.e. the data exactly as selected.
    const filtersPayload = this.requestFilters(filterOverride);
    const yCodes = this.descriptiveOutcomeCodes(variableCodes);
    const yPayload = yCodes.length ? yCodes : null;
    // Derived columns (e.g. categorical_column_creator output) belong in algorithm.y
    // only. Source inputdata.variables must be real data-model CDEs.
    const derived = this.derivedVariableCodes();
    const sourceCodes = sourceVariableCodes?.length
      ? Array.from(
          new Set([
            ...sourceVariableCodes
              .map((code) => String(code).trim())
              .filter((code) => !!code && !derived.has(code)),
            ...this.collectFilterVariableCodes(filtersPayload),
          ])
        )
      : this.collectSourceVariables(filtersPayload);
    // Callers that already built ordered steps (transformation preview) pass them through;
    // name-keyed configs stay on the legacy path used by raw/processed summaries.
    const preprocessingSteps = Array.isArray(preprocessing)
      ? preprocessing
      : this.preprocessingConfigToSteps(this.normalizePreprocessingConfig(preprocessing));

    return this.buildAnalysisRequest(
      `analysis_describe_${variableCodes.join('_')}`,
      {
        inputdata: {
          data_model: this.getActiveDataModelCode(),
          datasets: this.selectedDatasetsSignal(),
          validation_datasets: null,
          filters: filtersPayload,
          variables: sourceCodes,
        },
        preprocessing: preprocessingSteps,
        algorithm: {
          name: 'describe',
          y: yPayload,
          x: null,
          parameters: {},
        },
      },
    );
  }

  private buildOutlierReportRequestBody(
    variableCodes: string[],
    parameters: Record<string, unknown>,
    preprocessing: PreprocessingConfig | null = null
  ): AnalysisCreateRequest {
    const filtersPayload = this.requestFilters();
    const selectedYCodes = new Set(this.algorithmY().map((variable) => String(variable?.code ?? '')));
    const selectedXCodes = new Set(this.algorithmX().map((variable) => String(variable?.code ?? '')));
    const y = variableCodes.filter((code) => selectedYCodes.has(code));
    const covariateOnly = variableCodes.filter((code) => selectedXCodes.has(code) && !selectedYCodes.has(code));
    const unassigned = variableCodes.filter((code) => !selectedYCodes.has(code) && !selectedXCodes.has(code));
    const yPayload = y.length ? y : [...covariateOnly, ...unassigned];
    const xPayload = y.length ? covariateOnly : [];

    return this.buildAnalysisRequest(
      `analysis_outlier_report_${variableCodes.join('_')}`,
      {
        inputdata: {
          data_model: this.getActiveDataModelCode(),
          datasets: this.requestDatasets(),
          validation_datasets: null,
          filters: filtersPayload,
          variables: this.collectSourceVariables(filtersPayload),
        },
        preprocessing: this.preprocessingConfigToSteps(this.normalizePreprocessingConfig(preprocessing)),
        algorithm: {
          name: AlgorithmNames.OUTLIER_REPORT,
          y: yPayload?.length ? yPayload : null,
          x: xPayload.length ? xPayload : null,
          parameters,
        },
      },
    );
  }

  loadDescriptiveOverview(
    variableCodes: string[],
    preprocessing: PreprocessingConfig | AnalysisPreprocessingStep[] | null = null,
    sourceVariableCodes: string[] | null = null,
    filterOverride?: BackendFilter | null
  ): Observable<any> {
    // A describe run needs at least one outcome: skip the request when every selected
    // variable is free text instead of sending `y: null` and failing at Exaflow.
    if (!this.descriptiveOutcomeCodes(variableCodes).length) {
      return of(null);
    }
    const requestBody = this.buildDescriptiveRequestBody(
      variableCodes,
      preprocessing,
      sourceVariableCodes,
      filterOverride
    );

    return this.submitPreviewRequest(requestBody).pipe(
      map(resp => this.normalizeResponse("describe", resp)),
      catchError((error) => {
        console.error("Error fetching descriptive overview:", error);
        this.errorService.setError('Failed to load descriptive statistics.');
        return of(null);
      })
    );
  }

  /** Public helper for Transformation stats: collect CDE codes referenced by a filter tree. */
  /** Accepts a rule tree or the bare condition a category rule can hold. */
  filterVariableCodes(logic: BackendFilter | BackendRule | null): string[] {
    return this.collectFilterVariableCodes(logic);
  }

  /** Run the K-means report on the current selection; its reusable_preprocessing is
   *  the creator input. Uses the K-means parameters configured in the Algorithm step,
   *  or the spec defaults when none were set (Exaflow rejects an empty map). */
  loadKMeansReport(
    variableCodes: string[],
    parameters: Record<string, unknown> = {}
  ): Observable<any> | null {
    return this.loadTransientReport('kmeans', variableCodes, parameters);
  }

  /** Run PCA on the current selection without saving an analysis; its
   *  reusable_preprocessing is the pca_column_creator input, as for K-means. */
  loadPcaReport(variableCodes: string[]): Observable<any> | null {
    return this.loadTransientReport('pca', variableCodes, {});
  }

  /** Transient run of a report algorithm (`y` = the chosen variables) for a creator card. */
  private loadTransientReport(
    algorithmName: 'kmeans' | 'pca',
    variableCodes: string[],
    parameters: Record<string, unknown>,
  ): Observable<any> | null {
    try {
      const requestBody = this.buildRequestBody(algorithmName, variableCodes, null);
      const algoConfig = this.resolveAlgorithmConfig(algorithmName);
      if (!algoConfig) {
        throw new Error(`No algorithm config found for ${algorithmName}`);
      }
      const algorithm = requestBody?.analysisRequest?.algorithm ?? {};
      // Add the drops to the run's own ordered steps: regrouping them by name would move a
      // creator ahead of the creator whose column it reads.
      const preprocessing = [...(requestBody?.analysisRequest?.preprocessing ?? [])];
      const codes = [...new Set(
        variableCodes.map((code) => String(code).trim()).filter((code) => code && code !== 'dataset'),
      )];
      this.addTransformationDrops(preprocessing, codes);
      requestBody.analysisRequest = {
        ...requestBody.analysisRequest,
        preprocessing,
        algorithm: {
          ...algorithm,
          y: variableCodes,
          parameters: this.normalizeParameterConfig(algoConfig, {
            ...parameterDefaultsFromSchema(algoConfig.configSchema ?? []),
            ...(algorithm.parameters ?? {}),
            ...parameters,
          }),
        },
      };
      return this.submitPreviewRequest(requestBody).pipe(
        map((resp) => this.normalizeTransientResponse(resp)),
      );
    } catch (error) {
      console.error('%s report is not available:', algorithmName, error);
      return null;
    }
  }

  loadOutlierReportPreview(
    variableCodes: string[],
    parameters: Record<string, unknown>,
    preprocessing: PreprocessingConfig | null = null
  ): Observable<any> {
    const requestBody = this.buildOutlierReportRequestBody(variableCodes, parameters, preprocessing);

    return this.submitPreviewRequest(requestBody).pipe(
      map(resp => this.normalizeTransientResponse(resp)),
      catchError((error) => {
        console.error("Error fetching outlier report preview:", error);
        this.errorService.setError('Failed to load outlier report preview.');
        return of(null);
      })
    );
  }

  /**
   * Runs the selected algorithm for review. The backend keeps a successful result under the
   * returned `uuid`, which `saveRun` persists without running the analysis again.
   */
  runSelectedAlgorithm(
    algorithmNameOverride: string | null = null,
    effectiveAlgorithmName: string | null = null
  ): Observable<any> | null {
    const selectedAlgo = this.selectedAlgorithm();
    if (!selectedAlgo) {
      console.error('No algorithm selected.');
      return null;
    }

    const baseAlgorithmName = algorithmNameOverride ?? selectedAlgo.name;
    const requestAlgorithmName = effectiveAlgorithmName ?? baseAlgorithmName;

    if (baseAlgorithmName === 'describe') {
      const variableCodes = this.selectedVariables().map((v) => v.code);
      if (!variableCodes.length) {
        console.warn('Descriptive stats: no variables selected.');
        return null;
      }
      if (!this.descriptiveOutcomeCodes(variableCodes).length) {
        console.warn('Descriptive stats: only free-text variables selected; describe needs an outcome.');
        return null;
      }
      return this.submitRunRequest(this.buildDescriptiveRequestBody(variableCodes));
    }

    const requestBody = this.buildRequestBody(
      baseAlgorithmName,
      null,
      null,
      requestAlgorithmName
    );

    return this.submitRunRequest(requestBody);
  }

  private submitRunRequest(requestBody: AnalysisCreateRequest): Observable<any> {
    return this.http.post<any>(this.runsUrl, requestBody).pipe(
      map((resp) => this.normalizeTransientResponse(resp))
    );
  }

  /**
   * Saves the run behind the current result under `name`. Only the run id travels: the backend
   * copies the result it kept, so saving is instant and stores exactly what was reviewed.
   */
  saveRun(name: string): void {
    const runId = this.runId();
    if (!runId || !this.runResult()) {
      this.saveError.set('Run the analysis before saving it.');
      return;
    }

    this.saveError.set(null);
    this._isSaving.set(true);
    this.http
      .post<BackendAnalysis>(this.analysisUrl, { runId, name })
      .pipe(finalize(() => this._isSaving.set(false)))
      .subscribe({
        next: (saved) => {
          this.currentAnalysisUUIDSignal.set(saved?.uuid ?? null);
          this.isShared.set(!!saved?.shared);
          this.notifySaveSucceeded();
        },
        error: (err) => {
          this.saveError.set(
            err?.status === 404
              ? 'This result is no longer available to save. Run the analysis again.'
              : 'Failed to save the analysis. Please try again.'
          );
        },
      });
  }


  categorizeDataModels(dataModels: DataModel[]): {
    crossSectional: DataModel[];
    longitudinal: DataModel[];
  } {
    return {
      crossSectional: dataModels.filter((m) => !m.longitudinal),
      longitudinal: dataModels.filter((m) => m.longitudinal)
    };
  }

  updateAnalysisName(uuid: string, newName: string) {
    return this.http.patch(`${this.analysisUrl}/${uuid}`, { name: newName });
  }

  get filterLogic() {
    return this._filterLogic.asReadonly();
  }

  setFilterLogic(logic: BackendFilter | null) {
    this._filterLogic.set(logic);
  }

  private toArray = (v: any): string[] => v == null ? [] : Array.isArray(v) ? v : [v];

  loadAndCategorizeModels(): Observable<any[]> {
    return this.getAllDataModels().pipe(
      tap((models) => {
        const { crossSectional, longitudinal } = this.categorizeDataModels(models);
        this.crossSectionalModels.set(crossSectional);
        this.longitudinalModels.set(longitudinal);
      })
    );
  }

  getDatasetLabelMap(): Record<string, string> {
    const available = this.availableDatasets();
    if (available.length) {
      return Object.fromEntries(available.map((dataset) => [dataset.code, dataset.label]));
    }

    const model = this.selectedDataModel();
    if (!model) return {};

    const { allVariables } = this.convertToD3Hierarchy(model);
    const datasetVariable = allVariables.find(
      (variable: any) => String(variable?.code ?? '').toLowerCase() === 'dataset'
    );
    const map: Record<string, string> = {};
    (datasetVariable?.enumerations ?? []).forEach((dataset: any) => {
      const code = String(dataset?.code ?? '');
      if (!code) return;
      map[code] = String(dataset?.label ?? dataset?.name ?? code);
    });
    return map;
  }

  updateAvailableDatasets(model: DataModel | null): void {
    if (!model) {
      this.availableDatasets.set([]);
      return;
    }
    const { allVariables } = this.convertToD3Hierarchy(model);
    const datasetVariable = allVariables.find(
      (variable: any) => String(variable?.code ?? '').toLowerCase() === 'dataset'
    );
    const datasetEnums = datasetVariable?.enumerations ?? [];
    const datasetSource: any = (model as any).datasets;
    const allowedCodes = new Set<string>(
      Array.isArray(datasetSource)
        ? datasetSource
          .map((item: any) => String(item?.code ?? item ?? ''))
          .filter((code: string) => code)
        : []
    );
    const available = datasetEnums
      .filter((dataset: any) => {
        const code = String(dataset?.code ?? '');
        return allowedCodes.size === 0 || allowedCodes.has(code);
      })
      .map((dataset: any) => ({
        code: String(dataset?.code ?? ''),
        label: String(dataset?.label ?? dataset?.name ?? dataset?.code ?? ''),
      }));
    this.availableDatasets.set(available);
  }

  hydrateFromBackendAnalysis(backendAnalysis: BackendAnalysis): void {
    if (!backendAnalysis?.analysisRequest?.algorithm) {
      console.warn('hydrateFromBackendAnalysis called with invalid analysis:', backendAnalysis);
      return;
    }

    this.isShared.set(!!backendAnalysis.shared);
    this.setEditingExistingAnalysis(true);
    this.currentAnalysisUUIDSignal.set(backendAnalysis.uuid ?? null);

    const analysis = backendAnalysis.analysisRequest;
    const algoName = analysis.algorithm.name;
    const input = analysis.inputdata || {};
    const params = analysis.algorithm.parameters || {};
    const { singletons, transformations } = splitPreprocessingSteps(analysis.preprocessing ?? []);
    const filters = input.filters ?? null;

    // Selected datasets
    this.setSelectedDatasets(this.toArray(input.datasets));

    this.setFilterLogic(filters);

    // The analysis can arrive before the specifications; resolving the algorithm then would find nothing.
    forkJoin([this.loadAllDataModels(), this.catalogLoaded$])
      .pipe(takeUntil(this.destroy$))
      .subscribe(([models]) => {
        if (!models || !models.length) {
          console.warn('No data models available for hydration.');
          return;
        }

        const model = findDataModelByCodeVersion(input.data_model, models);
        if (!model) {
          this.openFreshStudioForMissingDataModel(input.data_model);
          return;
        }

        this.selectedDataModel.set(model);

        const converted = this.convertToD3Hierarchy(model);
        const allVariables = converted.allVariables;

        const yCodes = this.toArray(analysis.algorithm.y);
        const xCodes = this.toArray(analysis.algorithm.x);
        const filterCodes = this.collectFilterVariableCodes(filters);

        const yRealNodes = allVariables
          .filter((v: any) => yCodes.includes(v.code))
          .map((n) => this.enrichVariableNode(n));

        const xRealNodes = allVariables
          .filter((v: any) => xCodes.includes(v.code))
          .map((n) => this.enrichVariableNode(n));

        const filterNodes = allVariables.filter((v: any) =>
          filterCodes.includes(v.code)
        );

        // Saved y/x codes not present in the data model are derived columns
        // (e.g. the transformation output). Represent them as synthetic nodes.
        // They belong only in the role signals and the assignable computed, never
        // in the variables-panel pool (which holds real CDE nodes only).
        const knownCodes = new Set(allVariables.map((v: any) => v.code));
        const yNodes = [...yRealNodes];
        const xNodes = [...xRealNodes];
        yCodes
          .filter((code: string) => !knownCodes.has(code))
          .forEach((code: string) => yNodes.push(this.syntheticDerivedNode(code)));
        xCodes
          .filter((code: string) => !knownCodes.has(code))
          .forEach((code: string) => xNodes.push(this.syntheticDerivedNode(code)));

        // Pool = unique real CDE nodes from saved inputdata.variables plus saved y + x.
        // input.variables may contain derived codes that are absent from the data
        // model (synthetics), so filtering against allVariables excludes them.
        const inputVariables = this.toArray(input.variables || analysis.inputdata?.variables || []);
        const inputRealNodes = allVariables
          .filter((v: any) => inputVariables.includes(v.code))
          .map((n) => this.enrichVariableNode(n));

        this.setVariables(this.uniqueByCode([...inputRealNodes, ...yRealNodes, ...xRealNodes]));
        this.setAlgorithmY(yNodes);
        this.setAlgorithmX(xNodes);
        this.setFilters(filterNodes);

        const algoConfig = this.backendAlgorithms()[algoName];

        if (!algoConfig) {
          console.warn('Algorithm config not found for', algoName);
          return;
        }

        const existingConfigs = this.algorithmConfigurations();
        this.algorithmConfigurations.set({
          ...existingConfigs,
          [algoName]: params,
        });
        this.algorithmPreprocessingConfigurations.set({
          ...this.algorithmPreprocessingConfigurations(),
          [APPLIED_DESCRIPTIVE_PREPROCESSING]: Object.keys(singletons).length ? singletons : null,
        });
        this.applyTransformations(transformations);

        this.setAlgorithm(algoConfig);
      });
  }

  /**
   * The saved pathology is not served to this user any more, so the analysis
   * cannot be rebuilt. Drop the half-loaded edit state and start on the first available pathology.
   */
  private openFreshStudioForMissingDataModel(dataModel: string | undefined): void {
    this.resetStudioState();
    const fallback = this.getDefaultDataModel();
    if (fallback) {
      this.selectedDataModel.set(fallback);
      this.preselectAllDatasetsForModel(fallback);
    }
    const name = String(dataModel ?? '').replace(':', ' ');
    const lost = `You no longer have access to the data this analysis uses${name ? ` (${name})` : ''}.`;
    this.errorService.setError(
      fallback
        ? `${lost} Selected ${fallback.label || fallback.code}, the first available pathology. You can change it from the pathology menu.`
        : `${lost} Select another pathology to continue.`
    );
  }

  onToggleShare(): void {
    const nextShared = !this.isShared();
    const uuid = this.currentAnalysisUUID();

    if (!uuid) {
      console.warn('Cannot toggle share: missing analysis UUID');
      return;
    }

    this.http
      .patch<BackendAnalysis>(`${this.analysisUrl}/${uuid}`, { shared: nextShared })
      .subscribe({
        next: (updated) => this.isShared.set(!!updated.shared),
        error: (err) => console.error('Failed to toggle share', err),
      });
  }


  private enrichVariableNode(node: D3HierarchyNode): any {
    const supported = this.algorithmEnabled(node.type ?? 'unknown');
    return { ...node, supportedAlgos: supported };
  }

  private collectFilterVariableCodes(logic: BackendFilter | BackendRule | null): string[] {
    if (!logic) return [];
    const codes = new Set<string>();

    const walk = (node: any) => {
      if (!node) return;
      if (Array.isArray(node.rules)) {
        node.rules.forEach(walk);
      } else if (node.field || node.id) {
        const c = node.field ?? node.id;
        if (typeof c === 'string') codes.add(c);
      }
    };

    walk(logic);
    return [...codes];
  }

  setEditingExistingAnalysis(isEditing: boolean) {
    this.editingExistingAnalysisSignal.set(isEditing);
  }

  clearCurrentAnalysisUUID(): void {
    this.currentAnalysisUUIDSignal.set(null);
  }

  hasPersistedStudioWork(): boolean {
    return (
      this.selectedVariables().length > 0
      || this.algorithmY().length > 0
      || this.algorithmX().length > 0
      || this.selectedFilters().length > 0
      || !!this.selectedAlgorithm()
      || !!this.currentAnalysisUUID()
      || this.hasAppliedDescriptivePreprocessing()
      || Object.keys(this.algorithmConfigurations()).length > 0
    );
  }

  getDefaultDataModel(): DataModel | null {
    if (this.editingExistingAnalysis()) {
      return null;
    }

    const models = [...this.crossSectionalModels(), ...this.longitudinalModels()];
    return models[0] ?? null;
  }

  preselectAllDatasetsForModel(model: DataModel): void {
    this.updateAvailableDatasets(model);
    const codes = this.availableDatasets().map((dataset) => dataset.code);
    if (codes.length > 0) {
      this.setSelectedDatasets(codes);
      return;
    }

    const fallbackCodes = (model.datasets ?? [])
      .map((item) => String(item))
      .filter((code) => code);
    if (fallbackCodes.length > 0) {
      this.setSelectedDatasets(fallbackCodes);
    }
  }

  resetStudioStateForGuide(): void {
    const defaultModel = this.getDefaultDataModel();
    this.resetStudioState();
    if (defaultModel) {
      this.selectedDataModel.set(defaultModel);
      this.preselectAllDatasetsForModel(defaultModel);
    }
  }

  resetStudioState(): void {
    // basic signals
    this.selectedDatasetsSignal.set([]);
    this.selectedDataModel.set(null);

    this.setVariables([]);
    this.setAlgorithmY([]);
    this.setAlgorithmX([]);
    this.setFilters([]);

    this._filterLogic.set(null);
    this.errorService.clearError();
    this.clearDataExclusionWarnings();

    // algorithm state
    this.selectedAlgorithm.set(null);
    this.algorithmConfigurations.set({});
    this.algorithmPreprocessingConfigurations.set({});
    this.appliedTransformationsSignal.set([]);
    this.lastUsedAlgorithm.set(null);

    // execution step state (results are session-scoped, see hasRunStarted)
    this.runResult.set(null);
    this.runId.set(null);
    this.runError.set(null);
    this.runSetup.set(null);
    this.lastRunSchema.set([]);
    this.hasRunStarted.set(false);
    this.runStatusText.set('Processing analysis...');
    this.saveSucceeded.set(false);

    // meta info
    this.currentAnalysisUUIDSignal.set(null);
    this.setEditingExistingAnalysis(false);

    // share flag for safety
    this.isShared.set(false);
    this.sessionStorage.removeItem('selectedVariables');
    this.sessionStorage.removeItem('algorithmY');
    this.sessionStorage.removeItem('algorithmX');
    this.sessionStorage.removeItem('selectedFilters');
    this.sessionStorage.removeItem('selectedDatasets');
    this.sessionStorage.removeItem('selectedDataModel');
    this.sessionStorage.removeItem('selectedAlgorithm');
    this.sessionStorage.removeItem('algorithmConfigurations');
    this.sessionStorage.removeItem('algorithmPreprocessingConfigurations');
    this.sessionStorage.removeItem(APPLIED_TRANSFORMATIONS);
    this.sessionStorage.removeItem('filterLogic');
    this.sessionStorage.removeItem('lastUsedAlgorithm');

    // cancel any in-flight transient requests
    this.destroy$.next();
  }

  setRunning(isRunning: boolean): void {
    this._isRunning.set(isRunning);
  }


  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }
}
