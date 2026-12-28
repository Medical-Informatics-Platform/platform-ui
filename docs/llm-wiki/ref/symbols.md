# Services, Models, `core/` Helpers & Algorithm Registry (Optional Lookup)

## Services
`src/app/services/` (`providedIn: 'root'`):
- `analysis-studio.service.ts` (`AnalysisStudioService`): Studio selections, models/specs, preprocessing & `appliedTransformations`, previews/runs/save, hydration, 12 `sessionStorage` keys.
- `analyses-dashboard.service.ts` (`AnalysesDashboardService`): paginated + capped (`2,500`) list, detail/result, rename, share, optimistic delete, `hydrateAnalyses`, own-scope `listKMeansAnalyses`/`listPcaAnalyses`.
- `studies.service.ts` (`StudiesService`): `/services/studies` PostgreSQL mirror, groups, `pruneAnalysis`.
- `algorithm-rules.service.ts` (`AlgorithmRulesService`): `evaluateAlgorithmAvailability`, `isAlgorithmAvailable`.
- `auth.service.ts` (`AuthService`) + `auth.interceptor.ts` (`withCredentialsInterceptor`): session, login/logout, 401/status-0 re-auth.
- `pdf-export.service.ts` (`PdfExportService`, `analysisTables`) + `csv-export.service.ts` (`CsvExportService`, `toCsv`): PDF/CSV/ZIP exports.
- `runtime-env.service.ts` (`RuntimeEnvService`): `window.__env` parser.
- `analysis-studio-navigation.service.ts` (`AnalysisStudioNavigationService`): stepper/header/studio bridge.
- `analysis-label.service.ts` (`AnalysisLabelService`): cached domain `LabelMap`/`EnumMaps`.
- `terms.service.ts`, `session-storage.service.ts`, `error.service.ts`, `guide-launcher.service.ts`, `guide-onboarding.service.ts`, `notebook-nav.service.ts`.

## Models
`src/app/models/`:
- `backend-algorithms.model.ts`: specs & `AnalysisRequest` / `AnalysisCreateRequest` / `AnalysisPreprocessingStep`.
- `algorithm-definition.model.ts`: `AlgorithmConfig`, `AlgorithmAvailability*`.
- `algorithm-results.model.ts`: typed result interfaces for all algorithms.
- `backend-analysis.model.ts` (`BackendAnalysis`, `BackendAnalysisWithResult`), `analyses-dashboard.model.ts` (`Analysis`), `analysis-run-setup.model.ts` (`AnalysisRunSetup`).
- `backend-study.model.ts` & `study.model.ts`: `Study`, `AnalysisGroup`.
- `data-model.interface.ts` (`DataModel`, `Group`, `Variable`, `D3HierarchyNode`), `filters.model.ts` (`BackendFilter`, `BackendRule`), `user.interface.ts` (`User`).
- In-folder guides: `visualization-guide.md`, `algorithm-visualization-guide.md`.

## Core Helpers
`src/app/core/` (reuse before writing new helpers):
- Algorithms: `constants/algorithm.constants.ts` (`AlgorithmNames`, `VariableTypes`, `AlgorithmRoles`), `algorithm-mappers.ts` (`mapSpecificationsToAlgorithmConfigs`, `getOutputSchema`, `prettifyLabel`), `algorithm-result-enum-mapper.ts` (`mapAlgorithmResultEnums`), `algorithm-input-counts.ts` (`resolveInputMinCount`, `resolveInputMaxCount`, `applyFallbackInputCounts`), `algorithm-parameter.utils.ts` (`serializeAlgorithmParameterValue`, `parameterDefaultsFromSchema`, `omitEmptyOptionalParameters`).
- Preprocessing & transformations: `transformation-steps.utils.ts` (`CREATOR_NAMES`, `RETIRED_STANDARD_SCALER`, `ROW_DROP_CREATOR_NAMES`, `stepSourceVariables`, `stepOutputNames`, `pruneStepsForRemovedVariables`, `splitPreprocessingSteps`, `fitVariablePool`, `fitSelectedCodes`), `preprocessing-outputs.utils.ts` (`resolvePreprocessingOutputs`), `outlier-rules.ts` (`validateOutlierRule`, `serializeOutlierRules`, `hydrateOutlierRules`), `kmeans-cluster-source.utils.ts` (`analysisSourceIsReusable`, `extractReusablePreprocessing`, `canonicalFilterKey`), `pca-column-source.utils.ts` (`extractPcaRecipe`, `buildPcaCreatorParameters`).
- Data/filters/labels/summary: `variable-availability.utils.ts` (`computeUnavailableVariables`), `filter-logic.utils.ts` (`FILTER_OPERATORS`), `filter-display.utils.ts` (`countFilterRules`, `formatFilterExpression`), `describe-result.utils.ts`, `summary-rail.utils.ts`, `data-model.utils.ts` (`findDataModelByCodeVersion`, `buildEnumMapForVariables`), `result-label.utils.ts` (`withLabels`, `enrichPcaResult`, `formulaLine`).
- UI/ops: `export.utils.ts` (`captureCharts`, `analysisContextRows`, `fileSlug`), `share.utils.ts` (`buildAnalysisShareUrl`, `isAnalysisOwner`), `analysis-drag.utils.ts` (`ANALYSIS_DRAG_MIME`), `inflight-writes.ts`, `route-path.utils.ts` (`isRoutePath`), `observe-resize.util.ts` (`observeSize`), `html.utils.ts`, `http-error.utils.ts` (`isNotFoundError`), `keyboard.utils.ts`.

## Algorithm Registry Map
Backend keys in `CATEGORY_MAPPING` (`algorithm-mappers.ts`, 9 categories) × `getOutputSchema` (**S**), `AlgorithmTableRegistry` (**T**), `AlgorithmChartRegistry` (**Chart**), `buildRegressionView` (**R**), `buildSummaryFigures` (**F**), `mapAlgorithmResultEnums` (**E**), `FALLBACK_INPUT_COUNT_BOUNDS` (**Bounds**):

| Key | Category | S | T | Chart builder | R | F | E | Bounds |
|---|---|---|---|---|---|---|---|---|
| `linear_regression` | Regression | Y | Y | — | Y | — | Y | `y<=1` |
| `linear_regression_cv` | Regression | Y | Y | — | — | Y | Y | `y<=1` |
| `logistic_regression` | Regression | Y | Y | — | Y | — | Y | — |
| `logistic_regression_cv` | Regression | Y | Y | `buildLogRegConfusionChart` + `buildRocCurveChart` | — | Y | Y | — |
| `cox_regression_classical` | Regression | — | Y | — | Y | — | Y | `y<=1,x>=2` |
| `cox_regression_stacked` | Regression | — | Y | — | Y | — | Y | `y<=1,x>=2` |
| `lmm` | Mixed Models | Y | Y | — | Y | — | Y | `y<=1,x>=2` |
| `glmm_binary` | Mixed Models | Y | Y | — | Y | — | Y | `y<=1,x>=2` |
| `glmm_ordinal` | Mixed Models | Y | Y | — | Y | — | Y | `y<=1,x>=2` |
| `anova_oneway` | Statistical Tests | Y | Y | `buildMeanPlotChart` | — | Y | Y | — |
| `anova_twoway` | Statistical Tests | Y | Y | — | — | Y | Y | `y<=1,x=2` |
| `ttest_independent` | Statistical Tests | Y | Y | `buildTTestIntervalChart` | — | Y | — | — |
| `ttest_onesample` | Statistical Tests | Y | Y | — | — | Y | — | — |
| `ttest_paired` | Statistical Tests | — | Y | — | — | Y | — | — |
| `chi_squared` | Statistical Tests | Y | Y | — | — | Y | Y | — |
| `fisher_exact` | Statistical Tests | Y | Y | — | — | Y | Y | — |
| `binned_mann_whitney_u_test` | Statistical Tests | Y | Y | — | — | — | — | — |
| `standardized_mean_difference` | Statistical Tests | Y | Y | — | — | Y | Y | — |
| `pearson_correlation` | Correlation | Y | Y | `buildMatrixChart` | — | — | Y | — |
| `naive_bayes_gaussian` | Classification | Y | Y | `buildNaiveBayesPriorsChart` + `buildNaiveBayesProfileChart` | — | — | Y | — |
| `naive_bayes_gaussian_cv` | Classification | Y | Y | `buildNaiveBayesConfusionChart` | — | Y | Y | — |
| `naive_bayes_categorical` | Classification | Y | Y | `buildNaiveBayesPriorsChart` | — | — | Y | — |
| `naive_bayes_categorical_cv` | Classification | Y | Y | `buildNaiveBayesConfusionChart` | — | Y | Y | — |
| `linear_svm` | Classification | Y | Y | `buildSVMChart` | — | — | — | — |
| `kmeans` | Clustering | Y | Y | `buildKMeansChart` | — | — | Y | — |
| `pca` | Dimensionality Reduction | Y | Y | `buildPCAHeatmapChart` | — | — | — | — |
| `describe` | Descriptive Statistics | — | Y | `buildBoxPlotChart` | — | — | — | — |
| `histogram` | Descriptive Statistics | — | Y | `buildHistogramChart` | — | — | Y | — |
| `quartiles` | Descriptive Statistics | Y | Y | — | — | — | — | — |
| `outlier_report` | Descriptive Statistics | Y | Y | — | — | — | Y | — |
| `longitudinal_transformer` | Transformers | — | — | — | — | — | — | — |

*(Note: `getAlgorithmTableBuilder()` performs exact key lookup without falling back to `default`.)*
