import { BubbleChartComponent } from './../visualisations/bubble-chart/bubble-chart.component';
import { ErrorService } from '../../../services/error.service';
import { AnalysisStudioService } from '../../../services/analysis-studio.service';
import { Component, HostListener, signal, inject, WritableSignal, OnDestroy, ElementRef, ViewChild, effect, computed, ChangeDetectionStrategy, ChangeDetectorRef, untracked } from '@angular/core';
import { DataModel } from '../../../models/data-model.interface';
import { DataModelSelectorComponent } from './data-model-selector/data-model-selector.component';
import { DatasetSelectorComponent } from './dataset-selector/dataset-selector.component';
import { SearchBarComponent } from './search-bar/search-bar.component';
import { SelectedVariablesComponent } from './selected-variables/selected-variables.component';
import { HistogramGraphComponent } from './histogram-graph/histogram-graph.component';
import { catchError, EMPTY, map, of, Subject, switchMap, takeUntil } from 'rxjs';
import { PdfExportService } from '../../../services/pdf-export.service';
import { CsvExportService } from '../../../services/csv-export.service';
import { AnalysisStudioGuideStateService } from '../guide/analysis-studio-guide-state.service';
import { AlgorithmNames } from '../../../core/constants/algorithm.constants';
import { OntologyTreeBrowserComponent } from '../visualisations/metadata-browser/ontology-tree-browser/ontology-tree-browser.component';
import { CollapsibleTreeBrowserComponent } from '../visualisations/metadata-browser/collapsible-tree-browser/collapsible-tree-browser.component';
import { MetadataBrowserMode, MetadataSearchResult } from '../visualisations/metadata-browser/metadata-browser.model';
import {
  normalizeMetadataTree,
  selectionFromSearchResult,
} from '../visualisations/metadata-browser/metadata-browser-normalizer';
import { countLeafNodes, isFreeTextCde } from '../../../core/data-model.utils';
import { RuntimeEnvService } from '../../../services/runtime-env.service';
import { isVariableUnavailable, unavailableDatasetsFor } from '../../../core/variable-availability.utils';
import {
  describeClippedNullEdges,
  formatClippedNullEdgesNote,
} from '../visualisations/histogram/histogram-chart';
import {
  DATASET_VARIABLE_CODE,
  HISTOGRAM_SPLIT_NONE,
  HistogramChartData,
  HistogramSplitOption,
  buildHistogramSplitOptions,
  buildStackedHistogramSeries,
  canSplitHistogramNode,
  extractHistogramItems,
  isDatasetSplit,
  isNominalHistogramNode,
} from '../visualisations/histogram/histogram-data';

/** Shown when the selected node groups variables only, so there is nothing to census. */
const GROUP_OF_VARIABLES_ONLY_MESSAGE =
  'Please select one of the variables in the representation on the left to see its histogram in the selected centers.';

/** Adds above this many variables get an Undo; one variable or a small group does not. */
const BULK_ADD_UNDO_THRESHOLD = 20;
/** How long Undo stays offered after a large add. */
const BULK_ADD_UNDO_MS = 10_000;

@Component({
  selector: 'app-variables-panel',
  templateUrl: './variables-panel.component.html',
  styleUrl: './variables-panel.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    BubbleChartComponent,
    OntologyTreeBrowserComponent,
    CollapsibleTreeBrowserComponent,
    HistogramGraphComponent,
    DataModelSelectorComponent,
    DatasetSelectorComponent,
    SearchBarComponent,
    SelectedVariablesComponent,
  ]
})
export class VariablesPanelComponent implements OnDestroy {
  private readonly metadataBrowserModeStorageKey = 'metadata_browser_mode';
  readonly metadataBrowserModes: Array<{
    value: MetadataBrowserMode;
    label: string;
    icon: string;
    title: string;
  }> = [
      {
        value: 'bubble',
        label: 'Map',
        icon: 'fas fa-circle-nodes',
        title: 'Bubble overview of the metadata structure',
      },
      {
        value: 'ontology',
        label: 'List',
        icon: 'fas fa-sitemap',
        title: 'Expandable hierarchy list of groups and variables',
      },
      {
        value: 'collapsible',
        label: 'Tree',
        icon: 'fas fa-project-diagram',
        title: 'Interactive collapsible hierarchy diagram',
      },
    ];

  @ViewChild('histogramExport') histogramExport?: ElementRef<HTMLElement>;
  @ViewChild('searchSection') searchSection?: ElementRef<HTMLElement>;
  @ViewChild('contextSection') contextSection?: ElementRef<HTMLElement>;
  highlightNode: any = null;

  analysisStudioService = inject(AnalysisStudioService);
  pdfExportService = inject(PdfExportService);
  csvExportService = inject(CsvExportService);
  private readonly mipVersion = inject(RuntimeEnvService).mipVersion;
  guideState = inject(AnalysisStudioGuideStateService);
  private cdr = inject(ChangeDetectorRef);

  errorService = inject(ErrorService);
  filteredVariables: WritableSignal<any[]> = signal([]);
  filteredGroups: WritableSignal<any[]> = signal([]);
  histogramData = signal<HistogramChartData | null>(null);
  groupHistogramData = signal<{ bins: string[]; counts: number[]; variableName: string } | null>(null);
  histogramSplit = signal(HISTOGRAM_SPLIT_NONE);
  plottedVariable = signal<any | null>(null);
  readonly histogramSplitOptions = computed((): HistogramSplitOption[] =>
    buildHistogramSplitOptions({
      plottedCode: this.plottedVariable()?.code,
      selectedVariables: this.analysisStudioService.selectedVariables(),
      datasetLevelCount: this.analysisStudioService.selectedDatasets().length,
      unavailableVariables: this.analysisStudioService.unavailableVariables(),
    })
  );
  readonly canSplitHistogram = computed(() => canSplitHistogramNode(this.plottedVariable()));
  /** Up to this many split choices show as one-click pills; more fall back to a select. */
  readonly maxSplitPills = 5;
  readonly histogramPrivacyTrimNote = computed(() => {
    const data = this.histogramData();
    if (!data?.bins?.length || isNominalHistogramNode(this.plottedVariable())) {
      return null;
    }
    // A dataset split crops the axis to the group bars, so the note must read the
    // same window the chart draws: pass the groups for the crop, as createHistogram does.
    const dodged = isDatasetSplit(data);
    return formatClippedNullEdgesNote(
      describeClippedNullEdges(data.bins, data.counts, dodged ? data.groups : undefined, dodged)
    );
  });
  groupHistogramMeta = signal<{
    pathNodes: Array<{ code: string; label: string }>;
    groupCount: number;
    hasGroups: boolean;
  } | null>(null);
  d3Data: any;
  selectedDataModel = this.analysisStudioService.selectedDataModel;
  selectedNode: any;
  crossSectionalModels: DataModel[] = [];
  longitudinalModels: DataModel[] = [];
  availableDatasets: { code: string; label: string }[] = [];
  error: string | null = null;
  isLoadingHistogram = signal(false);
  errorMessage = signal<string | null>(null);
  emptyChartMessage = signal<string | null>(null);
  isExporting = signal(false);
  exportMenuOpen = signal(false);
  /** The last large add, kept for a few seconds so it can be undone exactly. */
  bulkAddUndo = signal<{ count: number; previous: any[] } | null>(null);
  private bulkAddUndoTimer: ReturnType<typeof setTimeout> | undefined;
  metadataBrowserMode = signal<MetadataBrowserMode>(this.loadMetadataBrowserMode());
  readonly metadataBrowserModeIndex = computed(() => {
    const index = this.metadataBrowserModes.findIndex(
      (mode) => mode.value === this.metadataBrowserMode()
    );
    return index >= 0 ? index : 0;
  });
  contextOpen = signal(false);
  searchExpanded = signal(false);
  /** Variables missing from a selected dataset: viewable everywhere, but never added to the analysis. */
  readonly unavailableVariables = this.analysisStudioService.unavailableVariables;
  /** Datasets lacking the plotted variable: the note under the chart; such a variable is view-only. */
  readonly plottedVariableMissingIn = computed((): readonly string[] =>
    unavailableDatasetsFor(this.unavailableVariables(), this.plottedVariable())
  );
  readonly selectedDatasetCount = computed(() => (this.analysisStudioService.selectedDatasets() ?? []).length);
  private destroy$ = new Subject<void>();
  private histogramRequest$ = new Subject<{
    codes: string[];
    label?: string;
    bins?: number | null;
    grouping?: string | null;
    /** Supersedes the in-flight request without queuing a new one. */
    cancel?: boolean;
  }>();
  private lastModel: DataModel | null = null;

  constructor() {
    this.setupHistogramPipeline();

    // A split whose option was removed from the pool or became disabled (too many
    // datasets) must not stay drawn under a select that no longer offers it.
    effect(() => {
      const split = this.histogramSplit();
      if (!split) return;
      const option = this.histogramSplitOptions().find((item) => item.code === split);
      // A split that became unavailable after a dataset change is kept: nothing chosen is auto-removed.
      if (option && (!option.disabled || option.unavailable)) return;
      untracked(() => this.applyHistogramSplit(HISTOGRAM_SPLIT_NONE));
    });

    effect(() => {
      const model = this.selectedDataModel();
      if (!model) {
        // A studio reset (e.g. a saved analysis whose pathology is gone) must not leave the old chart up.
        if (this.lastModel !== null) {
          this.lastModel = null;
          untracked(() => this.clearModelView());
        }
        return;
      }
      // Object identity, not code:version: the catalog can swap the model under the same
      // key with newer metadata (re-coded datasets, migrated types), and any other path
      // (hydration, a fresh pick) hands over a different object that must rebuild.
      if (this.lastModel === model) return;
      this.lastModel = model;
      this.loadVisualizationData();
      if (this.d3Data) {
        this.onSelectedNodeChange(this.d3Data, true);
      }
    });
  }


  ngOnInit(): void {
    this.loadDataModels();
  }


  onSearchSelected(result: MetadataSearchResult): void {
    if (!this.d3Data) {
      console.warn('[Search] No data model loaded');
      return;
    }

    const index = normalizeMetadataTree(this.d3Data);
    const selection = selectionFromSearchResult(index, result);
    const node = selection.originalNode;
    this.highlightNode = { ...node, path: result.path };
    this.onSelectedNodeChange(node);
    this.searchExpanded.set(false);
  }

  private findNodeByCode(node: any, code: string): any | null {
    if (!node) return null;
    if (node.code === code) return node;
    for (const child of node.children ?? []) {
      const found = this.findNodeByCode(child, code);
      if (found) return found;
    }
    return null;
  }

  onVariableClicked(variable: any): void {
    if (!variable?.code) {
      console.warn('Invalid variable clicked:', variable);
      return;
    }
    this.highlightNode = variable;
    this.onSelectedNodeChange(variable);
  }

  onBubbleNodeSelected(node: any): void {
    this.onSelectedNodeChange(node);
  }

  onMetadataBrowserNodeSelected(node: any): void {
    this.highlightNode = node;
    this.onSelectedNodeChange(node);
  }

  onNodeDoubleClicked(node: any): void {
    // Adding stays blocked for partially available variables; exploring them is allowed.
    if (this.isUnavailable(node)) return;
    this.onSelectedNodeChange(node);
    this.addVariableFromBubble();
    this.cdr.detectChanges();
  }

  get selectedVariables(): any[] {
    return this.analysisStudioService.selectedVariables();
  }


  setMetadataBrowserMode(mode: MetadataBrowserMode): void {
    this.metadataBrowserMode.set(mode);
    try {
      localStorage.setItem(this.metadataBrowserModeStorageKey, mode);
    } catch {
      // Ignore private-mode or quota failures; the UI can still use the in-memory signal.
    }
  }

  toggleContext(): void {
    this.contextOpen.update(open => !open);
  }

  get contextChipTitle(): string {
    const label = this.selectedDataModel()?.label;
    if (!label) {
      return 'Select a pathology';
    }
    const count = this.selectedDatasetCount();
    if (count > 0) {
      return `${label} · ${count} dataset${count === 1 ? '' : 's'}`;
    }
    return `${label} · Select datasets`;
  }

  toggleSearch(): void {
    this.searchExpanded.update(expanded => {
      if (!expanded) {
        setTimeout(() => {
          this.searchSection?.nativeElement?.querySelector('input')?.focus();
        }, 0);
      }
      return !expanded;
    });
  }

  @HostListener('document:click', ['$event'])
  onDocumentClickForContext(event: MouseEvent): void {
    const target = event.target as Node;
    if (this.contextOpen() && this.contextSection && !this.contextSection.nativeElement.contains(target)) {
      this.contextOpen.set(false);
    }
    if (
      this.searchExpanded()
      && this.searchSection
      && !this.searchSection.nativeElement.contains(target)
    ) {
      this.searchExpanded.set(false);
    }
    if (this.exportMenuOpen() && !(target as HTMLElement)?.closest?.('.histogram-export-group')) {
      this.exportMenuOpen.set(false);
    }
  }

  @HostListener('document:keydown', ['$event'])
  onDocumentKeydownForContext(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      this.contextOpen.set(false);
      this.searchExpanded.set(false);
      this.exportMenuOpen.set(false);
    }
  }

  get hasSelectedDatasets(): boolean {
    return (this.analysisStudioService.selectedDatasets() || []).length > 0;
  }

  private isUnavailable(node: any): boolean {
    return isVariableUnavailable(this.unavailableVariables(), node);
  }

  isSelectedNodeInPool(): boolean {
    // Unavailable variables can never be added, so they do not count against "all added";
    // a node with only unavailable variables still reads as pooled when they were added earlier.
    const addable = this.addableTargets();
    const targets = addable.length ? addable : this.selectionTargets();
    if (!targets.length) {
      return false;
    }
    const selected = this.analysisStudioService.selectedVariables();
    return targets.every((item) => selected.some((variable) => variable.code === item.code));
  }

  selectionToggleDisabled(): boolean {
    return !this.hasSelectedDatasets
      || !this.selectedNode
      || (this.selectedNodeOnlyUnavailable() && !this.isSelectedNodeInPool());
  }

  /** The selected node offers nothing to add: every variable under it is unavailable. */
  private selectedNodeOnlyUnavailable(): boolean {
    return this.selectionTargets().length > 0 && this.addableTargets().length === 0;
  }

  selectionToggleLabel(): string {
    const inPool = this.isSelectedNodeInPool();
    if (!this.isSelectedNodeGroup()) {
      return inPool ? 'Remove' : 'Add';
    }
    // A group adds or removes every variable under it, so the button says how many.
    if (inPool) {
      return `Remove ${this.pooledTargets().length}`;
    }
    const missing = this.missingTargets().length;
    return missing < this.addableTargets().length ? `Add ${missing} more` : `Add ${missing}`;
  }

  /** Variables under the selected node that are already in the experiment. */
  private pooledTargets(): any[] {
    const selected = new Set(this.analysisStudioService.selectedVariables().map((variable) => variable.code));
    return this.selectionTargets().filter((item) => selected.has(item.code));
  }

  /** Addable variables under the selected node that are not in the experiment yet. */
  private missingTargets(): any[] {
    const selected = new Set(this.analysisStudioService.selectedVariables().map((variable) => variable.code));
    return this.addableTargets().filter((item) => !selected.has(item.code));
  }

  selectionToggleTitle(): string {
    if (!this.hasSelectedDatasets) {
      return 'Select datasets first';
    }
    if (!this.selectedNode) {
      return 'Select a variable or group on the map';
    }
    if (this.selectedNodeOnlyUnavailable() && !this.isSelectedNodeInPool()) {
      return 'Not available in the selected datasets';
    }
    if (this.isSelectedNodeGroup()) {
      return this.isSelectedNodeInPool()
        ? `Remove the ${this.pooledTargets().length} variables in this group from this experiment`
        : `Add the ${this.missingTargets().length} variables in this group to this experiment`;
    }
    return this.isSelectedNodeInPool()
      ? 'Remove the selected variable from this analysis'
      : 'Add the selected variable to this analysis';
  }

  toggleSelectedNodeInPool(): void {
    if (this.selectionToggleDisabled()) {
      return;
    }
    if (!this.selectionTargets().length) {
      return;
    }
    if (this.isSelectedNodeInPool()) {
      this.bulkAddUndo.set(null); // the list moved on; Undo would now restore the wrong one
      const removeCodes = new Set(this.selectionTargets().map((item) => item.code));
      this.analysisStudioService.setVariables(
        this.analysisStudioService.selectedVariables().filter((variable) => !removeCodes.has(variable.code))
      );
      return;
    }
    this.addSelectedNode();
  }

  addVariableFromBubble(): void {
    if (!this.hasSelectedDatasets || !this.selectedNode) {
      return;
    }
    this.addSelectedNode();
  }

  /**
   * Every add goes through here. A large one (a group) offers Undo for a while,
   * restoring the list as it was before the click: unlike "Remove N", it keeps the
   * variables of that group the user had already picked one by one.
   */
  private addSelectedNode(): void {
    const previous = this.analysisStudioService.selectedVariables();
    const added = this.missingTargets().length;
    this.addableTargets().forEach((item) => this.analysisStudioService.addVariableAndEnrich(item));
    clearTimeout(this.bulkAddUndoTimer);
    if (added <= BULK_ADD_UNDO_THRESHOLD) {
      this.bulkAddUndo.set(null);
      return;
    }
    this.bulkAddUndo.set({ count: added, previous });
    this.bulkAddUndoTimer = setTimeout(() => this.bulkAddUndo.set(null), BULK_ADD_UNDO_MS);
  }

  undoBulkAdd(): void {
    const undo = this.bulkAddUndo();
    if (!undo) {
      return;
    }
    clearTimeout(this.bulkAddUndoTimer);
    this.analysisStudioService.setVariables(undo.previous);
    this.bulkAddUndo.set(null);
  }

  /** Selection targets minus unavailable variables, so adding a group never pools one. */
  private addableTargets(): any[] {
    return this.selectionTargets().filter((item) => !this.isUnavailable(item));
  }

  private selectionTargets(): any[] {
    const selectedNode = this.selectedNode;
    if (!selectedNode) {
      return [];
    }
    return selectedNode.children ? this.getLeafNodes(selectedNode) : [selectedNode];
  }

  private getLeafNodes(node: any): any[] {
    const leaves: any[] = [];

    function collectLeaves(n: any) {
      if (!n.children || n.children.length === 0) {
        leaves.push(n);
      } else {
        n.children.forEach(collectLeaves);
      }
    }

    collectLeaves(node);
    return leaves;
  }

  loadDataModels(): void {
    this.analysisStudioService.getAllDataModels()
      .pipe(takeUntil(this.destroy$))
      .subscribe((dataModels) => {
        this.handleDataModelResponse(dataModels);
      });
  }

  handleDataModelResponse(dataModels: DataModel[]): void {
    const { crossSectional, longitudinal } = this.analysisStudioService.categorizeDataModels(dataModels);
    this.crossSectionalModels = crossSectional;
    this.longitudinalModels = longitudinal;

    if (dataModels.length > 0) {
      const current = this.selectedDataModel();
      const models = [...crossSectional, ...longitudinal];
      const next = current
        ? models.find(
          (model) =>
            model.code === current.code
            && String(model.version) === String(current.version)
        ) ?? null
        : null;
      const fallback = this.analysisStudioService.editingExistingAnalysis()
        ? null
        : models[0] ?? null;
      // The model effect rebuilds on object identity, so a catalog model that differs from
      // the restored draft (newer metadata under the same code:version) rebuilds the view.
      this.selectedDataModel.set(next ?? fallback);
      this.analysisStudioService.selectedDataModel.set(this.selectedDataModel() ?? null);
      return;
    }

    this.selectedDataModel.set(null);
    this.analysisStudioService.selectedDataModel.set(null);
    this.clearModelView();
  }

  private clearModelView(): void {
    this.availableDatasets = [];
    this.filteredVariables.set([]);
    this.filteredGroups.set([]);
    this.d3Data = null;
    this.selectedNode = null;
    this.guideState.setSelectedHierarchyNode(null);
    this.histogramData.set(null);
    this.groupHistogramData.set(null);
    this.groupHistogramMeta.set(null);
  }

  loadVisualizationData(): void {
    const model = this.selectedDataModel();
    if (!model) return; // exit early

    const { hierarchy, allVariables } =
      this.analysisStudioService.convertToD3Hierarchy(model);

    this.d3Data = hierarchy;
    this.filteredVariables.set(allVariables);
    this.filteredGroups.set(this.d3Data.children.filter((item: any) => item.children));
    // TODO: Refactor dataset sourcing via Exaflow so datasets/labels come from a single canonical source.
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
    this.availableDatasets = datasetEnums
      .filter((dataset: any) => {
        const code = String(dataset?.code ?? '');
        return allowedCodes.size === 0 || allowedCodes.has(code);
      })
      .map((dataset: any) => ({
        code: String(dataset?.code ?? ''),
        label: String(dataset?.label ?? dataset?.name ?? dataset?.code ?? ''),
      }));
    this.analysisStudioService.availableDatasets.set(this.availableDatasets);
    this.ensureDatasetsSelected();
  }

  /**
   * A new session should land with a working dataset gate, not a lone "0": with nothing
   * selected yet, every available dataset is selected. A restored selection is never
   * resolved by silently widening to every dataset — when the catalog no longer knows a
   * stored code (e.g. CHUV re-coded from `chuv` to `1` under the same model version), the
   * stale codes are dropped and, if nothing resolves, the user picks explicitly.
   */
  ensureDatasetsSelected(): void {
    if (this.analysisStudioService.editingExistingAnalysis()) {
      return;
    }
    const selected = this.analysisStudioService.selectedDatasets();
    if (!selected.length) {
      this.analysisStudioService.setSelectedDatasets(
        this.availableDatasets.map((dataset) => dataset.code)
      );
      return;
    }
    const available = new Set(this.availableDatasets.map((dataset) => dataset.code));
    const resolvable = selected.filter((code) => available.has(code));
    if (resolvable.length === selected.length) {
      return;
    }
    if (resolvable.length === 0) {
      // Nothing resolves: the draft keeps its variables and filters while the user picks
      // replacement datasets explicitly — an empty selection written here is a
      // reconciliation, not a user reset.
      this.analysisStudioService.setSelectedDatasets([], { preserveDraft: true });
      return;
    }
    this.analysisStudioService.setSelectedDatasets(resolvable);
  }


  // end of services functions
  onSelectedDataModelChange(selectedDataModel: DataModel | null): void {
    if (!selectedDataModel) return;
    const current = this.selectedDataModel();
    if (
      current
      && current.code === selectedDataModel.code
      && String(current.version) === String(selectedDataModel.version)
    ) {
      return;
    }
    // update service signal
    this.analysisStudioService.selectedDataModel.set(selectedDataModel);

    // clean up selections
    this.analysisStudioService.clearSelectionsForDataModelChange();

    this.filteredVariables.set([]);
    this.filteredGroups.set([]);
    this.histogramData.set(null);
    this.groupHistogramData.set(null);
    this.groupHistogramMeta.set(null);
    this.searchExpanded.set(false);

    // reload new model data
    this.loadVisualizationData();
  }


  onSelectedNodeChange(node: any, force = false): void {
    if (!node) {
      this.selectedNode = null;
      this.guideState.setSelectedHierarchyNode(null);
      this.cdr.detectChanges();
      this.histogramData.set(null);
      this.groupHistogramData.set(null);
      this.histogramSplit.set(HISTOGRAM_SPLIT_NONE);
      this.plottedVariable.set(null);
      this.groupHistogramMeta.set(null);
      this.isLoadingHistogram.set(false);
      this.errorMessage.set('No variable selected.');
      this.cancelInFlightHistogram();
      return;
    }

    // Guard against redundant clicks on the already selected node; a model rebuild
    // re-selects with force so the stored node is the fresh hierarchy, not the stale one.
    if (!force && this.selectedNode?.code === node.code && this.selectedNode?.label === node.label) {
      return;
    }

    this.selectedNode = { ...node };
    this.guideState.setSelectedHierarchyNode(this.selectedNode);
    this.cdr.detectChanges();
    this.clearChartNotices();
    this.histogramData.set(null); // clear previous histogram
    this.groupHistogramData.set(null);
    this.histogramSplit.set(HISTOGRAM_SPLIT_NONE);
    this.plottedVariable.set(node);
    this.groupHistogramMeta.set(null);
    if (!node) {
      this.isLoadingHistogram.set(false);
      this.errorMessage.set('No variable selected.');
      return;
    }

    if (node.children && node.children.length > 0) {
      // A group census queues no histogram request; a variable request still in flight
      // must not paint over the group view when it lands.
      this.cancelInFlightHistogram();
      const children = Array.isArray(node.children) ? node.children : [];
      const hasGroups = children.some((child: any) => child?.children?.length);
      const items = hasGroups
        ? children.filter((child: any) => child?.children?.length)
        : children;

      if (!items.length) {
        this.isLoadingHistogram.set(false);
        this.errorMessage.set('No groups found for this selection.');
        return;
      }

      const pathNodes = this.getPathNodes(node);
      this.isLoadingHistogram.set(false);
      this.groupHistogramMeta.set({
        pathNodes,
        groupCount: items.length,
        hasGroups,
      });

      // A group that holds only variables has nothing to census: every bar would be a
      // single variable. Ask the user to pick a variable from the browser instead.
      if (!hasGroups) {
        this.emptyChartMessage.set(GROUP_OF_VARIABLES_ONLY_MESSAGE);
        return;
      }

      const rows = items
        .map((child: any) => ({
          bin: String(child?.label ?? child?.name ?? child?.code ?? ''),
          count: countLeafNodes(child),
        }))
        .sort((a: { bin: string; count: number }, b: { bin: string; count: number }) => b.count - a.count);

      this.groupHistogramData.set({
        bins: rows.map((row: { bin: string; count: number }) => row.bin),
        counts: rows.map((row: { bin: string; count: number }) => row.count),
        variableName: String(node?.label ?? 'Groups'),
      });
      return;
    }

    if (isFreeTextCde(node)) {
      this.isLoadingHistogram.set(false);
      this.emptyChartMessage.set('Free-text variable: no histogram available.');
      this.cancelInFlightHistogram();
      return;
    }

    const codes = [node.code];
    this.queueHistogramRequest(codes, node.label);
  }


  ngOnDestroy(): void {
    clearTimeout(this.bulkAddUndoTimer);
    this.destroy$.next();
    this.destroy$.complete();
  }

  private setupHistogramPipeline(): void {
    this.histogramRequest$
      .pipe(
        takeUntil(this.destroy$),
        switchMap((request) => {
          // A cancel value supersedes the in-flight request: switchMap unsubscribes from it
          // and EMPTY emits nothing, so a late response cannot paint a superseded variable.
          if (request.cancel) return EMPTY;
          const { codes, label, bins, grouping } = request;
          return this.analysisStudioService
            .getAlgorithmResults(
              AlgorithmNames.HISTOGRAM,
              codes,
              bins ?? null,
              undefined,
              undefined,
              grouping ? [grouping] : undefined
            )
            .pipe(
              catchError((error) => {
                this.isLoadingHistogram.set(false);
                console.error('Error fetching histogram:', error);
                this.errorMessage.set('Error loading histogram. Please try again.');
                return of(null);
              }),
              map((response) => ({ response, label, codes, grouping: grouping ?? null }))
            );
        })
      )
      .subscribe({
        next: ({ response, label, codes, grouping }) => {
          this.isLoadingHistogram.set(false);

          if (!response) return;

          try {
            const histList = extractHistogramItems(response);
            if (histList.length) {
              const variableCode = String(histList[0]?.var ?? histList[0]?.variable ?? codes?.[0] ?? '');
              const variableNode = variableCode ? this.findNodeByCode(this.d3Data, variableCode) : null;
              const stacked = buildStackedHistogramSeries(
                histList,
                variableCode,
                grouping,
                (groupingVar, groupingEnum) => this.groupingEnumLabel(groupingVar, groupingEnum),
                this.analysisStudioService.selectedDatasets()
              );
              if (!stacked) {
                this.histogramData.set(null);
                this.emptyChartMessage.set('No distribution for this selection.');
                return;
              }
              const enriched = this.mapBinsToEnumLabels(
                { ...stacked, variable: variableCode },
                variableNode?.enumerations
              );
              const resolvedVariable = this.findNodeByCode(this.d3Data, variableCode);
              const binLabels = (enriched.bins ?? stacked.bins).map(String);
              const splitLabel = grouping
                ? (this.histogramSplitOptions().find((option) => option.code === grouping)?.label ?? grouping)
                : undefined;
              this.histogramData.set({
                bins: binLabels,
                counts: stacked.counts,
                groups: stacked.groups,
                variableName: label ?? variableNode?.label ?? resolvedVariable?.label ?? '',
                variableType: variableNode?.type,
                units: variableNode?.units,
                splitLabel,
                splitCode: grouping ?? undefined,
              });
              this.clearChartNotices();
            } else {
              this.histogramData.set(null);
              const resultData = response?.result?.data || response?.data;
              if (typeof resultData === 'string' && resultData.includes('insufficient data')) {
                this.emptyChartMessage.set('This variable does not have sufficient data.');
              } else if (response?.status === 'error') {
                console.error('Histogram analysis failed:', resultData);
                this.emptyChartMessage.set(null);
                this.errorMessage.set(
                  typeof resultData === 'string' && resultData ? resultData : 'Error loading histogram. Please try again.'
                );
              } else {
                this.emptyChartMessage.set('No distribution for this selection.');
              }
            }
          } catch (error) {
            console.error('Error parsing histogram:', error);
            this.histogramData.set(null);
            this.errorMessage.set('Error loading histogram. Please try again.');
          }
        },
        error: (error) => {
          this.isLoadingHistogram.set(false);
          console.error('Error fetching histogram:', error);
          this.errorMessage.set('Error loading histogram. Please try again.');
        },
      });
  }

  private clearChartNotices(): void {
    this.errorMessage.set(null);
    this.emptyChartMessage.set(null);
  }

  private queueHistogramRequest(
    codes: string[],
    label?: string,
    bins: number | null = null,
    grouping: string | null = null
  ) {
    this.isLoadingHistogram.set(true);
    this.clearChartNotices();
    this.histogramData.set(null);
    this.histogramRequest$.next({ codes, label, bins, grouping });
  }

  /**
   * Drop an in-flight histogram request when the new selection queues nothing (a group or
   * a free-text CDE): without it the late response would clear the notice and paint the
   * previous variable's chart under the current selection.
   */
  private cancelInFlightHistogram(): void {
    this.histogramRequest$.next({ codes: [], cancel: true });
  }

  onHistogramSplitChange(event: Event): void {
    const split = (event.target as HTMLSelectElement).value;
    const option = this.histogramSplitOptions().find((item) => item.code === split);
    this.applyHistogramSplit(option && !option.disabled ? split : HISTOGRAM_SPLIT_NONE);
  }

  private applyHistogramSplit(resolved: string): void {
    this.histogramSplit.set(resolved);
    const node = this.selectedNode ?? this.plottedVariable();
    if (!node?.code || node.children?.length) return;
    // Exaflow rejects free-text CDEs as histogram inputs, split or not.
    if (isFreeTextCde(node)) {
      this.cancelInFlightHistogram();
      return;
    }
    this.queueHistogramRequest([node.code], node.label, null, resolved || null);
  }

  private groupingEnumLabel(groupingVar: string, groupingEnum: string): string {
    if (groupingVar.toLowerCase() === DATASET_VARIABLE_CODE) {
      const fromMap = this.analysisStudioService.getDatasetLabelMap()[groupingEnum];
      if (fromMap) return fromMap;
      const fromList = this.availableDatasets.find((dataset) => dataset.code === groupingEnum)?.label;
      if (fromList) return fromList;
    }
    const node = this.findNodeByCode(this.d3Data, groupingVar)
      ?? this.analysisStudioService.selectedVariables().find((variable: { code?: string }) => variable.code === groupingVar);
    return this.mapEnumValueLabel(groupingEnum, node?.enumerations) ?? groupingEnum;
  }

  getPathNodes(node: any): Array<{ code: string; label: string }> {
    const code = node?.code;
    if (!code) {
      const fallbackLabel = String(node?.label ?? '');
      return fallbackLabel ? [{ code: String(code ?? ''), label: fallbackLabel }] : [];
    }
    const pathNodes: Array<{ code: string; label: string }> = [];
    const found = this.collectPathNodes(this.d3Data, code, pathNodes);
    if (!found) {
      return [{ code: String(code), label: String(node?.label ?? code) }];
    }
    const collapsed: Array<{ code: string; label: string }> = [];
    for (const pathNode of pathNodes) {
      if (collapsed.length && collapsed[collapsed.length - 1].label === pathNode.label) {
        continue;
      }
      collapsed.push(pathNode);
    }
    return collapsed;
  }

  private collectPathNodes(
    current: any,
    code: string,
    path: Array<{ code: string; label: string }>
  ): boolean {
    if (!current) return false;
    const label = String(current?.label ?? current?.name ?? current?.code ?? '');
    const currentCode = String(current?.code ?? '');
    if (label) {
      path.push({ code: currentCode, label });
    }
    if (current?.code === code) return true;
    for (const child of current.children ?? []) {
      if (this.collectPathNodes(child, code, path)) return true;
    }
    path.pop();
    return false;
  }

  isExportDisabled(): boolean {
    if (this.isLoadingHistogram()) return true;
    if (this.errorMessage()) return true;
    if (!this.selectedNode) return true;
    return !this.histogramData() && !this.groupHistogramData();
  }

  isSelectedNodeGroup(): boolean {
    return !!this.selectedNode?.children?.length;
  }

  detailsPanelTitle(): string {
    if (!this.selectedNode) {
      return 'Select a variable';
    }
    return String(this.selectedNode.label ?? '').trim();
  }

  /** Group bars count leaf variables in each child group; a variable chart is a distribution. */
  distributionSectionTitle(): string {
    if (this.groupHistogramMeta()?.hasGroups) {
      return 'Variables per group';
    }
    return 'Distribution';
  }

  /** Ancestors of the selected node, root first; the node's own label is the title. */
  detailsPanelPath(): string {
    if (!this.selectedNode) {
      return '';
    }
    return this.getPathNodes(this.selectedNode).slice(0, -1).map((node) => node.label).join(' › ');
  }

  /**
   * The facts needed to read the chart, on one line under the title: what a group
   * holds, or a variable's type, units and range.
   */
  detailsPanelFacts(): string {
    const node = this.selectedNode;
    if (!node) {
      return '';
    }
    const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
    if (this.isSelectedNodeGroup()) {
      const groups = node.children.filter((child: any) => child.children?.length).length;
      const variables = this.getLeafNodes(node).length;
      return [groups ? plural(groups, 'group') : '', plural(variables, 'variable')].filter(Boolean).join(' · ');
    }
    const text = (value: unknown) => (value === null || value === undefined ? '' : String(value).trim());
    // An integer variable: show its bounds as the integers they allow ("1.0" -> "1").
    const bound = (value: unknown, round: (n: number) => number) => {
      const raw = text(value);
      const n = Number(raw);
      return node.type === 'discrete' && raw && Number.isFinite(n) ? String(round(n)) : raw;
    };
    const min = bound(node.minValue, Math.ceil);
    const max = bound(node.maxValue, Math.floor);
    const range = min && max ? `${min}–${max}` : min ? `≥ ${min}` : max ? `≤ ${max}` : '';
    return [text(node.type), text(node.units), range].filter(Boolean).join(' · ');
  }

  /** Under the title: a group's counts, or a variable's description. */
  detailsPanelSubtitle(): string {
    if (!this.selectedNode) {
      return '';
    }
    return String(this.selectedNode.description ?? '').trim();
  }

  toggleExportMenu(): void {
    this.exportMenuOpen.update(open => !open);
  }

  closeExportMenu(): void {
    this.exportMenuOpen.set(false);
  }

  async exportHistogramPdf(): Promise<void> {
    this.closeExportMenu();
    if (this.isExportDisabled()) return;
    this.isExporting.set(true);

    try {
      const exportTarget = this.histogramExport?.nativeElement;
      if (!exportTarget) {
        console.warn('Histogram export target not found.');
        return;
      }

      await this.pdfExportService.exportHistogramPdf(exportTarget, {
        title: this.groupHistogramData() ? 'Group Description' : 'Histogram',
        nodeLabel: String(this.selectedNode?.label ?? this.histogramData()?.variableName ?? ''),
        modelLabel: String(this.selectedDataModel()?.label ?? this.selectedDataModel()?.code ?? ''),
        datasetLabels: this.analysisStudioService.selectedDatasets()
          .map(code => this.availableDatasets.find(d => d.code === code)?.label ?? code)
          .filter(label => !!label),
        description: String(this.selectedNode?.description ?? ''),
        meta: this.groupHistogramMeta() ?? undefined,
        isGroupView: !!this.groupHistogramData(),
        mipVersion: this.mipVersion,
      });

    } catch (err) {
      console.error('Histogram PDF export failed:', err);
    } finally {
      this.isExporting.set(false);
    }
  }

  exportHistogramCsv(): void {
    this.closeExportMenu();
    if (this.isExportDisabled()) return;

    const data = this.groupHistogramData() || this.histogramData();
    if (!data) return;

    try {
      this.csvExportService.exportHistogramCsv(
        { bins: data.bins, counts: data.counts, groups: 'groups' in data ? data.groups : undefined },
        String(this.selectedNode?.label ?? data.variableName ?? 'histogram')
      );
    } catch (err) {
      console.error('Histogram CSV export failed:', err);
    }
  }


  /**
   * Replace histogram bin codes with enumeration labels when available.
   */
  private mapBinsToEnumLabels(hist: any, enumerations?: Array<{ code?: any; label?: string; name?: string }>) {
    if (!hist || !Array.isArray(hist.bins) || !enumerations || !enumerations.length) return hist;

    const codeToLabel = new Map(
      enumerations.map((e) => [String(e.code ?? e.label ?? ''), e.label ?? e.name ?? String(e.code ?? '')])
    );

    let mapped = 0;
    const binsWithLabels = hist.bins.map((b: any) => {
      const label = codeToLabel.get(String(b));
      if (label) {
        mapped += 1;
        return label;
      }
      return b;
    });

    if (!mapped) return hist;
    return { ...hist, bins: binsWithLabels };
  }

  private mapEnumValueLabel(value: any, enumerations?: Array<{ code?: any; label?: string; name?: string }>): string | null {
    if (value === null || value === undefined || !enumerations?.length) return null;
    const match = enumerations.find((entry) => String(entry?.code ?? entry?.label ?? entry?.name ?? '') === String(value));
    if (!match) return null;
    return String(match?.label ?? match?.name ?? value);
  }

  private loadMetadataBrowserMode(): MetadataBrowserMode {
    try {
      const saved = localStorage.getItem(this.metadataBrowserModeStorageKey);
      if (saved === 'ontology' || saved === 'collapsible' || saved === 'bubble') {
        return saved;
      }
    } catch {
      // Fall through to the Map default.
    }
    return 'bubble';
  }
}
