# Analysis Studio

Owned by `src/app/pages/analysis-studio/` and `src/app/services/analysis-studio.service.ts`.

## Shell
- `AnalysisStudioComponent` mounts all **4** views simultaneously and hides inactive ones via CSS so editors and in-flight runs survive step changes:
  1. `variables-top` (**Data Exploration**, `VariablesPanelComponent`) — always unlocked.
  2. `statistics-section` (**Data Handling**, `StatisticAnalysisPanelComponent`) — unlocks when `selectedDataModel && selectedDatasets.length > 0 && selectedVariables.length > 0`.
  3. `algorithm-section` (**Algorithm Selection**, `AlgorithmPanelComponent`) — same unlock as Step 2.
  4. `execution-section` (**Execution Results**, `ExecutionPanelComponent`) — unlocks on `hasRunStarted()` (session-scoped).
- **Bridge**: `AnalysisStudioComponent` publishes `activeSection`, `railStatus`, `lockedStepReason`, `lockedStepReasons`, `isRunning` to `AnalysisStudioNavigationService` (consumed by `StudioStepperComponent` and `HeaderComponent`).
- **Hydration & fragments**: `?mode=edit&analysisId=<uuid>` sets `editingExistingAnalysis=true` and calls `hydrateFromBackendAnalysis()`; `?mode=duplicate&analysisId=<uuid>` hydrates then clears UUID and edit flag (legacy `experimentId` accepted). Fragments `#variables-top` (`#studio-top`), `#statistics-section`, `#algorithm-section`, `#execution-section` switch views.
- **Exit**: `onBackToDashboard()` is blocked while `isRunning()`, calls `resetStudioState()` (clears all 12 `sessionStorage` keys), reloads models, and navigates to `/analyses-dashboard`.

## Variables
- `VariablesPanelComponent` coordinates `DataModelSelectorComponent`, `DatasetSelectorComponent`, `SearchBarComponent`, `SelectedVariablesComponent`, `HistogramGraphComponent`, and 3 Metadata Browser modes (`metadataBrowserMode` in `localStorage['metadata_browser_mode']`): `tree` (default, `OntologyTreeBrowserComponent`, supports mixed groups + direct variables), `collapsible` (`CollapsibleTreeBrowserComponent` + `collapsible-tree-renderer.ts`), `bubble` (`BubbleChartComponent` + `zoomable-circle-packing.ts`). All three use `metadata-browser-normalizer.ts` and preserve original `D3HierarchyNode` refs.
- **Availability**: `DataModel.datasetsVariables` drives `unavailableVariables` (`core/variable-availability.utils.ts`). Bulk group add supports `undoBulkAdd()`.
- **Histogram privacy empty state**: `visualisations/histogram/histogram-data.ts#histogramEmptyReason` returns `'masked' | 'empty' | null` (used by `VariablesPanelComponent` and `StatisticAnalysisPanelComponent`). When `splitCode === 'dataset'`, visibility follows `groups` (not pooled `counts`); if `filterVisibleHistogramGroups` dropped all groups (`groups === []`), it reports `'masked'` only when pooled `counts` has at least one `null` or positive (`> 0`) value—all-zero pooled counts report `'empty'`. Tests: `histogram-data.spec.ts`, `variables-panel.component.spec.ts`.

## Filters
- `StatisticAnalysisPanelComponent` `SectionKey`: `'source' | 'raw' | 'setup' | 'filters' | 'processed' | 'transformation'`; `PrepStep`: `'missing' | 'outlier' | 'longitudinal'`. Shared chrome: `shared/station-card/`, `shared/station-action-bar/`. `goToSection()` expands and scrolls with `scroll-margin-top`; outside click collapses open steps.
- **Filter validation contract** (`shared/filter-config-modal/filter-config-modal.component.ts` + `core/filter-logic.utils.ts`):
  - `exportFilterLogic()` runs `validateGroup(rootGroup())`; on error sets `filterError` and returns `null`, otherwise clears `filterError` and formats backend filter JSON (`BackendRule.type` uses `'string'`, not `'nominal'`).
  - `saveFilters()` calls `exportFilterLogic()` and aborts immediately if `filterError()` is set.
  - `StatisticAnalysisPanelComponent.commitTransformationRuleFilters(only?)` walks rule modals in template order, calls `modal.exportFilterLogic()`, and skips (`continue`) any modal with `modal.filterError()` so a broken or partially-typed rule builder never overwrites a stored category filter or blocks sibling cards.
  - Treat stored backend filter trees as untrusted input in edit mode: never coerce unknown operators to `equal`.
- **Singleton preprocessing**: `applyPreprocessing(scope: PrepStep | 'all')` configures missing-values strategies, outlier rules (`core/outlier-rules.ts`), and longitudinal transformer. Summary rail helpers live in `core/summary-rail.utils.ts`.

## Derived
- Ordered list in `AnalysisStudioService.appliedTransformations` (`sessionStorage['__applied_transformations__']`): `categorical_column_creator`, `kmeans_cluster_creator`, `pca_column_creator`, plus legacy recognition of `RETIRED_STANDARD_SCALER = 'standard_scaler'` (`core/transformation-steps.utils.ts`). Emitted **after** singleton steps in `analysisRequest.preprocessing`; never key creators by step name and never revive `pca_with_transformation`.
- **Per-card commit & status** (`StatisticAnalysisPanelComponent`):
  - Valid cards persist as edited; `commitTransformationDraft(draft)` runs `commitTransformationRuleFilters(draft)`, drops untouched empty category rows, and folds `draft.open = false` only when `!draftHasNewWork(draft)`.
  - `draftHasNewWork(draft)` is true when `transformationDraftStatus(draft).label` is `'Not applied'` or `'Duplicate name'`.
  - `transformationDraftStatus(draft)` returns `{ label: 'Duplicate name' | 'Column in use', tone: 'pending' }` (from `draftWriteProblem()` mirroring `upsertTransformation()`), `{ label: 'Applied', tone: 'applied' }` (complete + unique), `{ label: 'Not applied', tone: 'pending' }` (has work), or `{ label: 'Not set', tone: 'default' }`.
- **Store & request safeguards** (`AnalysisStudioService`):
  - `upsertTransformation(step)`: rejects `RETIRED_STANDARD_SCALER`, no-ops if unchanged, returns `false` without writing if `outputsInUse(step.id, stepOutputNames(step))` is non-empty (protecting downstream steps), and replaces existing steps **in place** to preserve dependency order.
  - `requestableTransformations()`: excludes `RETIRED_STANDARD_SCALER`, steps with no `new_column_names`, steps absent from loaded `/services/specifications/preprocessing`, and any later step reading an excluded step's outputs (cascading via `leftOut`). `unavailableCreatedColumnDependencies()` blocks runs if roles or requestable steps reference inert outputs.
  - `transformationSourceCodesForInput()`: collects real source CDEs for `ROW_DROP_CREATOR_NAMES` (`kmeans_cluster_creator`, `pca_column_creator`), excluding categorical filter fields and earlier created outputs.
  - `addTransformationDrops(steps, codes)`: skips empty `codes`; prepends or merges `missing_values_handler` `drop` strategies for unconfigured source codes (never emits blank `strategies`).
  - `pruneStepsForRemovedVariables()` drops creators reading removed variables and downstream dependents; `fitVariablePool()` exposes only numerical variables and earlier-step outputs.
  - Derived metadata (`type`, `stattype`, `enumerations`) comes from `core/preprocessing-outputs.utils.ts#resolvePreprocessingOutputs` (port of Exaflow `resolve_output_metadata`).
- **Transient previews (`/services/analyses/preview`)**: `submitPreviewRequest()` serves `histogram`, `describe`, `outlier_report`, plus both **K-means** (`loadKMeansReport()`) and **PCA** (`loadPcaReport()`) creator reports via `loadTransientReport('kmeans' | 'pca', ...)`, which injects `addTransformationDrops` and spec defaults. Saved-analysis pickers (`KMeansClusterSourceComponent`, `PcaColumnSourceComponent`) read own scope only via `AnalysesDashboardService.listKMeansAnalyses()` / `listPcaAnalyses()`.
- Tests: `analysis-studio.service.spec.ts`, `statistic-analysis-panel.pipeline.spec.ts`, `transformation-steps.utils.spec.ts`, `preprocessing-outputs.utils.spec.ts`, `e2e/analysis-studio.flows.spec.ts`.

## Execution
- `AlgorithmPanelComponent` (`AlgorithmStudioSubstep = 'setup' | 'parameters'`): algorithm picker, CV toggle (`toggleCrossValidation`, `getCrossValidationVariant/Base`), `AlgorithmRoleAssignmentComponent` (y/x slots), `RoleVariablePoolComponent` (includes live derived columns via `algorithmAssignableVariables`), dynamic parameter form (`pages/shared/utils/form-control.factory.ts`, `core/algorithm-parameter.utils.ts#omitEmptyOptionalParameters`), and `onClickRunExp()`.
- **Availability**: `AlgorithmRulesService.evaluateAlgorithmAvailability()` checks counts (`core/algorithm-input-counts.ts#FALLBACK_INPUT_COUNT_BOUNDS`), normalized types (`nominal`/`polynominal`/`ordinal` -> `text`, `integer` -> `int`), `stattypes`, duplicates, and y/x overlap.
- **Run & Save**: `ExecutionPanelComponent` renders skeleton, error, `AlgorithmResultComponent`, and docked `AnalysisSetupSummaryComponent` backed by frozen `AnalysisStudioService.runSetup` (`AnalysisRunSetup`, captured via `captureRunSetup()` so later edits on Step 3 never mutate a completed run's summary).
  - Run sends `POST /services/analyses/runs` (backend keeps result under `runId` for 24h).
  - Save calls `saveRun(name)` -> `POST /services/analyses` `{ runId, name }` (persists kept run without re-running).
  - PDF/ZIP export buttons emit `exportPdf`/`exportZip` back to `AlgorithmPanelComponent`, which owns the parameter form.
