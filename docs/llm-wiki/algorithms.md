# Algorithms, Visualisations & Exports

## Pipeline
`AlgorithmResultComponent` (`src/app/pages/analysis-studio/algorithm-panel/algorithm-result/algorithm-result.component.ts`) is shared by Studio Execution, Dashboard Detail, and Compare:
1. `mapAlgorithmResultEnums()` (`src/app/core/algorithm-result-enum-mapper.ts`, doc in `algorithm-result-enum-mapper.md`) maps category/variable codes to labels; afterwards, `AlgorithmResultComponent.mappedResult` injects `positive_label` onto binary `tp/fp/fn/tn` `confusion_matrix` when `positive_class` parameter is set.
2. `RegressionResultComponent` (`visualisations/regression/regression-view.ts#buildRegressionView`) — coefficient views for `linear_regression`, `logistic_regression`, `cox_regression_classical`, `cox_regression_stacked`, `lmm`, `glmm_binary`, `glmm_ordinal`.
3. `KeyFiguresComponent` (`visualisations/summary/summary-figures.ts#buildSummaryFigures`) — headline KPIs for CV and hypothesis-test algorithms.
4. `ChartRendererComponent` (`visualisations/charts/chart-builder.service.ts` -> `chart-registry.ts#AlgorithmChartRegistry`).
5. `AutoRendererComponent` (`visualisations/auto-renderer/algorithm-table-registry.ts#getAlgorithmTableBuilder`).

**`coveredTables` invariant**: `AlgorithmResultComponent.coveredTables` combines `tablesShownAsFigures()` + `tablesReplacedByCharts(algorithm, renderedCharts)` (only replaces a table when that exact `byChart` title rendered). `AutoRendererComponent` trims covered tables/columns/rows via `trimTable()` on screen unless `showAllTables` is toggled. Exports always bypass `coveredTables`.

## Registries
- **Catalog mapper** (`src/app/core/algorithm-mappers.ts`):
  - **No alias rewriting**: keyed by exact backend `name` from `/services/specifications/algorithms` (retired `anova`->`anova_twoway`, `histogram_sql`, `logistic_regression_cv_fedaverage` are removed; check stored analyses before changing names).
  - Symbols: `CATEGORY_MAPPING` (9 categories), `buildConfigSchema()`, `sanitizeDocumentation()`, `mapSpecificationsToAlgorithmConfigs()`, `getOutputSchema()`, `prettifyLabel()`.
- **Tables** (`visualisations/auto-renderer/`):
  - `AlgorithmTableRegistry` builders return `TableSpec[]` (`DisplayCell` `{ text, value }` separates rounded screen text from exact unrounded export values extracted by `exportTable()`).
  - `AutoRendererComponent` injects `__labelMap__`, `__enumMaps__`, `__yVar__`, `__xVar__`; formats numbers with thin-space thousands grouping (`result-format.ts#groupThousands`) and typographic minus (`−`), skipping `TEXT_COLUMNS`/`LABEL_COLUMNS`; auto-compacts tables `<= 3` cols, `<= 12` rows, row labels `<= 48` chars.
- **Charts** (`visualisations/charts/`):
  - `ChartBuilderService.getChartsForAlgorithm()` enriches variable codes, keeps PCA `variable_names` from the result's own `variables[]` (never current studio selection), and attaches `describe` dataset labels.
  - Renderers (`visualisations/charts/renderers/`): `buildBoxPlotChart`, `buildConfusionMatrixChart`, `buildGroupedBarChart`, `buildHistogramChart`, `buildKMeansChart`, `buildLogRegConfusionChart`, `buildMatrixChart`, `buildMeanPlotChart`, `buildTTestIntervalChart`, `buildNaiveBayesConfusionChart`, `buildNaiveBayesPriorsChart`, `buildNaiveBayesProfileChart`, `buildPCAHeatmapChart`, `buildRocCurveChart`, `buildSVMChart`.
  - Exploration D3/chart modules: `visualisations/histogram/` (`histogram-chart.ts`, `grouped-category-chart.ts`, `histogram-data.ts#histogramEmptyReason`), `visualisations/bubble-chart/zoomable-circle-packing.ts`, `visualisations/metadata-browser/`.
- Full 31-algorithm map: [Symbols & registry map](ref/symbols.md#algorithm-registry-map).

## Exports
- **`analysisTables(algorithmKey, result)`**: standalone export in `src/app/services/pdf-export.service.ts` calling `getAlgorithmTableBuilder()` directly (bypasses screen `coveredTables`).
- **`CsvExportService`** (`src/app/services/csv-export.service.ts`, `csv-export.service.spec.ts`):
  - Prepends UTF-8 BOM (`\uFEFF`) for Excel and uses RFC 4180 CRLF quoting (`toCsv()`).
  - `exportTableCsv()` / `exportHistogramCsv()` / `exportToCsv()`.
  - `exportAnalysisZip(payload)`: callers (`AlgorithmPanelComponent`, `AnalysisDetailsComponent`) compute `tables: analysisTables(algorithmKey, result)` before calling `exportAnalysisZip()`, which lazy-imports `jszip`, iterates `payload.tables` through `exportTable()` into `tables/01_<slug>.csv`, writes raw unrounded `result.json`, and builds `README.txt` via `core/export.utils.ts#analysisContextRows`.
- **`PdfExportService`** (`src/app/services/pdf-export.service.ts`):
  - Flowing A4 `PdfReport` (jsPDF + `jspdf-autotable` + `core/export.utils.ts#captureCharts` JPEGs), fetches `/assets/mip-logo.png` once (`loadImageData`, aliased `'mip-logo'`), strips `\u202f` narrow no-break spaces unsupported by Helvetica.
  - Entrypoints: `exportAnalysisPdf()` (calls `analysisTables()` + `captureCharts()`), `exportDescriptiveStatisticsPdf()`, `exportHistogramPdf()`.
