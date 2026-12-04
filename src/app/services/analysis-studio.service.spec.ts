import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { AnalysisStudioService } from './analysis-studio.service';
import { SessionStorageService } from './session-storage.service';
import { ErrorService } from './error.service';
import { DataModel } from '../models/data-model.interface';
import { AnalysisPreprocessingStep } from '../models/backend-algorithms.model';
import { CreatorName } from '../core/transformation-steps.utils';

/** Store creator cards the way the Transformation stage does: one step per card, ids by position. */
function setCreators(service: AnalysisStudioService, name: CreatorName, creators: Record<string, unknown>[]): void {
  creators.forEach((parameters, index) => service.upsertTransformation({ id: `${name}-${index}`, name, parameters }));
}

/** Parameters for one `standard_scaler` step: sources and the matching output names. */
function scalerParameters(sources: string[], names: string[]): Record<string, unknown> {
  return { source_variables: sources, new_column_names: names };
}

describe('AnalysisStudioService', () => {
  let service: AnalysisStudioService;
  let httpMock: HttpTestingController;

  const mockRawAlgo = {
    name: 'mock_algo',
    label: 'Mock Algo',
    desc: '',
    enabled: true,
    inputdata: {
      data_model: { label: '', desc: '', types: [] },
      datasets: { label: '', desc: '', types: [] },
      y: { label: '', desc: '', types: ['real'], required: true, max_count: 1 },
      x: { label: '', desc: '', types: ['real'] },
      filter: { label: '', desc: '', types: [], required: false, max_count: 1 }
    },
    parameters: {
      alpha: {
        label: 'Alpha',
        desc: '',
        types: ['real'],
        required: false,
        default_value: '0.05',
      },
    }
  };

  const mockHistogramAlgo = {
    name: 'histogram',
    label: 'Histogram',
    desc: '',
    enabled: true,
    inputdata: {
      data_model: { label: '', desc: '', types: [] },
      datasets: { label: '', desc: '', types: [] },
      y: { label: '', desc: '', types: ['text'], required: true },
      x: { label: '', desc: '', types: ['text'] },
      filter: { label: '', desc: '', types: [] }
    },
    parameters: {}
  };

  const mockDescribeAlgo = {
    name: 'describe',
    label: 'Describe',
    desc: '',
    enabled: true,
    inputdata: {
      data_model: { label: '', desc: '', types: [] },
      datasets: { label: '', desc: '', types: [] },
      y: { label: '', desc: '', types: ['real'], required: true },
      x: { label: '', desc: '', types: ['real'] },
      filter: { label: '', desc: '', types: [] }
    },
    parameters: {},
    preprocessing: [
      {
        name: 'missing_values_handler',
        label: 'Missing Values Handler',
        desc: '',
        order: 1,
        parameters: {}
      }
    ]
  };

  const mockOutlierReportAlgo = {
    name: 'outlier_report',
    label: 'Outlier Report',
    desc: '',
    enabled: true,
    inputdata: {
      data_model: { label: '', desc: '', types: [] },
      datasets: { label: '', desc: '', types: [] },
      y: { label: '', desc: '', types: ['real'], required: true },
      x: { label: '', desc: '', types: ['real'], required: false },
      filter: { label: '', desc: '', types: [], required: false, max_count: 1 },
    },
    parameters: {},
  };

  const mockLinearSvmAlgo = {
    name: 'linear_svm',
    label: 'Linear SVM',
    desc: '',
    enabled: true,
    inputdata: {
      data_model: { label: '', desc: '', types: [] },
      datasets: { label: '', desc: '', types: [] },
      y: { label: '', desc: '', types: ['real'], required: true },
      x: { label: '', desc: '', types: ['real'], required: true },
      filter: { label: '', desc: '', types: [], required: false, max_count: 1 },
    },
    parameters: {},
  };

  const mockKmeansAlgo = {
    name: 'kmeans',
    label: 'K-means',
    desc: '',
    enabled: true,
    inputdata: {
      data_model: { label: '', desc: '', types: [] },
      datasets: { label: '', desc: '', types: [] },
      y: { label: 'Variables', desc: '', types: ['real', 'int'], required: true },
      filter: { label: '', desc: '', types: [] },
    },
    parameters: {
      k_selection: {
        label: 'K selection',
        types: ['text'],
        required: true,
        default: 'manual',
        enums: { type: 'list', source: ['manual', 'elbow'] },
      },
      k: { label: 'Number of clusters', types: ['int'], required: false, default: 4 },
      maxiter: { label: 'Maximum iterations', types: ['int'], required: true, default: 100 },
      tol: { label: 'Convergence tolerance', types: ['real'], required: true, default: 0.0001 },
    },
  };

  const mockPcaAlgo = {
    name: 'pca',
    label: 'Principal Component Analysis',
    desc: '',
    enabled: true,
    inputdata: {
      data_model: { label: '', desc: '', types: [] },
      datasets: { label: '', desc: '', types: [] },
      y: { label: 'Variables', desc: '', types: ['real', 'int'], required: true },
      filter: { label: '', desc: '', types: [] },
    },
    parameters: {},
  };

  const mockInputdataSpec = {
    data_model: { label: '', desc: '', types: ['text'], required: true },
    datasets: { label: '', desc: '', types: ['text'], required: true },
    filters: { label: '', desc: '', types: ['jsonObject'], required: false },
    variables: { label: '', desc: '', types: ['real', 'int', 'text'], required: true, min_count: 1 },
  };

  function toAlgorithmSpec(mock: any) {
    return {
      name: mock.name,
      label: mock.label,
      desc: mock.desc,
      type: mock.type,
      y: mock.inputdata.y,
      x: mock.inputdata.x,
      requires_validation_datasets: false,
      parameters: mock.parameters ?? {},
      required_preprocessing: [],
    };
  }

  function preprocessingSteps(config: Record<string, unknown> | null): AnalysisPreprocessingStep[] | null {
    if (!config) return null;
    return Object.entries(config).map(([name, parameters]) => ({
      name,
      parameters: parameters as Record<string, unknown>,
    }));
  }

  function flushSpecifications(algorithms: any[], preprocessing: any[] = []) {
    httpMock.expectOne('/services/specifications/inputdata').flush(mockInputdataSpec);
    httpMock.expectOne('/services/specifications/preprocessing').flush(preprocessing);
    httpMock.expectOne('/services/specifications/algorithms').flush(algorithms);
  }

  const mockDataModel: DataModel = {
    uuid: 'dm-uuid',
    code: 'dm',
    version: '1',
    label: 'Data Model',
    variables: [
      { code: 'age', label: 'Age', type: 'real' } as any,
      { code: 'sex', label: 'Sex', type: 'nominal' } as any,
      { code: 'site', label: 'Site', type: 'nominal' } as any,
    ],
    groups: [],
    datasets: ['ds1'],
    released: true,
  };

  beforeEach(() => {
    sessionStorage.clear();
    TestBed.configureTestingModule({
      imports: [HttpClientTestingModule],
      providers: [provideZonelessChangeDetection(), SessionStorageService, ErrorService]
    });

    service = TestBed.inject(AnalysisStudioService);
    httpMock = TestBed.inject(HttpTestingController);

    flushSpecifications(
      [
        toAlgorithmSpec(mockRawAlgo),
        toAlgorithmSpec(mockHistogramAlgo),
        toAlgorithmSpec(mockDescribeAlgo),
        toAlgorithmSpec(mockOutlierReportAlgo),
        toAlgorithmSpec(mockLinearSvmAlgo),
        toAlgorithmSpec(mockKmeansAlgo),
        toAlgorithmSpec(mockPcaAlgo),
      ],
      [
        {
          name: 'categorical_column_creator',
          label: 'Categorical Column Creator',
          desc: '',
          parameters: {},
          outputs: {
            new_column_names_param: 'new_column_names',
            columns: [
              {
                type: 'text',
                stattype: 'nominal',
                column_count_param: null,
                enumerations: {
                  source_parameter_name: 'rules',
                  source_type: 'dict_keys',
                  additional_value_parameter_name: 'default_enumeration',
                  prefix_parameter_name: null,
                },
              },
            ],
          },
        },
        {
          name: 'kmeans_cluster_creator',
          label: 'K-means Cluster Creator',
          desc: '',
          parameters: {},
          outputs: {
            new_column_names_param: 'new_column_names',
            columns: [
              {
                type: 'int',
                stattype: 'nominal',
                column_count_param: null,
                enumerations: {
                  source_parameter_name: 'k',
                  source_type: 'prefixed_range',
                  additional_value_parameter_name: null,
                  prefix_parameter_name: 'enumeration_prefix',
                },
              },
            ],
          },
        },
        {
          name: 'pca_column_creator',
          label: 'PCA Column Creator',
          desc: '',
          parameters: {},
          outputs: {
            new_column_names_param: 'new_column_names',
            columns: [
              {
                type: 'real',
                stattype: 'numerical',
                column_count_param: 'n_components',
                enumerations: null,
              },
            ],
          },
        },
        {
          name: 'standard_scaler',
          label: 'Standard Scaler',
          desc: '',
          parameters: {
            source_variables: { label: 'Source variables', desc: '', types: ['text'], required: true, multiple: true },
            new_column_names: { label: 'New column names', desc: '', types: ['text'], required: true, multiple: true },
          },
          outputs: {
            new_column_names_param: 'new_column_names',
            columns: [
              {
                type: 'real',
                stattype: 'numerical',
                column_count_param: 'source_variables',
                enumerations: null,
              },
            ],
          },
        },
      ],
    );
  });

  afterEach(() => {
    httpMock.verify();
    sessionStorage.clear();
  });


  it('builds request body for histogram with active data model and datasets', () => {
    // Arrange
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);

    // Act
    const body = service.buildRequestBody('histogram', ['var1']);

    // Assert
    expect(body.analysisRequest.algorithm.name).toBe('histogram');
    expect(body.analysisRequest.inputdata.data_model).toBe('dm:1');
    expect(body.analysisRequest.inputdata.datasets).toEqual(['ds1']);
    expect(body.analysisRequest.algorithm.y).toEqual(['var1']);
    expect(body.analysisRequest.inputdata.variables).toEqual(['var1']);
    expect(body.analysisRequest.inputdata.filters).toBeNull();
    expect(body.analysisRequest.preprocessing).toEqual(preprocessingSteps({
      missing_values_handler: {
        strategies: { var1: 'drop' },
      },
    }));
    expect(body.analysisRequest.algorithm.parameters).toEqual({ histogram_type: 'wilkinson' });
    expect(body.mipVersion).toBeUndefined();
  });

  it('includes a previewed histogram variable in inputdata.variables when the pool is empty', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);

    const body = service.buildRequestBody('histogram', ['inr']);

    expect(body.analysisRequest.algorithm.y).toEqual(['inr']);
    expect(body.analysisRequest.inputdata.variables).toEqual(['inr']);
  });

  it('sends histogram grouping as algorithm.x without a drop strategy for the grouping variable', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);

    const byDataset = service.buildRequestBody('histogram', ['age'], ['dataset']);
    expect(byDataset.analysisRequest.algorithm.y).toEqual(['age']);
    expect(byDataset.analysisRequest.algorithm.x).toEqual(['dataset']);
    expect(byDataset.analysisRequest.inputdata.variables).toEqual(['age', 'dataset']);
    expect(byDataset.analysisRequest.preprocessing).toEqual(preprocessingSteps({
      missing_values_handler: {
        strategies: { age: 'drop' },
      },
    }));

    const bySex = service.buildRequestBody('histogram', ['age'], ['sex']);
    expect(bySex.analysisRequest.algorithm.x).toEqual(['sex']);
    expect(bySex.analysisRequest.inputdata.variables).toEqual(['age', 'sex']);
    expect(bySex.analysisRequest.preprocessing).toEqual(preprocessingSteps({
      missing_values_handler: {
        strategies: { age: 'drop' },
      },
    }));
  });

  it('forwards histogram grouping from getAlgorithmResults onto algorithm.x', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);

    service.getAlgorithmResults(
      'histogram',
      ['age'],
      null,
      undefined,
      undefined,
      ['dataset']
    ).subscribe();

    const req = httpMock.expectOne('/services/analyses/preview');
    expect(req.request.body.analysisRequest.algorithm.x).toEqual(['dataset']);
    expect(req.request.body.analysisRequest.algorithm.y).toEqual(['age']);
    expect(req.request.body.analysisRequest.inputdata.variables).toEqual(['age', 'dataset']);
    expect(req.request.body.analysisRequest.preprocessing).toEqual(preprocessingSteps({
      missing_values_handler: {
        strategies: { age: 'drop' },
      },
    }));
    req.flush({ result: { histogram: [] } });
  });

  it('keeps dataset on histogram preview variables and the missing-values drop', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);

    const body = service.buildRequestBody('histogram', ['dataset']);

    expect(body.analysisRequest.algorithm.y).toEqual(['dataset']);
    expect(body.analysisRequest.inputdata.variables).toEqual(['dataset']);
    expect(body.analysisRequest.preprocessing).toEqual(preprocessingSteps({
      missing_values_handler: {
        strategies: { dataset: 'drop' },
      },
    }));
  });

  it('unions the previewed histogram variable with existing pool CDEs', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    service.setVariables([{ code: 'age', label: 'Age' }]);

    const body = service.buildRequestBody('histogram', ['inr']);

    expect(body.analysisRequest.inputdata.variables).toEqual(['age', 'inr']);
    expect(body.analysisRequest.algorithm.y).toEqual(['inr']);
  });

  it('does not apply stored descriptive preprocessing to histogram preview requests without an override', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    service.setAppliedDescriptivePreprocessing({
      missing_values_handler: {
        strategies: { var1: 'mean' },
      },
    });

    const body = service.buildRequestBody('histogram', ['var1']);

    expect(body.analysisRequest.preprocessing).toEqual(preprocessingSteps({
      missing_values_handler: {
        strategies: { var1: 'drop' },
      },
    }));
  });

  it('uses an explicit preprocessing override for histogram preview requests', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    const applied = {
      missing_values_handler: {
        strategies: { var1: 'median' },
      },
    };

    const body = service.buildRequestBody('histogram', ['var1'], null, null, null, null, applied);

    expect(body.analysisRequest.preprocessing).toEqual(preprocessingSteps(applied));
  });

  it('filters applied descriptive preprocessing to histogram y variables only', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    const applied = {
      missing_values_handler: {
        strategies: { age: 'drop', sex: 'drop' },
      },
      outlier_winsorizer: {
        strategies: { age: 'iqr' },
        tails: { age: 'both' },
        folds: { age: 1.5 },
      },
    };

    const body = service.buildRequestBody('histogram', ['age'], null, null, null, null, applied);

    expect(body.analysisRequest.preprocessing).toEqual(preprocessingSteps({
      missing_values_handler: {
        strategies: { age: 'drop' },
      },
      outlier_winsorizer: {
        strategies: { age: 'iqr' },
        tails: { age: 'both' },
        folds: { age: 1.5 },
      },
    }));
  });

  it('skips preprocessing for histogram preview when override is explicitly null', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    service.setAppliedDescriptivePreprocessing({
      missing_values_handler: {
        strategies: { var1: 'mean' },
      },
    });

    const body = service.buildRequestBody('histogram', ['var1'], null, null, null, null, null);

    expect(body.analysisRequest.preprocessing).toBeNull();
  });

  it('does not send validation_datasets for histogram when inputdata spec includes validation_datasets slot', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    const histogram = service.backendAlgorithms()['histogram'];
    service.backendAlgorithms.set({
      ...service.backendAlgorithms(),
      histogram: {
        ...histogram,
        requires_validation_datasets: false,
        inputdata: {
          ...histogram.inputdata,
          validation_datasets: { label: '', desc: '', types: ['text'], required: false },
        },
      },
    });

    const body = service.buildRequestBody('histogram', ['var1']);

    expect(body.analysisRequest.inputdata.validation_datasets).toBeNull();
  });

  it('builds spec-driven inputdata with array roles and validation datasets', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    service.backendAlgorithms.set({
      validation_algo: {
        name: 'validation_algo',
        label: 'Validation Algo',
        description: '',
        requiredVariable: [],
        covariate: [],
        category: 'Mock',
        configSchema: [],
        isDisabled: false,
        requires_validation_datasets: true,
        inputdata: {
          data_model: { label: '', desc: '', types: [] },
          datasets: { label: '', desc: '', types: [] },
          validation_datasets: { label: '', desc: '', types: [] },
          y: { label: '', desc: '', types: ['real'], max_count: 1 },
          x: { label: '', desc: '', types: ['real'] },
          filter: { label: '', desc: '', types: [] },
        },
      } as any,
    });

    service.setVariables([
      { code: 'y1', label: 'Y1', type: 'real' } as any,
      { code: 'x1', label: 'X1', type: 'real' } as any,
    ]);

    const body = service.buildRequestBody('validation_algo', ['y1'], ['x1']);

    expect(body.analysisRequest.inputdata).toEqual(expect.objectContaining({
      data_model: 'dm:1',
      datasets: ['ds1'],
      validation_datasets: ['ds1'],
      variables: ['y1', 'x1'],
      filters: null,
    }));
    expect(body.analysisRequest.algorithm).toEqual(expect.objectContaining({
      y: ['y1'],
      x: ['x1'],
    }));
  });

  it('adds default drop preprocessing for non-describe algorithm requests', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);

    const body = service.buildRequestBody('mock_algo', ['var1'], ['cov1']);

    expect(body.analysisRequest.preprocessing).toEqual(preprocessingSteps({
      missing_values_handler: {
        strategies: {
          var1: 'drop',
          cov1: 'drop',
        },
      },
    }));
  });

  it('keeps dataset in variables and the missing-values drop when it is an algorithm role', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    service.setVariables([
      { code: 'age', label: 'Age' },
      { code: 'dataset', label: 'Dataset Registry origin' },
    ]);

    const body = service.buildRequestBody('mock_algo', ['age'], ['dataset']);

    expect(body.analysisRequest.algorithm.y).toEqual(['age']);
    expect(body.analysisRequest.algorithm.x).toEqual(['dataset']);
    expect(body.analysisRequest.inputdata.variables).toEqual(['age', 'dataset']);
    expect(body.analysisRequest.preprocessing).toEqual(preprocessingSteps({
      missing_values_handler: {
        strategies: { age: 'drop', dataset: 'drop' },
      },
    }));
  });

  it('does not add default preprocessing for describe requests', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);

    const body = service.buildRequestBody('describe', ['var1']);

    expect(body.analysisRequest.preprocessing).toBeNull();
  });

  it('does not add default preprocessing for outlier_report requests', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    service.setVariables([{ code: 'age', label: 'Age', type: 'real' } as any]);

    const body = service.buildRequestBody('outlier_report', ['age']);

    expect(body.analysisRequest.algorithm.name).toBe('outlier_report');
    expect(body.analysisRequest.preprocessing).toBeNull();
  });

  it('excludes histogram, describe, outlier_report, and linear_svm from the algorithm picker', () => {
    const grouped = service.availableGroupedAlgorithms();
    const names = Object.values(grouped).flat().map((algo) => algo.name);

    expect(names).toContain('mock_algo');
    expect(names).not.toContain('histogram');
    expect(names).not.toContain('histogram_sql');
    expect(names).not.toContain('describe');
    expect(names).not.toContain('outlier_report');
    expect(names).not.toContain('linear_svm');
    expect(names).not.toContain('cox_regression_stacked');
  });

  it('attaches structured availability details to grouped algorithms', () => {
    const grouped = service.availableGroupedAlgorithms();
    const mock = Object.values(grouped).flat().find((algo) => algo.name === 'mock_algo');

    expect(mock?.isDisabled).toBe(true);
    expect(mock?.availability?.available).toBe(false);
    expect(mock?.availability?.summary).toBe('Outcome needs at least 1 (none assigned).');
    expect(mock?.availability?.details.find((detail) => detail.role === 'y')).toEqual(expect.objectContaining({
      label: 'Outcome',
      minCount: 1,
      selectedCount: 0,
      satisfied: false,
    }));
  });


  it('keeps the selected algorithm when current selections make it unavailable', () => {
    service.setAlgorithmY([{ code: 'age', label: 'Age', type: 'real' } as any]);
    const selected = service.backendAlgorithms()['mock_algo'];
    service.selectedAlgorithm.set(selected);

    expect(service.isAlgorithmAvailable('mock_algo')).toBe(true);

    service.setAlgorithmY([]);

    expect(service.isAlgorithmAvailable('mock_algo')).toBe(false);
    expect(service.selectedAlgorithm()?.name).toBe('mock_algo');
  });

  it('sends raw descriptive overview requests without preprocessing', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);

    service.loadDescriptiveOverview(['age']).subscribe();

    const req = httpMock.expectOne('/services/analyses/preview');
    expect(req.request.body.analysisRequest.algorithm.name).toBe('describe');
    expect(req.request.body.analysisRequest.preprocessing).toBeNull();
    req.flush({ result: { featurewise: [] } });
  });

  it('keeps dataset on descriptive overview variables when it is in the pool', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    service.setVariables([
      { code: 'age', label: 'Age' },
      { code: 'dataset', label: 'Dataset Registry origin' },
    ]);

    service.loadDescriptiveOverview(['age', 'dataset']).subscribe();

    const req = httpMock.expectOne('/services/analyses/preview');
    expect(req.request.body.analysisRequest.algorithm.y).toEqual(['age', 'dataset']);
    expect(req.request.body.analysisRequest.inputdata.variables).toEqual(['age', 'dataset']);
    req.flush({ result: { featurewise: [] } });
  });

  it('keeps the cohort filter out of the step 0 source snapshot only', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    // A filter on a CDE that is not in the variable pool.
    service.setFilterLogic({ condition: 'AND', rules: [{ field: 'site', operator: 'equal', value: 'A' }] } as any);

    service.loadDescriptiveOverview(['age']).subscribe();
    const rawReq = httpMock.expectOne('/services/analyses/preview');
    expect(rawReq.request.body.analysisRequest.inputdata.filters).not.toBeNull();
    expect(rawReq.request.body.analysisRequest.inputdata.variables).toContain('site');
    rawReq.flush({ result: { featurewise: [] } });

    // Step 0 describes the data as selected: no filter payload, and the filter
    // field is no longer dragged into the input pool.
    service.loadDescriptiveOverview(['age'], null, null, null).subscribe();
    const sourceReq = httpMock.expectOne('/services/analyses/preview');
    expect(sourceReq.request.body.analysisRequest.inputdata.filters).toBeNull();
    expect(sourceReq.request.body.analysisRequest.inputdata.variables).not.toContain('site');
    expect(sourceReq.request.body.analysisRequest.preprocessing).toBeNull();
    sourceReq.flush({ result: { featurewise: [] } });
  });

  it('describes a filter override without touching the stored cohort', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    const stored = { condition: 'AND', rules: [{ field: 'site', operator: 'equal', value: 'A' }] } as any;
    const pending = { condition: 'AND', rules: [{ field: 'score', operator: 'greater', value: 65 }] } as any;
    service.setFilterLogic(stored);

    // The Cohort Filtering preview sends what the editor holds, unapplied.
    service.loadDescriptiveOverview(['age'], null, null, pending).subscribe();
    const pendingReq = httpMock.expectOne('/services/analyses/preview');
    expect(pendingReq.request.body.analysisRequest.inputdata.filters).toEqual(pending);
    expect(pendingReq.request.body.analysisRequest.inputdata.variables).toContain('score');
    expect(pendingReq.request.body.analysisRequest.inputdata.variables).not.toContain('site');
    pendingReq.flush({ result: { featurewise: [] } });

    // An explicit null is "no rules", not "fall back to the store".
    service.loadDescriptiveOverview(['age'], null, null, null).subscribe();
    const clearedReq = httpMock.expectOne('/services/analyses/preview');
    expect(clearedReq.request.body.analysisRequest.inputdata.filters).toBeNull();
    expect(clearedReq.request.body.analysisRequest.inputdata.variables).not.toContain('site');
    clearedReq.flush({ result: { featurewise: [] } });

    // Leaving the override alone keeps the stored cohort.
    service.loadDescriptiveOverview(['age']).subscribe();
    const storedReq = httpMock.expectOne('/services/analyses/preview');
    expect(storedReq.request.body.analysisRequest.inputdata.filters).toEqual(stored);
    storedReq.flush({ result: { featurewise: [] } });

    // Previewing never writes the cohort.
    expect(service.filterLogic()).toEqual(stored);
  });

  it('plots a histogram preview on the overridden cohort', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    service.setFilterLogic({ condition: 'AND', rules: [{ field: 'site', operator: 'equal', value: 'A' }] } as any);
    const pending = { condition: 'AND', rules: [{ field: 'score', operator: 'greater', value: 65 }] } as any;
    const defaultDrop = { missing_values_handler: { strategies: { var1: 'drop' } } };

    const body = service.buildRequestBody(
      'histogram',
      ['var1'],
      null,
      null,
      null,
      null,
      defaultDrop,
      pending
    );

    expect(body.analysisRequest.inputdata.filters).toEqual(pending);
    expect(body.analysisRequest.preprocessing).toEqual(preprocessingSteps(defaultDrop));
  });

  it('forwards the cohort override from getAlgorithmResults to the preview request', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    service.setFilterLogic({ condition: 'AND', rules: [{ field: 'site', operator: 'equal', value: 'A' }] } as any);
    const pending = { condition: 'AND', rules: [{ field: 'score', operator: 'greater', value: 65 }] } as any;

    service.getAlgorithmResults(
      'histogram',
      ['var1'],
      null,
      { missing_values_handler: { strategies: { var1: 'drop' } } },
      pending
    ).subscribe();

    const req = httpMock.expectOne('/services/analyses/preview');
    expect(req.request.body.analysisRequest.inputdata.filters).toEqual(pending);
    req.flush({ result: { histogram: [] } });
  });

  it('sends processed descriptive overview requests with explicit preprocessing', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    const preprocessing = {
      missing_values_handler: {
        strategies: { age: 'mean' },
      },
    };

    service.loadDescriptiveOverview(['age'], preprocessing).subscribe();

    const req = httpMock.expectOne('/services/analyses/preview');
    expect(req.request.body.analysisRequest.preprocessing).toEqual(preprocessingSteps(preprocessing));
    req.flush({ result: { featurewise: [] } });
  });

  it('does not use descriptive preview preprocessing in algorithm requests until it is stored as applied', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);

    service.loadDescriptiveOverview(['age'], {
      missing_values_handler: {
        strategies: { age: 'mean' },
      },
    }).subscribe();
    const previewReq = httpMock.expectOne('/services/analyses/preview');
    previewReq.flush({ result: { featurewise: [] } });

    const body = service.buildRequestBody('mock_algo', ['age']);

    expect(body.analysisRequest.preprocessing).toEqual(preprocessingSteps({
      missing_values_handler: {
        strategies: { age: 'drop' },
      },
    }));
  });

  it('uses applied descriptive preprocessing for later algorithm requests', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    const applied = {
      missing_values_handler: {
        strategies: { age: 'median' },
      },
    };

    service.setAppliedDescriptivePreprocessing(applied);
    const body = service.buildRequestBody('mock_algo', ['age']);

    expect(body.analysisRequest.preprocessing).toEqual(preprocessingSteps(applied));
  });

  it('keeps the drop default ahead of a created column when no missing-value step was applied', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    const creator = {
      new_column_names: ['sex_group'],
      strategy: 'filter_rules',
      rules: { m: { condition: 'AND', rules: [{ id: 'sex', field: 'sex', type: 'string', input: 'select', operator: 'equal', value: '1' }] } },
    };
    setCreators(service, 'categorical_column_creator', [creator]);

    const body = service.buildRequestBody('mock_algo', ['sex_group'], ['age']);
    const steps = body.analysisRequest.preprocessing as AnalysisPreprocessingStep[];

    // The created column is not a CDE, so only the real covariate gets a strategy.
    expect(steps.map((step) => step.name)).toEqual(['missing_values_handler', 'categorical_column_creator']);
    expect(steps[0].parameters).toEqual({ strategies: { age: 'drop' } });
  });

  it('uses applied descriptive preprocessing with multiple preprocessing steps for later algorithm requests', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    const applied = {
      missing_values_handler: {
        strategies: { age: 'drop', sex: 'drop' },
      },
      longitudinal_transformer: {
        visit1: 'BL',
        visit2: 'FL1',
        strategies: {
          age: 'diff',
          sex: 'first',
        },
      },
    };

    service.setAppliedDescriptivePreprocessing(applied);
    const body = service.buildRequestBody('mock_algo', ['age'], ['sex']);

    expect(body.analysisRequest.preprocessing).toEqual(preprocessingSteps(applied));
  });

  it('forwards applied outlier preprocessing together with missing values', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    const applied = {
      missing_values_handler: {
        strategies: { age: 'drop' },
      },
      outlier_winsorizer: {
        strategies: { age: 'iqr' },
        tails: { age: 'both' },
        folds: { age: 1.5 },
      },
    };

    service.setAppliedDescriptivePreprocessing(applied);
    const body = service.buildRequestBody('mock_algo', ['age']);

    expect(body.analysisRequest.preprocessing).toEqual(preprocessingSteps(applied));
  });

  it('summarizes preprocessing with variable labels and human-readable actions', () => {
    const summary = service.formatPreprocessingConfig({
      missing_values_handler: {
        strategies: { gender: 'drop', subjectageyears: 'drop' },
      },
      longitudinal_transformer: {
        visit1: 'BL',
        visit2: 'FL1',
        strategies: {
          gender: 'first',
          subjectageyears: 'diff',
        },
      },
    }, {
      gender: 'Gender',
      subjectageyears: 'Subject Age Years',
    });

    expect(summary).toBe(
      'Missing values: Gender: remove rows, Subject Age Years: remove rows\nLongitudinal transformation: Gender: use first visit, Subject Age Years: difference between visits (BL to FL1)'
    );
    expect(service.formatPreprocessingEntries({
      missing_values_handler: {
        strategies: { gender: 'drop' },
      },
    }, { gender: 'Gender' })).toEqual([
      { label: 'Missing values', value: 'Gender: remove rows', lines: ['Gender: remove rows'] },
    ]);
  });

  it('summarizes outlier winsorizer preprocessing explicitly', () => {
    const summary = service.formatPreprocessingConfig({
      outlier_winsorizer: {
        strategies: { age: 'iqr', bmi: 'quantile' },
        tails: { age: 'both', bmi: 'right' },
        folds: { age: 1.5, bmi: 0.05 },
      },
    }, {
      age: 'Age',
      bmi: 'BMI',
    });

    expect(summary).toBe(
      'Outlier winsorizer: Age: IQR, both tails, fold 1.5; BMI: Quantile, right tail, fold 0.05'
    );
  });

  it('loads outlier report previews with outlier parameters and upstream missing preprocessing', () => new Promise<void>((done) => {
    service.selectedDataModel.set(mockDataModel);
    service.setVariables([
      { code: 'age', label: 'Age', type: 'real' } as any,
      { code: 'bmi', label: 'BMI', type: 'real' } as any,
    ]);
    service.setAlgorithmY([{ code: 'age', label: 'Age', type: 'real' } as any]);
    service.setAlgorithmX([{ code: 'bmi', label: 'BMI', type: 'real' } as any]);

    service.loadOutlierReportPreview(
      ['age', 'bmi'],
      {
        strategies: { age: 'iqr', bmi: 'quantile' },
        tails: { age: 'both', bmi: 'right' },
        folds: { age: 1.5, bmi: 0.05 },
      },
      {
        missing_values_handler: {
          strategies: { age: 'median' },
        },
      }
    ).subscribe((response) => {
      expect(response.result.featurewise).toEqual([]);
      done();
    });

    const req = httpMock.expectOne('/services/analyses/preview');
    expect(req.request.method).toBe('POST');
    expect(req.request.body.analysisRequest.algorithm).toEqual(expect.objectContaining({
      name: 'outlier_report',
      y: ['age'],
      x: ['bmi'],
      parameters: {
        strategies: { age: 'iqr', bmi: 'quantile' },
        tails: { age: 'both', bmi: 'right' },
        folds: { age: 1.5, bmi: 0.05 },
      },
    }));
    expect(req.request.body.analysisRequest.inputdata).toEqual(expect.objectContaining({
      data_model: 'dm:1',
      datasets: [],
      filters: null,
      variables: expect.arrayContaining(['age', 'bmi']),
    }));
    expect(req.request.body.analysisRequest.preprocessing).toEqual(preprocessingSteps({
      missing_values_handler: {
        strategies: { age: 'median' },
      },
    }));
    req.flush({ featurewise: [] });
  }));

  it('keeps nominal variables and numeric covariates in distinct outlier report input roles', () => new Promise<void>((done) => {
    service.selectedDataModel.set(mockDataModel);
    service.setVariables([{ code: 'age', label: 'Age', type: 'real' } as any]);
    service.setAlgorithmY([{ code: 'sex', label: 'Sex', type: 'nominal' } as any]);
    service.setAlgorithmX([{ code: 'age', label: 'Age', type: 'real' } as any]);

    service.loadOutlierReportPreview(
      ['age'],
      {
        strategies: { age: 'iqr' },
        tails: { age: 'both' },
        folds: { age: 1.5 },
      },
    ).subscribe((response) => {
      expect(response.result.featurewise).toEqual([]);
      done();
    });

    const req = httpMock.expectOne('/services/analyses/preview');
    expect(req.request.method).toBe('POST');
    expect(req.request.body.analysisRequest.inputdata).toEqual(expect.objectContaining({
      data_model: 'dm:1',
      datasets: [],
      filters: null,
      variables: ['age'],
    }));
    expect(req.request.body.analysisRequest.algorithm).toEqual(expect.objectContaining({
      y: ['age'],
      x: null,
    }));
    req.flush({ featurewise: [] });
  }));

  it('sends covariate-only outlier report codes through y only', () => new Promise<void>((done) => {
    service.selectedDataModel.set(mockDataModel);
    service.setVariables([{ code: 'age', label: 'Age', type: 'real' } as any]);
    service.setAlgorithmX([{ code: 'age', label: 'Age', type: 'real' } as any]);

    service.loadOutlierReportPreview(
      ['age'],
      {
        strategies: { age: 'iqr' },
        tails: { age: 'both' },
        folds: { age: 1.5 },
      },
    ).subscribe((response) => {
      expect(response.result.featurewise).toEqual([]);
      done();
    });

    const req = httpMock.expectOne('/services/analyses/preview');
    expect(req.request.body.analysisRequest.algorithm).toEqual(expect.objectContaining({
      y: ['age'],
      x: null,
    }));
    req.flush({ featurewise: [] });
  }));

  it('resetStudioStateForGuide restores the default pathology after clearing guide progress', () => {
    const defaultModel: DataModel = {
      ...mockDataModel,
      code: 'stroke',
      label: 'Stroke',
    };
    const alternateModel: DataModel = {
      ...mockDataModel,
      code: 'alternate',
      label: 'Alternate',
    };

    service.crossSectionalModels.set([defaultModel]);
    service.longitudinalModels.set([alternateModel]);
    service.selectedDataModel.set(alternateModel);
    service.setVariables([{ code: 'v1', label: 'V1' } as any]);

    service.resetStudioStateForGuide();

    expect(service.selectedVariables()).toEqual([]);
    expect(service.selectedDataModel()).toEqual(defaultModel);
    expect(service.selectedDatasets()).toEqual(['ds1']);
  });

  it('preselectAllDatasetsForModel selects every dataset enumeration for the pathology', () => {
    const model: DataModel = {
      ...mockDataModel,
      variables: [
        {
          code: 'dataset',
          label: 'Dataset',
          type: 'nominal',
          enumerations: [
            { code: 'ds-a', label: 'Dataset A' },
            { code: 'ds-b', label: 'Dataset B' },
          ],
        } as any,
      ],
      datasets: ['ds-a', 'ds-b'],
    };

    service.preselectAllDatasetsForModel(model);

    expect(service.availableDatasets().map((dataset) => dataset.code)).toEqual(['ds-a', 'ds-b']);
    expect(service.selectedDatasets()).toEqual(['ds-a', 'ds-b']);
  });

  it('clears variables once when datasets become empty, without retriggering', () => {
    service.setSelectedDatasets(['ds1']);
    service.setVariables([{ code: 'age', label: 'Age' } as any]);
    service.setAlgorithmY([{ code: 'age', label: 'Age' } as any]);

    const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
    service.setSelectedDatasets([]);
    TestBed.flushEffects();

    expect(service.selectedVariables()).toEqual([]);
    expect(service.algorithmY()).toEqual([]);
    const resetWarnings = warn.mock.calls.filter((args) =>
      String(args[0]).includes('No datasets selected')
    );
    expect(resetWarnings.length).toBe(1);
  });

  it('resetStudioState clears selections and errors', () => {
    const errorService = TestBed.inject(ErrorService);

    // Arrange
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    service.setVariables([{ code: 'v1', label: 'V1' } as any]);
    errorService.setError('Oops');

    // Act
    service.resetStudioState();

    // Assert
    expect(service.selectedDataModel()).toBeNull();
    expect(service.selectedDatasets()).toEqual([]);
    expect(service.selectedVariables()).toEqual([]);
    expect(errorService.error()).toBeNull();
  });

  it('resetStudioState clears the ordered transformation steps', () => {
    service.upsertTransformation({
      id: 'cat',
      name: 'categorical_column_creator',
      parameters: { new_column_names: ['grp'], rules: {} },
    });

    service.resetStudioState();

    expect(service.appliedTransformations()).toEqual([]);
  });

  it('returns null from runSelectedAlgorithm when no algorithm is selected', () => {
    // Act
    const result = service.runSelectedAlgorithm();

    // Assert
    expect(result).toBeNull();
  });

  it('runs the selected algorithm through the kept-run endpoint', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    service.selectedAlgorithm.set(service.backendAlgorithms()['mock_algo']);
    let response: any;

    service.runSelectedAlgorithm()!.subscribe((res) => (response = res));

    const req = httpMock.expectOne('/services/analyses/runs');
    expect(req.request.method).toBe('POST');
    expect(req.request.body.analysisRequest.algorithm.name).toBe('mock_algo');
    req.flush({ uuid: 'run-1', status: 'success', result: { value: 1 } });
    expect(response).toEqual({ uuid: 'run-1', status: 'success', result: { value: 1 } });
  });

  it('runs describe through the kept-run endpoint so it can be saved too', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    service.setVariables([{ code: 'age', label: 'Age', type: 'real' } as any]);
    service.selectedAlgorithm.set(service.backendAlgorithms()['describe']);

    service.runSelectedAlgorithm()!.subscribe();

    const req = httpMock.expectOne('/services/analyses/runs');
    expect(req.request.body.analysisRequest.algorithm.name).toBe('describe');
    req.flush({ uuid: 'run-describe', status: 'success', result: { featurewise: [] } });
  });

  it('saves the kept run without running the analysis again', () => {
    service.runResult.set({ value: 1 });
    service.runId.set('run-1');

    service.saveRun('My analysis');

    expect(service.isSaving()).toBe(true);
    const req = httpMock.expectOne('/services/analyses');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ runId: 'run-1', name: 'My analysis' });
    req.flush({ uuid: 'analysis-1', shared: false, status: 'success', result: null });

    expect(service.isSaving()).toBe(false);
    expect(service.currentAnalysisUUID()).toBe('analysis-1');
    expect(service.saveSucceeded()).toBe(true);
  });

  it('asks for a fresh run when the kept run has expired', () => {
    service.runResult.set({ value: 1 });
    service.runId.set('run-1');

    service.saveRun('My analysis');
    httpMock
      .expectOne('/services/analyses')
      .flush({ message: 'gone' }, { status: 404, statusText: 'Not Found' });

    expect(service.isSaving()).toBe(false);
    expect(service.saveSucceeded()).toBe(false);
    expect(service.saveError()).toContain('Run the analysis again');
  });

  it('does not save when no run result is on screen', () => {
    service.runId.set('run-1');

    service.saveRun('My analysis');

    httpMock.expectNone('/services/analyses');
    expect(service.saveError()).toContain('Run the analysis');
  });

  it('keeps an algorithm available when multiple filter variables are selected', () => {
    service.setAlgorithmY([{ code: 'age', label: 'Age', type: 'real' } as any]);
    service.setFilters([
      { code: 'age', label: 'Age', type: 'real' } as any,
      { code: 'event_type', label: 'Event Type', type: 'text' } as any,
    ]);

    expect(service.isAlgorithmAvailable('mock_algo')).toBe(true);
  });

  it('coerces numeric parameter strings before building request payloads', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    service.algorithmConfigurations.set({
      mock_algo: { alpha: '0.05' },
    });

    const body = service.buildRequestBody('mock_algo', ['age']);

    expect(body.analysisRequest.algorithm.parameters.alpha).toBe(0.05);
  });

  it('keeps enum select parameter strings even when their schema type is int', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    const algo = service.backendAlgorithms()['mock_algo'];
    service.backendAlgorithms.set({
      ...service.backendAlgorithms(),
      mock_algo: {
        ...algo,
        configSchema: [
          ...algo.configSchema,
          {
            key: 'positive_class',
            label: 'Positive class (y=1)',
            type: 'select',
            types: ['int'],
            enumType: 'input_var_CDE_enums',
            enumSource: ['y'],
            options: [
              { code: '0', label: '0' },
              { code: '1', label: '1' },
              { code: '9', label: '9' },
            ],
          },
        ],
      },
    });
    service.algorithmConfigurations.set({
      mock_algo: { positive_class: '1' },
    });

    const body = service.buildRequestBody('mock_algo', ['acute_treat_evt']);

    expect(body.analysisRequest.algorithm.parameters.positive_class).toBe('1');
  });

  it('omits unset positive_class from analysis request parameters', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    service.algorithmConfigurations.set({
      mock_algo: { alpha: 0.05 },
    });

    const body = service.buildRequestBody('mock_algo', ['acute_treat_evt']);

    expect(body.analysisRequest.algorithm.parameters.positive_class).toBeUndefined();
    expect(body.analysisRequest.algorithm.parameters.alpha).toBe(0.05);
  });

  it('builds binned Mann-Whitney requests with group enum codes and missing-value preprocessing', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    service.backendAlgorithms.set({
      ...service.backendAlgorithms(),
      binned_mann_whitney_u_test: {
        name: 'binned_mann_whitney_u_test',
        label: 'Binned Mann-Whitney U Test',
        description: '',
        inputdata: {
          y: { label: 'Outcome', desc: '', types: ['real', 'int'], required: true, max_count: 1 },
          x: { label: 'Grouping variable', desc: '', types: ['text'], stattypes: ['nominal'], required: true, max_count: 1 },
        },
        configSchema: [
          { key: 'alt_hypothesis', label: 'Alternative hypothesis', type: 'select', options: ['two-sided', 'less', 'greater'], required: true },
          { key: 'groupA', label: 'Group A', type: 'select', types: ['text', 'int'], enumType: 'input_var_CDE_enums', enumSource: ['x'], required: true, options: [
            { code: '0', label: 'Control' },
            { code: '1', label: 'Case' },
          ] },
          { key: 'groupB', label: 'Group B', type: 'select', types: ['text', 'int'], enumType: 'input_var_CDE_enums', enumSource: ['x'], required: true, options: [
            { code: '0', label: 'Control' },
            { code: '1', label: 'Case' },
          ] },
          { key: 'num_bins', label: 'Number of bins', type: 'number', types: ['int'], required: false, default: 40, min: 2, max: 200 },
        ],
        requiredVariable: ['real', 'int'],
        covariate: ['text'],
        category: 'Statistical Tests',
        preprocessing: [],
        required_preprocessing: ['missing_values_handler'],
        isDisabled: false,
      } as any,
    });
    service.algorithmConfigurations.set({
      binned_mann_whitney_u_test: {
        alt_hypothesis: 'two-sided',
        groupA: 'Control',
        groupB: { code: '1', label: 'Case' },
        num_bins: '40',
      },
    });

    const body = service.buildRequestBody('binned_mann_whitney_u_test', ['age'], ['sex']);

    expect(body.analysisRequest.algorithm.name).toBe('binned_mann_whitney_u_test');
    expect(body.analysisRequest.algorithm.y).toEqual(['age']);
    expect(body.analysisRequest.algorithm.x).toEqual(['sex']);
    expect(body.analysisRequest.algorithm.parameters).toEqual({
      alt_hypothesis: 'two-sided',
      groupA: '0',
      groupB: '1',
      num_bins: 40,
    });
    expect(body.analysisRequest.preprocessing).toEqual(preprocessingSteps({
      missing_values_handler: {
        strategies: {
          age: 'drop',
          sex: 'drop',
        },
      },
    }));
  });

  it('keeps enum multi-select parameter values as strings even when their schema type is int', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    const algo = service.backendAlgorithms()['mock_algo'];
    service.backendAlgorithms.set({
      ...service.backendAlgorithms(),
      mock_algo: {
        ...algo,
        configSchema: [
          ...algo.configSchema,
          {
            key: 'category_order',
            label: 'Category order',
            type: 'multi-select',
            types: ['int'],
            enumType: 'input_var_CDE_enums',
            enumSource: ['y'],
            options: [
              { code: '0', label: '0' },
              { code: '1', label: '1' },
              { code: '9', label: '9' },
            ],
          },
        ],
      },
    });
    service.algorithmConfigurations.set({
      mock_algo: { category_order: ['0', '1', '9'] },
    });

    const body = service.buildRequestBody('mock_algo', ['acute_treat_evt']);

    expect(body.analysisRequest.algorithm.parameters.category_order).toEqual(['0', '1', '9']);
  });

  it('hydrates edit state with filters and applied preprocessing from backend analysis', () => {
    const filters = {
      condition: 'AND' as const,
      rules: [
        {
          id: 'site',
          field: 'site',
          type: 'string' as const,
          input: 'select' as const,
          operator: 'equal',
          value: 'athens',
        },
      ],
      valid: true,
    };
    const preprocessing = {
      missing_values_handler: {
        strategies: {
          age: 'median',
          sex: 'drop',
        },
      },
    };

    service.hydrateFromBackendAnalysis({
      uuid: 'exp-1',
      name: 'Saved analysis',
      created: '',
      finished: '',
      shared: true,
      viewed: false,
      status: 'success',
      analysisRequest: {
        inputdata: {
          data_model: 'dm:1',
          datasets: ['ds1'],
          variables: ['age', 'sex'],
          filters,
        },
        preprocessing: preprocessingSteps(preprocessing)!,
        algorithm: {
          name: 'mock_algo',
          y: ['age'],
          x: ['sex'],
          parameters: { alpha: 0.01 },
        },
      },
      createdBy: {
        username: 'user',
        fullname: 'User',
        email: 'user@example.org',
        subjectId: 'subject',
        agreeNDA: true,
      },
    });

    const req = httpMock.expectOne('/services/data-models');
    req.flush([mockDataModel]);

    expect(service.selectedDataModel()?.code).toBe('dm');
    expect(service.selectedDatasets()).toEqual(['ds1']);
    // Pool holds the unified y + x CDEs.
    expect(service.selectedVariables().map((variable) => variable.code)).toEqual(['age', 'sex']);
    expect(service.algorithmY().map((variable) => variable.code)).toEqual(['age']);
    expect(service.algorithmX().map((variable) => variable.code)).toEqual(['sex']);
    expect(service.selectedFilters().map((variable) => variable.code)).toEqual(['site']);
    expect(service.filterLogic()).toEqual(filters);
    expect(service.algorithmConfigurations()['mock_algo']).toEqual({ alpha: 0.01 });
    expect(service.appliedPreprocessingConfig()).toEqual(preprocessing);
    expect(service.isShared()).toBe(true);

    // A column created after loading must reach the run: the saved preprocessing
    // must not shadow the shared applied config.
    const creator = {
      new_column_names: ['sex_group'],
      strategy: 'filter_rules',
      rules: { m: { condition: 'AND', rules: [{ id: 'sex', field: 'sex', type: 'string', input: 'select', operator: 'equal', value: '1' }] } },
    };
    setCreators(service, 'categorical_column_creator', [creator]);
    const steps = service.buildRequestBody('mock_algo').analysisRequest.preprocessing as AnalysisPreprocessingStep[];
    expect(steps.find((step) => step.name === 'categorical_column_creator')?.parameters).toEqual(creator);
  });

  it('keeps y/x roles separated from the pool when a variable is added to the pool', () => {
    service.setAlgorithmY([{ code: 'age', label: 'Age' }]);
    service.setAlgorithmX([{ code: 'sex', label: 'Sex' }]);

    // Adding a new pool item does not assign it to either role.
    service.setVariables([
      { code: 'age', label: 'Age' },
      { code: 'sex', label: 'Sex' },
      { code: 'bmi', label: 'BMI' },
    ]);

    expect(service.selectedVariables().map((v) => v.code)).toEqual(['age', 'sex', 'bmi']);
    expect(service.algorithmY().map((v) => v.code)).toEqual(['age']);
    expect(service.algorithmX().map((v) => v.code)).toEqual(['sex']);
  });

  it('exposes the created transformation column in the assignable pool but not in inputdata.variables', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    service.setVariables([{ code: 'age', label: 'Age' }]);
    service.setAlgorithmY([{ code: 'age', label: 'Age' }]);
    setCreators(service, 'categorical_column_creator', [{
      new_column_names: ['derived_col'],
      rules: { A: {}, B: {} },
      default_enumeration: 'A',
    }]);
    service.setAlgorithmX([{ code: 'derived_col', label: 'derived_col' }]);

    const assignable = service.algorithmAssignableVariables();
    const created = assignable.find((v) => v.code === 'derived_col');
    expect(created).toBeTruthy();
    expect(created?.isCreatedColumn).toBe(true);
    expect(created?.enumerations).toEqual([
      { code: 'A', label: 'A' },
      { code: 'B', label: 'B' },
    ]);

    const body = service.buildRequestBody('mock_algo');
    expect(body.analysisRequest.algorithm.y).toEqual(['age']);
    expect(body.analysisRequest.algorithm.x).toEqual(['derived_col']);
    // Derived column codes are stripped from the source CDE list.
    expect(body.analysisRequest.inputdata.variables).toEqual(['age']);
    expect(body.analysisRequest.inputdata.variables).not.toContain('derived_col');
  });

  it('sends two applied creators as two steps of the same name', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    service.setVariables([
      { code: 'mrs', label: 'mrs' },
      { code: 'age', label: 'Age' },
    ]);
    service.setAlgorithmY([{ code: 'age', label: 'Age' }]);
    const good = {
      new_column_names: ['mrs_good_outcome'],
      strategy: 'filter_rules',
      rules: {
        good: {
          condition: 'AND',
          rules: [{ id: 'mrs-le-2', field: 'mrs', type: 'real', input: 'number', operator: '<=', value: 2 }],
        },
      },
    };
    const bad = {
      new_column_names: ['mrs_bad_outcome'],
      strategy: 'filter_rules',
      rules: {
        bad: {
          condition: 'AND',
          rules: [{ id: 'mrs-gt-2', field: 'mrs', type: 'real', input: 'number', operator: '>', value: 2 }],
        },
      },
      default_enumeration: 'unknown',
    };

    setCreators(service, 'categorical_column_creator', [good, bad]);

    // Two or more creators persist as an ordered array under the one config key.
    expect(service.appliedPreprocessingConfig()?.['categorical_column_creator']).toEqual([good, bad]);

    service.setAlgorithmX([
      { code: 'mrs_good_outcome', label: 'mrs_good_outcome', isCreatedColumn: true },
      { code: 'mrs_bad_outcome', label: 'mrs_bad_outcome', isCreatedColumn: true },
    ]);

    // Every derived column is assignable.
    expect(service.algorithmAssignableVariables().map((v) => v.code))
      .toEqual(['mrs', 'age', 'mrs_good_outcome', 'mrs_bad_outcome']);

    const body = service.buildRequestBody('mock_algo');
    const creators = (body.analysisRequest.preprocessing as AnalysisPreprocessingStep[])
      .filter((step) => step.name === 'categorical_column_creator');
    // The engine takes the repeated step name in draft order.
    expect(creators.map((step) => step.parameters['new_column_names'])).toEqual([
      ['mrs_good_outcome'],
      ['mrs_bad_outcome'],
    ]);
    expect(creators[1].parameters['default_enumeration']).toBe('unknown');

    expect(body.analysisRequest.algorithm.y).toEqual(['age']);
    expect(body.analysisRequest.algorithm.x).toEqual(['mrs_good_outcome', 'mrs_bad_outcome']);
    // Both derived codes are stripped from the source CDE list; their rule
    // sources are still sent.
    expect(body.analysisRequest.inputdata.variables).toEqual(['mrs', 'age']);
  });

  it('keeps a stored cohort filter tree exactly as stored', () => {
    service.hydrateFromBackendAnalysis({
      uuid: 'exp-filter-shape',
      name: 'Saved cohort',
      created: '',
      finished: '',
      shared: false,
      viewed: false,
      status: 'success',
      analysisRequest: {
        inputdata: {
          data_model: 'dm:1',
          datasets: ['ds1'],
          filters: {
            condition: 'AND',
            rules: [
              { id: 'sex', field: 'sex', operator: 'in', value: ['1', '2'], type: 'string' },
              // Stored without its value key; the reference filter client sends null for these.
              { id: 'age', field: 'age', operator: 'is_not_null', type: 'integer' },
            ],
          },
          variables: ['sex', 'age'],
        },
        preprocessing: null,
        algorithm: { name: 'mock_algo', y: ['age'], x: ['sex'], parameters: {} },
      },
    } as any);
    httpMock.expectOne('/services/data-models').flush([mockDataModel]);

    // Loading never rewrites or fills in a stored rule…
    expect((service.filterLogic()?.rules as any[])[0])
      .toEqual(expect.objectContaining({ field: 'sex', operator: 'in', value: ['1', '2'] }));
    // …including a unary rule whose own client omitted the value key.
    expect((service.filterLogic()?.rules as any[])[1])
      .toEqual(expect.objectContaining({ field: 'age', operator: 'is_not_null', type: 'integer' }));
    expect('value' in ((service.filterLogic()?.rules as any[])[1])).toBe(false);

    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    service.setVariables([
      { code: 'sex', label: 'Sex' },
      { code: 'age', label: 'Age' },
    ]);
    service.setAlgorithmY([{ code: 'age', label: 'Age' }]);
    service.setAlgorithmX([{ code: 'sex', label: 'Sex' }]);

    const sentRules = service.buildRequestBody('mock_algo').analysisRequest.inputdata.filters.rules as any[];
    expect(sentRules[0].value).toEqual(['1', '2']);
    expect('value' in sentRules[1]).toBe(false);
  });

  it('hydrates every saved creator step, not just the last one with that name', () => {
    const good = { new_column_names: ['mrs_good_outcome'], strategy: 'filter_rules', rules: { good: {} } };
    const bad = { new_column_names: ['mrs_bad_outcome'], strategy: 'filter_rules', rules: { bad: {} } };

    service.hydrateFromBackendAnalysis({
      uuid: 'exp-derived-pair',
      name: 'Saved analysis',
      created: '',
      finished: '',
      shared: false,
      viewed: false,
      status: 'success',
      analysisRequest: {
        inputdata: {
          data_model: 'dm:1',
          datasets: ['ds1'],
          variables: ['age'],
        },
        preprocessing: [
          { name: 'categorical_column_creator', parameters: good },
          { name: 'categorical_column_creator', parameters: bad },
        ],
        algorithm: {
          name: 'mock_algo',
          y: ['age'],
          x: ['mrs_good_outcome', 'mrs_bad_outcome'],
          parameters: {},
        },
      },
      createdBy: {
        username: 'user',
        fullname: 'User',
        email: 'user@example.org',
        subjectId: 'subject',
        agreeNDA: true,
      },
    });

    const req = httpMock.expectOne('/services/data-models');
    req.flush([mockDataModel]);

    // Repeated steps of the same name collect into an array so the edit form
    // can rebuild both cards.
    expect(service.appliedPreprocessingConfig()?.['categorical_column_creator']).toEqual([good, bad]);
    expect(service.algorithmAssignableVariables().map((v) => v.code))
      .toEqual(['age', 'mrs_good_outcome', 'mrs_bad_outcome']);
  });

  it('includes unassigned pool CDEs used as transformation sources in inputdata.variables', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    service.setVariables([
      { code: 'mrs', label: 'mrs' },
      { code: 'age', label: 'Age' },
    ]);
    service.setAlgorithmY([{ code: 'age', label: 'Age' }]);
    setCreators(service, 'categorical_column_creator', [{
      new_column_names: ['mrs_good_outcome'],
      strategy: 'filter_rules',
      rules: {
        good: {
          condition: 'AND',
          rules: [{ id: 'mrs', field: 'mrs', type: 'real', input: 'number', operator: '<=', value: 2 }],
        },
      },
    }]);
    service.setAlgorithmX([{ code: 'mrs_good_outcome', label: 'mrs_good_outcome' }]);

    const body = service.buildRequestBody('mock_algo');
    // 'mrs' is in the pool and referenced by the transformation rule filters, so
    // it must be sent as a source CDE even though it is not assigned to y/x.
    expect(body.analysisRequest.inputdata.variables).toEqual(['mrs', 'age']);
    expect(body.analysisRequest.inputdata.variables).not.toContain('mrs_good_outcome');
    expect(body.analysisRequest.algorithm.y).toEqual(['age']);
    expect(body.analysisRequest.algorithm.x).toEqual(['mrs_good_outcome']);
  });

  it('drops a renamed created column from roles when the transformation code changes', () => {
    service.selectedDataModel.set(mockDataModel);
    service.setSelectedDatasets(['ds1']);
    service.setVariables([{ code: 'age', label: 'Age' }]);
    service.setAlgorithmY([{ code: 'age', label: 'Age' }]);
    setCreators(service, 'categorical_column_creator', [{
      new_column_names: ['old_col'],
      rules: { A: {} },
      default_enumeration: 'A',
    }]);
    // The role UI assigns the live transformation node (isCreatedColumn: true).
    service.setAlgorithmX([{ code: 'old_col', label: 'old_col', isCreatedColumn: true }]);

    expect(service.algorithmX().map((v) => v.code)).toEqual(['old_col']);

    // Renaming the created column makes the old code unassignable, so it is
    // pruned from the x role automatically.
    setCreators(service, 'categorical_column_creator', [{
      new_column_names: ['new_col'],
      rules: { A: {} },
      default_enumeration: 'A',
    }]);

    expect(service.algorithmX()).toEqual([]);
    expect(service.algorithmY().map((v) => v.code)).toEqual(['age']);
  });

  it('hydrates saved y/x roles including a derived code as a synthetic node', () => {
    service.hydrateFromBackendAnalysis({
      uuid: 'exp-derived',
      name: 'Saved analysis',
      created: '',
      finished: '',
      shared: false,
      viewed: false,
      status: 'success',
      analysisRequest: {
        inputdata: {
          data_model: 'dm:1',
          datasets: ['ds1'],
          variables: ['age', 'sex', 'derived_col'],
        },
        preprocessing: null,
        algorithm: {
          name: 'mock_algo',
          y: ['age'],
          x: ['derived_col'],
          parameters: {},
        },
      },
      createdBy: {
        username: 'user',
        fullname: 'User',
        email: 'user@example.org',
        subjectId: 'subject',
        agreeNDA: true,
      },
    });

    const req = httpMock.expectOne('/services/data-models');
    req.flush([mockDataModel]);

    // Only real CDEs populate the variables-panel pool; the derived code is a
    // synthetic assignable role node, not a pool member. Real CDEs saved in
    // inputdata.variables (here 'sex') are restored to the pool too, even when
    // they are not assigned to y/x.
    expect(service.selectedVariables().map((v) => v.code)).toEqual(['age', 'sex']);
    expect(service.algorithmY().map((v) => v.code)).toEqual(['age']);
    expect(service.algorithmX().map((v) => v.code)).toEqual(['derived_col']);
    expect(service.algorithmX()[0]?.isCreatedColumn).toBe(true);
    expect(service.algorithmAssignableVariables().map((v) => v.code)).toEqual(['age', 'sex', 'derived_col']);
  });

  it('gives a hydrated created-column role the categories of its live creator', () => {
    const rule = (operator: string) => ({
      condition: 'AND', rules: [{ id: 'age', field: 'age', type: 'integer', input: 'number', operator, value: 60 }],
    });
    service.hydrateFromBackendAnalysis({
      uuid: 'exp-created',
      name: 'Saved analysis',
      created: '',
      finished: '',
      shared: false,
      viewed: false,
      status: 'success',
      analysisRequest: {
        inputdata: { data_model: 'dm:1', datasets: ['ds1'], variables: ['age'] },
        preprocessing: preprocessingSteps({
          categorical_column_creator: {
            new_column_names: ['old'], strategy: 'filter_rules', rules: { '0': rule('less'), '1': rule('greater_or_equal') },
          },
        }),
        algorithm: { name: 'mock_algo', y: ['old'], x: ['age'], parameters: {} },
      },
      createdBy: {
        username: 'user',
        fullname: 'User',
        email: 'user@example.org',
        subjectId: 'subject',
        agreeNDA: true,
      },
    });
    httpMock.expectOne('/services/data-models').flush([mockDataModel]);

    // The saved y code carries no categories; they come from the creator config.
    expect(service.algorithmY()[0].enumerations.map((e: any) => e.code)).toEqual(['0', '1']);

    // Renaming a category later is reflected in the assigned role too.
    setCreators(service, 'categorical_column_creator', [{
      new_column_names: ['old'], strategy: 'filter_rules', rules: { young: rule('less'), older: rule('greater_or_equal') }, default_enumeration: 'na',
    }]);
    expect(service.algorithmY()[0].enumerations.map((e: any) => e.code)).toEqual(['young', 'older', 'na']);
  });

  it('removes an item from the pool and prunes it from assigned y/x roles', () => {
    service.setAlgorithmY([{ code: 'age', label: 'Age' }]);
    service.setAlgorithmX([{ code: 'sex', label: 'Sex' }]);
    service.setVariables([
      { code: 'age', label: 'Age' },
      { code: 'sex', label: 'Sex' },
    ]);

    // Removing 'sex' from the pool should prune it from algorithmX.
    service.setVariables([{ code: 'age', label: 'Age' }]);

    expect(service.algorithmY().map((v) => v.code)).toEqual(['age']);
    expect(service.algorithmX()).toEqual([]);
  });

  describe('standard_scaler preprocessing', () => {
    it('resolves scaled columns into the assignable pool as numerical created columns', () => {
      setCreators(service, 'standard_scaler', [scalerParameters(['age', 'sex'], ['age_scaled', 'sex_scaled'])]);

      const created = service.algorithmAssignableVariables().filter((variable) => variable.isCreatedColumn);
      expect(created.map((variable) => variable.code)).toEqual(['age_scaled', 'sex_scaled']);
      // The list-referenced count (source_variables) expands one REAL column per source.
      expect(created.every((variable) => variable.type === 'real')).toBe(true);
    });

    it('types nodes numerically when the list count is incomplete (resolver returns null)', () => {
      setCreators(service, 'standard_scaler', [{ source_variables: [], new_column_names: ['orphan_scaled'] }]);

      const node = service.algorithmAssignableVariables().find((variable) => variable.code === 'orphan_scaled');
      expect(node?.isCreatedColumn).toBe(true);
      expect(node?.type).toBe('real');
    });

    it('keeps the step in the request body and sends its CDE sources as inputdata variables', () => {
      service.selectedDataModel.set(mockDataModel);
      service.setSelectedDatasets(['ds1']);
      setCreators(service, 'standard_scaler', [scalerParameters(['age'], ['age_scaled'])]);

      const body = service.buildRequestBody('mock_algo');
      const step = body.analysisRequest.preprocessing?.find(
        (entry: AnalysisPreprocessingStep) => entry.name === 'standard_scaler',
      );
      expect(step?.parameters).toEqual({ source_variables: ['age'], new_column_names: ['age_scaled'] });
      expect(body.analysisRequest.inputdata.variables).toEqual(expect.arrayContaining(['age']));
    });

    it('reads the applied step back through the name-keyed config view', () => {
      setCreators(service, 'standard_scaler', [scalerParameters(['age'], ['age_scaled'])]);

      expect(service.appliedPreprocessingConfig()?.['standard_scaler'])
        .toEqual([{ source_variables: ['age'], new_column_names: ['age_scaled'] }]);
    });

    it('emits repeated scaler steps in order', () => {
      service.selectedDataModel.set(mockDataModel);
      service.setSelectedDatasets(['ds1']);
      setCreators(service, 'standard_scaler', [
        scalerParameters(['age'], ['age_scaled']),
        scalerParameters(['sex'], ['sex_scaled']),
      ]);

      const body = service.buildRequestBody('mock_algo');
      const steps = (body.analysisRequest.preprocessing as AnalysisPreprocessingStep[]).filter(
        (entry) => entry.name === 'standard_scaler',
      );
      expect(steps.map((entry) => entry.parameters)).toEqual([
        { source_variables: ['age'], new_column_names: ['age_scaled'] },
        { source_variables: ['sex'], new_column_names: ['sex_scaled'] },
      ]);
    });

    it('blocks replacing an upstream step while a scaler reads its column', () => {
      service.upsertTransformation({
        id: 'pca-1',
        name: 'pca_column_creator',
        parameters: { new_column_names: ['pca_pc1'], n_components: 1, variables: ['age'] },
      });
      service.upsertTransformation({
        id: 'scaler-1',
        name: 'standard_scaler',
        parameters: { source_variables: ['pca_pc1'], new_column_names: ['pca_pc1_scaled'] },
      });

      // Keeping the output is fine...
      expect(service.outputsInUse('pca-1', ['pca_pc1'])).toEqual([]);
      // ...dropping it is not: the scaler reads pca_pc1 through source_variables.
      expect(service.outputsInUse('pca-1', [])).toEqual(['pca_pc1']);

      // Replacing the upstream step without its output is refused; the store is unchanged.
      const before = service.appliedTransformations();
      const accepted = service.upsertTransformation({
        id: 'pca-1',
        name: 'pca_column_creator',
        parameters: { new_column_names: [], n_components: 0, variables: [] },
      });
      expect(accepted).toBe(false);
      expect(service.appliedTransformations()).toBe(before);

      // The scaler's own column has no dependents, so it is never blocked.
      expect(service.outputsInUse('scaler-1', [])).toEqual([]);
    });

    it('never drops rows for scaler sources, even when no CDE variable is in the roles', () => {
      service.selectedDataModel.set(mockDataModel);
      service.setSelectedDatasets(['ds1']);
      setCreators(service, 'standard_scaler', [scalerParameters(['age'], ['age_scaled'])]);
      // The only outcome is a created column. The scaler reads its source CDE `age`, but
      // exaflow fits it NaN-aware per source, so no `drop` strategy is injected: the run
      // carries no handler, and regressions that require one are rejected by exaflow
      // instead of silently dropping rows.
      service.setAlgorithmY([{ code: 'age_scaled', label: 'age_scaled', isCreatedColumn: true }]);

      const body = service.buildRequestBody('mock_algo');
      const steps = body.analysisRequest.preprocessing as AnalysisPreprocessingStep[];
      expect(steps.map((step) => step.name)).toContain('standard_scaler');
      expect(steps.some((step) => step.name === 'missing_values_handler')).toBe(false);
      // The source CDE still reaches inputdata.variables for the step's parameter enum.
      expect(body.analysisRequest.inputdata.variables).toEqual(expect.arrayContaining(['age']));
    });

    it('keeps the drop default for CDE roles but never for scaler sources', () => {
      service.selectedDataModel.set(mockDataModel);
      service.setSelectedDatasets(['ds1']);
      setCreators(service, 'standard_scaler', [scalerParameters(['age'], ['age_scaled'])]);
      service.setAlgorithmY([{ code: 'age_scaled', label: 'age_scaled', isCreatedColumn: true }]);
      service.setAlgorithmX([{ code: 'sex', label: 'Sex' }]);

      const body = service.buildRequestBody('mock_algo');
      const handler = (body.analysisRequest.preprocessing as AnalysisPreprocessingStep[]).find(
        (step) => step.name === 'missing_values_handler',
      );
      // `sex` is a CDE role and keeps the drop default; the scaler's source `age` gets no
      // strategy: dropping its rows would change the fitted distributions (exaflow's scaler
      // ignores missing values per source while fitting).
      expect(handler?.parameters).toEqual({ strategies: { sex: 'drop' } });
    });

    it('keeps an explicit missing-values strategy selected for a scaler source', () => {
      service.selectedDataModel.set(mockDataModel);
      service.setSelectedDatasets(['ds1']);
      setCreators(service, 'standard_scaler', [scalerParameters(['age'], ['age_scaled'])]);
      // Selected on the experiment: `mean` for the source CDE. The drop default must not override it.
      service.setAppliedDescriptivePreprocessing({
        missing_values_handler: { strategies: { age: 'mean' } },
      });
      service.setAlgorithmY([{ code: 'age_scaled', label: 'age_scaled', isCreatedColumn: true }]);

      const body = service.buildRequestBody('mock_algo');
      const handler = (body.analysisRequest.preprocessing as AnalysisPreprocessingStep[]).find(
        (step) => step.name === 'missing_values_handler',
      );
      expect(handler?.parameters).toEqual({ strategies: { age: 'mean' } });
    });

    it('includes standard_scaler source CDEs in transformationSourceCodesForInput', () => {
      service.selectedDataModel.set(mockDataModel);
      service.setSelectedDatasets(['ds1']);
      setCreators(service, 'standard_scaler', [scalerParameters(['age', 'sex'], ['age_scaled', 'sex_scaled'])]);

      // The preview's input-variable collector must list every scaler source that can gain a
      // missing-values strategy, or the handler would reference a variable absent from inputdata.
      expect(service.transformationSourceCodesForInput()).toEqual(['age', 'sex']);
    });

    it('excludes a chained scaler source that is a created column and keeps the handler first', () => {
      service.selectedDataModel.set(mockDataModel);
      service.setSelectedDatasets(['ds1']);
      service.upsertTransformation({
        id: 'pca-1',
        name: 'pca_column_creator',
        parameters: { new_column_names: ['pca_pc1'], n_components: 1, variables: ['age'] },
      });
      service.upsertTransformation({
        id: 'scaler-1',
        name: 'standard_scaler',
        parameters: { source_variables: ['pca_pc1'], new_column_names: ['pca_pc1_scaled'] },
      });
      service.setAlgorithmY([{ code: 'pca_pc1_scaled', label: 'pca_pc1_scaled', isCreatedColumn: true }]);

      const body = service.buildRequestBody('mock_algo');
      const steps = body.analysisRequest.preprocessing as AnalysisPreprocessingStep[];
      const handlerIndex = steps.findIndex((step) => step.name === 'missing_values_handler');
      const pcaIndex = steps.findIndex((step) => step.name === 'pca_column_creator');
      const scalerIndex = steps.findIndex((step) => step.name === 'standard_scaler');
      // Handler precedes both creators, and only the real CDE `age` gets a strategy: the
      // scaler reads `pca_pc1`, a created column, which exaflow rejects as a strategy target.
      expect(handlerIndex).toBeGreaterThanOrEqual(0);
      expect(handlerIndex).toBeLessThan(pcaIndex);
      expect(handlerIndex).toBeLessThan(scalerIndex);
      expect(steps[handlerIndex].parameters).toEqual({ strategies: { age: 'drop' } });
    });
  });

  describe('created-column role pruning', () => {
    const createdRole = (code: string) => [{ code, label: code, isCreatedColumn: true }];

    it('drops a created-column role when its transformation step is removed', () => {
      setCreators(service, 'standard_scaler', [scalerParameters(['age'], ['age_scaled'])]);
      service.setAlgorithmY(createdRole('age_scaled'));

      expect(service.algorithmY().map((variable) => variable.code)).toContain('age_scaled');

      service.removeTransformation('standard_scaler-0');

      expect(service.algorithmY()).toEqual([]);
      expect(service.algorithmAssignableVariables().map((variable) => variable.code)).not.toContain('age_scaled');
    });

    it('drops created-column roles when every transformation step is cleared', () => {
      setCreators(service, 'standard_scaler', [scalerParameters(['age'], ['age_scaled'])]);
      service.setAlgorithmX(createdRole('age_scaled'));

      service.clearTransformations();

      expect(service.algorithmX()).toEqual([]);
    });

    it('drops a created-column role when an upsert stops writing it', () => {
      setCreators(service, 'standard_scaler', [scalerParameters(['age'], ['age_scaled'])]);
      service.setAlgorithmY(createdRole('age_scaled'));

      const accepted = service.upsertTransformation({
        id: 'standard_scaler-0',
        name: 'standard_scaler',
        parameters: { source_variables: ['age'], new_column_names: [] },
      });

      expect(accepted).toBe(true);
      expect(service.algorithmY()).toEqual([]);
    });

    it('keeps CDE roles when a transformation step is removed', () => {
      service.setVariables([{ code: 'age', label: 'Age' }]);
      setCreators(service, 'standard_scaler', [scalerParameters(['age'], ['age_scaled'])]);
      service.setAlgorithmY([{ code: 'age', label: 'Age' }]);

      service.removeTransformation('standard_scaler-0');

      expect(service.algorithmY().map((variable) => variable.code)).toEqual(['age']);
    });

    it('keeps hydrated created-column roles of a saved analysis without transformation steps', () => {
      service.setAlgorithmY(createdRole('ghost_scaled'));

      service.setVariables([{ code: 'age', label: 'Age' }]);

      expect(service.algorithmY().map((variable) => variable.code)).toContain('ghost_scaled');
    });
  });

  describe('transformation cascade on variable removal', () => {
    const kmeansStep = (variables: string[]) => ({
      id: 'kmeans-1',
      name: 'kmeans_cluster_creator' as CreatorName,
      parameters: {
        variables,
        k: 2,
        enumeration_prefix: 'cluster_',
        new_column_names: ['kmeans_cluster'],
      },
    });

    it('removes a kmeans step and its dependents when a cluster variable leaves the pool', () => {
      service.setVariables([
        { code: 'age', label: 'Age' } as any,
        { code: 'bmi', label: 'BMI' } as any,
      ]);
      service.upsertTransformation(kmeansStep(['age', 'bmi']));
      service.upsertTransformation({
        id: 'scaler-cluster',
        name: 'standard_scaler',
        parameters: { source_variables: ['kmeans_cluster'], new_column_names: ['cluster_scaled'] },
      });
      service.upsertTransformation({
        id: 'scaler-age',
        name: 'standard_scaler',
        parameters: { source_variables: ['age'], new_column_names: ['age_scaled'] },
      });
      service.setAlgorithmX([{ code: 'age_scaled', label: 'age_scaled', isCreatedColumn: true }]);

      // Removing 'bmi' invalidates the kmeans step; the scaler reading its created
      // column goes with it. The unrelated 'age' scaler survives, with its created
      // column still assignable and assigned to x.
      service.setVariables([{ code: 'age', label: 'Age' } as any]);

      expect(service.appliedTransformations().map((step) => step.id)).toEqual(['scaler-age']);
      expect(service.algorithmX().map((variable) => variable.code)).toEqual(['age_scaled']);
      const persisted = JSON.parse(sessionStorage.getItem('__applied_transformations__') ?? '[]');
      expect(persisted.map((step: any) => step.id)).toEqual(['scaler-age']);
    });

    it('keeps every step when the removed variable is not a source', () => {
      service.setVariables([
        { code: 'age', label: 'Age' } as any,
        { code: 'site', label: 'Site' } as any,
      ]);
      service.upsertTransformation(kmeansStep(['age']));
      const before = service.appliedTransformations();

      service.setVariables([{ code: 'age', label: 'Age' } as any]);

      expect(service.appliedTransformations()).toBe(before);
    });

    it('keeps every step when variables are only added or reordered', () => {
      service.setVariables([{ code: 'age', label: 'Age' } as any]);
      service.upsertTransformation(kmeansStep(['age']));
      const before = service.appliedTransformations();

      service.setVariables([
        { code: 'bmi', label: 'BMI' } as any,
        { code: 'age', label: 'Age' } as any,
      ]);

      expect(service.appliedTransformations()).toBe(before);
    });

    it('removes sourced steps when the pool is cleared and keeps source-free steps', () => {
      service.setVariables([{ code: 'age', label: 'Age' } as any]);
      service.upsertTransformation(kmeansStep(['age']));
      service.upsertTransformation({
        id: 'cat-1',
        name: 'categorical_column_creator',
        parameters: { new_column_names: ['grp'], strategy: 'filter_rules', rules: {} },
      });

      service.setVariables([]);

      expect(service.appliedTransformations().map((step) => step.id)).toEqual(['cat-1']);
    });

    it('removes a categorical step when a rule field leaves the pool', () => {
      service.setVariables([
        { code: 'sex', label: 'Sex' } as any,
        { code: 'age', label: 'Age' } as any,
      ]);
      service.upsertTransformation({
        id: 'cat-1',
        name: 'categorical_column_creator',
        parameters: {
          new_column_names: ['sex_group'],
          strategy: 'filter_rules',
          rules: {
            m: {
              condition: 'AND',
              rules: [{ id: 'sex', field: 'sex', type: 'string', input: 'select', operator: 'equal', value: '1' }],
            },
          },
        },
      });

      service.setVariables([{ code: 'age', label: 'Age' } as any]);

      expect(service.appliedTransformations()).toEqual([]);
    });

    it('clears transformations when the pathology access recovery resets the pool', () => {
      service.setVariables([{ code: 'age', label: 'Age' } as any]);
      service.upsertTransformation(kmeansStep(['age']));

      // The 403/404 data-model recovery clears the pool through setVariables.
      service.loadAllDataModels().subscribe();
      httpMock
        .expectOne('/services/data-models')
        .flush({ message: 'forbidden' }, { status: 403, statusText: 'Forbidden' });

      expect(service.selectedVariables()).toEqual([]);
      expect(service.appliedTransformations()).toEqual([]);
      expect(sessionStorage.getItem('__applied_transformations__')).toEqual('[]');
    });

    it('does not touch steps applied after the pool change (hydration order)', () => {
      service.setVariables([
        { code: 'age', label: 'Age' } as any,
        { code: 'old', label: 'Old' } as any,
      ]);
      service.upsertTransformation(kmeansStep(['old']));

      // Hydration replaces the pool first; the stale step for 'old' is pruned.
      service.setVariables([{ code: 'age', label: 'Age' } as any]);
      expect(service.appliedTransformations()).toEqual([]);

      // Steps applied afterwards are not subject to an earlier pool change.
      service.upsertTransformation(kmeansStep(['age']));
      service.setVariables([{ code: 'age', label: 'Age' } as any]);
      expect(service.appliedTransformations().map((step) => step.id)).toEqual(['kmeans-1']);
    });
  });

  describe('kmeans_cluster_creator preprocessing', () => {
    const clusterFixture = (clusterVariables: string[]) => ({
      new_column_names: ['kmeans_cluster'] as [string],
      k: 2,
      enumeration_prefix: 'cluster_',
      reusable_preprocessing: {
        enumeration_prefix: 'cluster_',
        preprocessing_name: 'kmeans_cluster_creator',
        cluster_variables: clusterVariables,
        centers: { cluster_0: { a: 1, b: 2 }, cluster_1: { a: 3, b: 4 } },
        source_context: { data_model: 'dm:1', datasets: ['ds1'], input_fingerprint: 'fp' },
        available_outputs: [],
        cluster_choices: [
          { cluster_id: 'cluster_0', label: 'Cluster 0' },
          { cluster_id: 'cluster_1', label: 'Cluster 1' },
        ],
      },
    });

    function stepNames(body: any): string[] {
      return (body.analysisRequest.preprocessing as AnalysisPreprocessingStep[]).map((step) => step.name);
    }

    it('exposes the cluster column in the assignable pool and reads back the applied creator', () => {
      setCreators(service, 'kmeans_cluster_creator', [clusterFixture(['a', 'b'])]);

      expect(service.appliedPreprocessingConfig()?.['kmeans_cluster_creator'])
        .toEqual([clusterFixture(['a', 'b'])]);

      const clusterNode = service.algorithmAssignableVariables().find((v) => v.code === 'kmeans_cluster');
      expect(clusterNode).toBeTruthy();
      expect(clusterNode?.isCreatedColumn).toBe(true);
      // The creator derives cluster categories from `prefixed_range` on k + enumeration_prefix,
      // so they are 1-indexed and code === label (matching the backend's stored shape).
      expect(clusterNode?.enumerations).toEqual([
        { code: 'cluster_1', label: 'cluster_1' },
        { code: 'cluster_2', label: 'cluster_2' },
      ]);
    });

    it('drops the cluster column from the pool when cleared', () => {
      setCreators(service, 'kmeans_cluster_creator', [clusterFixture(['a', 'b'])]);

      expect(service.algorithmAssignableVariables().map((v) => v.code)).toContain('kmeans_cluster');

      service.clearTransformations();

      expect(service.appliedPreprocessingConfig()).toBeNull();
      // Nothing was assigned to a role, so the code is no longer assignable.
      expect(service.algorithmAssignableVariables().map((v) => v.code)).not.toContain('kmeans_cluster');
    });

    it('keeps a role node hydrated from a saved analysis when no creator is applied', () => {
      service.setAlgorithmY([{ code: 'kmeans_cluster', label: 'kmeans_cluster', isCreatedColumn: true }]);

      expect(service.algorithmY().map((v) => v.code)).toEqual(['kmeans_cluster']);

      service.setVariables([{ code: 'a', label: 'A' }]);

      // No creator ever entered the store: a hydrated role node stays assignable
      // (the assignable pool re-includes it). Removing a creator that wrote the
      // column is a different contract — covered by "created-column role pruning".
      expect(service.algorithmY().map((v) => v.code)).toEqual(['kmeans_cluster']);
      expect(service.algorithmAssignableVariables().map((v) => v.code)).toContain('kmeans_cluster');
    });

    it('accepts a fit-mode creator (variables + k, no recipe) for applied and request wiring', () => {
      const fitCreator = {
        new_column_names: ['km_fit'] as [string],
        variables: ['a', 'b'],
        k: 3,
        enumeration_prefix: 'cluster_',
      };
      service.selectedDataModel.set(mockDataModel);
      service.setSelectedDatasets(['ds1']);
      service.setVariables([{ code: 'a', label: 'A' }, { code: 'b', label: 'B' }]);
      setCreators(service, 'kmeans_cluster_creator', [fitCreator]);
      service.setAlgorithmY([{ code: 'km_fit', label: 'km_fit', isCreatedColumn: true }]);

      const body = service.buildRequestBody('mock_algo');
      expect(body.analysisRequest.inputdata.variables).toEqual(['a', 'b']);
      const steps = body.analysisRequest.preprocessing as AnalysisPreprocessingStep[];
      expect(steps.map((step) => step.name)).toEqual(['missing_values_handler', 'kmeans_cluster_creator']);
      expect(steps[1].parameters['variables']).toEqual(['a', 'b']);
      expect(steps[1].parameters).not.toHaveProperty('reusable_preprocessing');
    });

    it('sends the cluster variables as source CDEs and the cluster step after missing value handling', () => {
      service.selectedDataModel.set(mockDataModel);
      service.setSelectedDatasets(['ds1']);
      service.setVariables([{ code: 'a', label: 'A' }, { code: 'b', label: 'B' }]);
      service.setAppliedDescriptivePreprocessing({
        missing_values_handler: { strategies: { a: 'mean' } },
      });
      setCreators(service, 'kmeans_cluster_creator', [clusterFixture(['a', 'b'])]);
      service.setAlgorithmY([{ code: 'kmeans_cluster', label: 'kmeans_cluster', isCreatedColumn: true }]);

      const body = service.buildRequestBody('mock_algo');

      expect(body.analysisRequest.algorithm.y).toEqual(['kmeans_cluster']);
      expect(body.analysisRequest.inputdata.variables).toEqual(['a', 'b']);
      expect(body.analysisRequest.inputdata.variables).not.toContain('kmeans_cluster');

      const names = stepNames(body);
      expect(names.indexOf('missing_values_handler'))
        .toBeLessThan(names.indexOf('kmeans_cluster_creator'));

      const missingStep = (body.analysisRequest.preprocessing as AnalysisPreprocessingStep[])
        .find((step) => step.name === 'missing_values_handler');
      // The user's own strategy for 'a' survives; 'b' gets the required drop.
      expect(missingStep?.parameters['strategies']).toEqual({ a: 'mean', b: 'drop' });

      // The request-only adjustments never reach the store.
      expect(service.appliedPreprocessingConfig()?.['missing_values_handler'])
        .toEqual({ strategies: { a: 'mean' } });
    });

    it('adds a missing values handler for the cluster variables when none is set', () => {
      service.selectedDataModel.set(mockDataModel);
      service.setSelectedDatasets(['ds1']);
      service.setVariables([{ code: 'a', label: 'A' }, { code: 'b', label: 'B' }]);
      setCreators(service, 'kmeans_cluster_creator', [clusterFixture(['a', 'b'])]);
      service.setAlgorithmY([{ code: 'kmeans_cluster', label: 'kmeans_cluster', isCreatedColumn: true }]);

      const body = service.buildRequestBody('mock_algo');

      const steps = body.analysisRequest.preprocessing as AnalysisPreprocessingStep[];
      expect(steps.map((step) => step.name)).toEqual(['missing_values_handler', 'kmeans_cluster_creator']);
      expect(steps[0].parameters['strategies']).toEqual({ a: 'drop', b: 'drop' });
      expect(steps[1].parameters['new_column_names']).toEqual(['kmeans_cluster']);
      expect(steps[1].parameters['k']).toBe(2);
      expect(steps[1].parameters['enumeration_prefix']).toBe('cluster_');
    });

    it('summarizes a categorical column as its categories and default', () => {
      expect(service.formatPreprocessingEntries({
        categorical_column_creator: {
          new_column_names: ['age_band'],
          rules: {
            under_60: {
              condition: 'AND',
              rules: [{ id: 'age', field: 'age', type: 'integer', input: 'number', operator: 'less', value: 60 }],
            },
          },
          default_enumeration: '60_plus',
        },
      }, { age: 'Age' })).toContainEqual(expect.objectContaining({
        label: 'Nominal column',
        value: 'age_band; under_60: Age < 60; else 60_plus',
      }));
    });

    it('labels the enumeration values of a categorical column rule', () => {
      expect(service.formatPreprocessingEntries({
        categorical_column_creator: {
          new_column_names: ['territory'],
          rules: {
            ACS: { id: 'clinical_sdr', field: 'clinical_sdr', operator: 'in', value: ['1', '2'], type: 'string' },
          },
        },
      }, { clinical_sdr: 'Clinical syndrome' }, { clinical_sdr: { 1: 'TACS', 2: 'PACS' } })).toContainEqual(expect.objectContaining({
        value: 'territory; ACS: Clinical syndrome IN TACS, PACS',
      }));
    });

    it('summarizes an applied cluster creator as the cluster column it writes', () => {
      expect(service.formatPreprocessingEntries({
        kmeans_cluster_creator: { new_column_names: ['kmeans_cluster'], k: 1, enumeration_prefix: 'cluster_', reusable_preprocessing: {} },
      })).toContainEqual(expect.objectContaining({
        label: 'K-means cluster column',
        value: 'kmeans_cluster',
      }));
    });

    it('lists the variables an applied cluster column was clustered on', () => {
      expect(service.formatPreprocessingEntries({
        kmeans_cluster_creator: {
          new_column_names: ['kmeans_cluster'],
          k: 1,
          enumeration_prefix: 'cluster_',
          reusable_preprocessing: { cluster_variables: ['age', 'nihss_24h'] },
        },
      }, { age: 'Age', nihss_24h: '24h score' })).toContainEqual(expect.objectContaining({
        label: 'K-means cluster column',
        lines: ['kmeans_cluster', 'Clustered on Age, 24h score'],
      }));
    });

    it('lists fit-mode variables when summarizing a cluster column', () => {
      expect(service.formatPreprocessingEntries({
        kmeans_cluster_creator: {
          new_column_names: ['km_fit'],
          variables: ['age', 'bmi'],
          k: 2,
          enumeration_prefix: 'cluster_',
        },
      }, { age: 'Age', bmi: 'BMI' })).toContainEqual(expect.objectContaining({
        label: 'K-means cluster column',
        lines: ['km_fit', 'Clustered on Age, BMI'],
      }));
    });

    it('summarizes every repeated creator of a run, its PCA columns and their drops', () => {
      service.upsertTransformation({
        id: 'km1',
        name: 'kmeans_cluster_creator',
        parameters: { new_column_names: ['km_a'], variables: ['age'], k: 2, enumeration_prefix: 'cluster_' },
      });
      service.upsertTransformation({
        id: 'km2',
        name: 'kmeans_cluster_creator',
        parameters: { new_column_names: ['km_b'], variables: ['age'], k: 3, enumeration_prefix: 'cluster_' },
      });
      service.upsertTransformation({
        id: 'pca',
        name: 'pca_column_creator',
        parameters: { new_column_names: ['pca_pc1'], selected_components: ['PC1'], n_components: 1, variables: ['age', 'bmi'] },
      });

      const entries = service.getEffectivePreprocessingEntries('mock_algo', { age: 'Age', bmi: 'BMI' });

      expect(entries.filter((entry) => entry.label === 'K-means cluster column').map((entry) => entry.lines?.[0]))
        .toEqual(['km_a', 'km_b']);
      expect(entries).toContainEqual(expect.objectContaining({
        label: 'PCA component columns',
        lines: ['pca_pc1', 'Components PC1 from Age, BMI'],
      }));
      expect(entries).toContainEqual(expect.objectContaining({
        label: 'Missing values',
        lines: ['Age: remove rows', 'BMI: remove rows'],
      }));
    });

  });

  describe('loadKMeansReport', () => {
    beforeEach(() => {
      service.selectedDataModel.set(mockDataModel);
      service.setSelectedDatasets(['ds1']);
      service.setVariables([{ code: 'age', label: 'Age' }]);
    });

    it('sends spec defaults when the Algorithm step has no kmeans parameters', () => {
      const request$ = service.loadKMeansReport(['age']);
      expect(request$).toBeTruthy();
      request$!.subscribe();

      const req = httpMock.expectOne('/services/analyses/preview');
      expect(req.request.body.analysisRequest.algorithm.name).toBe('kmeans');
      expect(req.request.body.analysisRequest.algorithm.y).toEqual(['age']);
      expect(req.request.body.analysisRequest.algorithm.parameters).toEqual(expect.objectContaining({
        k_selection: 'manual',
        k: 4,
        maxiter: 100,
        tol: 0.0001,
      }));
      expect(req.request.body.analysisRequest.preprocessing).toEqual([
        { name: 'missing_values_handler', parameters: { strategies: { age: 'drop' } } },
      ]);
      req.flush({ status: 'success', result: {} });
    });

    it('adds missing_values_handler when a categorical transformation is applied', () => {
      setCreators(service, 'categorical_column_creator', [{
        new_column_names: ['grp'],
        rules: { A: { condition: 'AND', rules: [{ field: 'age', operator: 'less', value: 60 }] } },
      }]);
      service.loadKMeansReport(['age'])!.subscribe();

      const req = httpMock.expectOne('/services/analyses/preview');
      const steps = req.request.body.analysisRequest.preprocessing as AnalysisPreprocessingStep[];
      expect(steps.map((step) => step.name)).toContain('missing_values_handler');
      expect(steps.find((step) => step.name === 'missing_values_handler')?.parameters['strategies'])
        .toEqual({ age: 'drop' });
      expect(steps.find((step) => step.name === 'categorical_column_creator')?.parameters['new_column_names'])
        .toEqual(['grp']);
      req.flush({ status: 'success', result: {} });
    });

    it('keeps an applied missing-value strategy for a clustering variable', () => {
      service.setAppliedDescriptivePreprocessing({
        missing_values_handler: { strategies: { age: 'mean' } },
      });
      service.loadKMeansReport(['age'])!.subscribe();

      const req = httpMock.expectOne('/services/analyses/preview');
      const missing = (req.request.body.analysisRequest.preprocessing as AnalysisPreprocessingStep[])
        .find((step) => step.name === 'missing_values_handler');
      expect(missing?.parameters['strategies']).toEqual({ age: 'mean' });
      req.flush({ status: 'success', result: {} });
    });

    it('lets an explicit parameter override the spec default', () => {
      service.loadKMeansReport(['age'], { k: 3 })!.subscribe();

      const req = httpMock.expectOne('/services/analyses/preview');
      expect(req.request.body.analysisRequest.algorithm.parameters.k).toBe(3);
      expect(req.request.body.analysisRequest.algorithm.parameters.k_selection).toBe('manual');
      req.flush({ status: 'success', result: {} });
    });

    it('keeps the run step order when a creator reads an earlier creator column', () => {
      const ageRule = { condition: 'AND', rules: [{ field: 'age', operator: 'less', value: 60 }] };
      const clusterRule = { condition: 'AND', rules: [{ field: 'km', operator: 'equal', value: 'cluster_1' }] };
      service.upsertTransformation({
        id: 'catA',
        name: 'categorical_column_creator',
        parameters: { new_column_names: ['grpA'], rules: { young: ageRule } },
      });
      service.upsertTransformation({
        id: 'km',
        name: 'kmeans_cluster_creator',
        parameters: {
          new_column_names: ['km'],
          k: 2,
          enumeration_prefix: 'cluster_',
          reusable_preprocessing: { cluster_variables: ['age'] },
        },
      });
      service.upsertTransformation({
        id: 'catB',
        name: 'categorical_column_creator',
        parameters: { new_column_names: ['grpB'], rules: { first: clusterRule } },
      });
      service.loadKMeansReport(['age'])!.subscribe();

      const req = httpMock.expectOne('/services/analyses/preview');
      const steps = req.request.body.analysisRequest.preprocessing as AnalysisPreprocessingStep[];
      expect(steps.map((step) => step.name)).toEqual([
        'missing_values_handler',
        'categorical_column_creator',
        'kmeans_cluster_creator',
        'categorical_column_creator',
      ]);
      expect(steps[0].parameters['strategies']).toEqual({ age: 'drop' });
      req.flush({ status: 'success', result: {} });
    });

    it('prefers Algorithm-step kmeans parameters over spec defaults', () => {
      service.algorithmConfigurations.set({
        kmeans: { k_selection: 'elbow', k_min: 2, k_max: 5, maxiter: 50, tol: 0.01 },
      });
      service.loadKMeansReport(['age'])!.subscribe();

      const req = httpMock.expectOne('/services/analyses/preview');
      expect(req.request.body.analysisRequest.algorithm.parameters).toEqual(expect.objectContaining({
        k_selection: 'elbow',
        k_min: 2,
        k_max: 5,
        maxiter: 50,
        tol: 0.01,
        k: 4,
      }));
      req.flush({ status: 'success', result: {} });
    });
  });

  describe('loadPcaReport', () => {
    beforeEach(() => {
      service.selectedDataModel.set(mockDataModel);
      service.setSelectedDatasets(['ds1']);
      service.setVariables([{ code: 'age', label: 'Age' }]);
    });

    it('previews pca on the chosen variables without saving an analysis', () => {
      const request$ = service.loadPcaReport(['age', 'bmi']);
      expect(request$).toBeTruthy();
      request$!.subscribe();

      const req = httpMock.expectOne('/services/analyses/preview');
      expect(req.request.body.analysisRequest.algorithm.name).toBe('pca');
      expect(req.request.body.analysisRequest.algorithm.y).toEqual(['age', 'bmi']);
      expect(req.request.body.analysisRequest.preprocessing).toEqual([
        { name: 'missing_values_handler', parameters: { strategies: { age: 'drop', bmi: 'drop' } } },
      ]);
      req.flush({ status: 'success', result: {} });
    });
  });

  describe('ordered transformation list', () => {
    const pcaAStep: any = {
      id: 'pcaA',
      name: 'pca_column_creator',
      parameters: {
        new_column_names: ['pca_a1', 'pca_a2'],
        n_components: 2,
        reusable_preprocessing: { base_parameters: { variables: ['lefthippocampus', 'righthippocampus'] } },
      },
    };
    const categoricalStep: any = {
      id: 'cat',
      name: 'categorical_column_creator',
      parameters: { new_column_names: ['grp'], rules: {} },
    };
    const kmeansOnPcaA: any = {
      id: 'kmeans',
      name: 'kmeans_cluster_creator',
      parameters: {
        new_column_names: ['km'],
        k: 2,
        enumeration_prefix: 'cluster_',
        reusable_preprocessing: { cluster_variables: ['pca_a1', 'pca_a2'] },
      },
    };

    it('emits singletons first, then transformations in list order', () => {
      service.selectedDataModel.set(mockDataModel);
      service.setSelectedDatasets(['ds1']);
      service.setAppliedDescriptivePreprocessing({
        missing_values_handler: { strategies: { age: 'drop' } },
      });
      service.upsertTransformation(pcaAStep);
      service.upsertTransformation(categoricalStep);
      service.upsertTransformation(kmeansOnPcaA);

      const body = service.buildRequestBody('mock_algo');
      expect(body.analysisRequest.preprocessing.map((s: AnalysisPreprocessingStep) => s.name)).toEqual([
        'missing_values_handler',
        'pca_column_creator',
        'categorical_column_creator',
        'kmeans_cluster_creator',
      ]);
    });

    it('adds drops and inputdata for CDE sources, never for created columns', () => {
      service.selectedDataModel.set(mockDataModel);
      service.setSelectedDatasets(['ds1']);
      service.upsertTransformation(pcaAStep);
      service.upsertTransformation(kmeansOnPcaA);

      const body = service.buildRequestBody('mock_algo');
      expect(body.analysisRequest.inputdata.variables).toEqual(
        expect.arrayContaining(['lefthippocampus', 'righthippocampus']),
      );
      // The K-means sources are the PCA outputs, so they are not re-sent as CDEs.
      expect(body.analysisRequest.inputdata.variables).not.toContain('pca_a1');
      const missing = body.analysisRequest.preprocessing.find(
        (s: AnalysisPreprocessingStep) => s.name === 'missing_values_handler',
      );
      expect(Object.keys(missing!.parameters['strategies'] as object)).not.toContain('pca_a1');
      expect(missing!.parameters['strategies']).toEqual({
        lefthippocampus: 'drop',
        righthippocampus: 'drop',
      });
    });

    it('describe preview for K-means-on-PCA keeps pca then kmeans and CDE-only sources', () => {
      service.selectedDataModel.set(mockDataModel);
      service.setSelectedDatasets(['ds1']);
      service.upsertTransformation(pcaAStep);
      service.upsertTransformation(kmeansOnPcaA);

      const steps = service.buildTransformationDescribePreprocessing(null);
      expect(steps?.map((step) => step.name)).toEqual([
        'missing_values_handler',
        'pca_column_creator',
        'kmeans_cluster_creator',
      ]);
      const missing = steps?.find((step) => step.name === 'missing_values_handler');
      expect(Object.keys(missing!.parameters['strategies'] as object)).not.toContain('pca_a1');
      expect(Object.keys(missing!.parameters['strategies'] as object)).not.toContain('pca_a2');
      expect(service.transformationSourceCodesForInput()).toEqual([
        'lefthippocampus',
        'righthippocampus',
      ]);

      service.loadDescriptiveOverview(['km'], steps, service.transformationSourceCodesForInput())
        .subscribe();
      const req = httpMock.expectOne('/services/analyses/preview');
      const body = req.request.body;
      expect(body.analysisRequest.preprocessing.map((s: AnalysisPreprocessingStep) => s.name)).toEqual([
        'missing_values_handler',
        'pca_column_creator',
        'kmeans_cluster_creator',
      ]);
      expect(body.analysisRequest.inputdata.variables).toEqual(
        expect.arrayContaining(['lefthippocampus', 'righthippocampus']),
      );
      expect(body.analysisRequest.inputdata.variables).not.toContain('pca_a1');
      expect(body.analysisRequest.inputdata.variables).not.toContain('pca_a2');
      const previewMissing = body.analysisRequest.preprocessing.find(
        (s: AnalysisPreprocessingStep) => s.name === 'missing_values_handler',
      );
      expect(Object.keys(previewMissing!.parameters['strategies'] as object)).not.toContain('pca_a1');
      req.flush({ status: 'success', result: { featurewise: [] } });
    });

    it('reports dependents of a step', () => {
      service.upsertTransformation(pcaAStep);
      service.upsertTransformation(kmeansOnPcaA);

      expect(service.transformationDependents(pcaAStep.id).map((s) => s.id)).toEqual([kmeansOnPcaA.id]);
      expect(service.transformationDependents(kmeansOnPcaA.id)).toEqual([]);
    });

    it('upsert replaces by id in place and remove drops by id', () => {
      service.upsertTransformation(pcaAStep);
      service.upsertTransformation(kmeansOnPcaA);
      expect(service.appliedTransformations().map((s) => s.id)).toEqual(['pcaA', 'kmeans']);

      // Re-upserting the same id with new parameters replaces it IN PLACE; it keeps its index.
      service.upsertTransformation({ ...pcaAStep, parameters: { ...pcaAStep.parameters, n_components: 3 } });
      expect(service.appliedTransformations().map((s) => s.id)).toEqual(['pcaA', 'kmeans']);

      service.removeTransformation('kmeans');
      expect(service.appliedTransformations().map((s) => s.id)).toEqual(['pcaA']);
    });

    it('upsert keeps two same-name steps when their ids differ', () => {
      const pcaBStep = {
        ...pcaAStep,
        id: 'pcaB',
        parameters: {
          ...pcaAStep.parameters,
          new_column_names: ['pca_b1', 'pca_b2'],
        },
      };
      service.upsertTransformation(pcaAStep);
      service.upsertTransformation(pcaBStep);
      expect(service.appliedTransformations().map((s) => s.id)).toEqual(['pcaA', 'pcaB']);
      expect(service.appliedTransformations().map((s) => s.name)).toEqual([
        'pca_column_creator',
        'pca_column_creator',
      ]);
    });

    it('leaves out the steps that read a column of a step the deployment cannot run', () => {
      service.selectedDataModel.set(mockDataModel);
      service.setSelectedDatasets(['ds1']);
      service.upsertTransformation(pcaAStep);
      service.upsertTransformation({
        id: 'cat-on-pca',
        name: 'categorical_column_creator',
        parameters: {
          new_column_names: ['grp_pca'],
          rules: { high: { condition: 'AND', rules: [{ field: 'pca_a1', operator: 'greater', value: 0 }] } },
        },
      });
      service.upsertTransformation(categoricalStep);
      // A catalog without pca_column_creator: the aggregation server is not deployed.
      service.loadBackendAlgorithms().subscribe();
      flushSpecifications(
        [toAlgorithmSpec(mockRawAlgo)],
        [{ name: 'categorical_column_creator', label: '', desc: '', parameters: {} }],
      );

      const body = service.buildRequestBody('mock_algo');
      const creators = (body.analysisRequest.preprocessing as AnalysisPreprocessingStep[])
        .filter((step) => step.name !== 'missing_values_handler')
        .map((step) => step.parameters['new_column_names']);
      expect(creators).toEqual([['grp']]);
    });

    it('keeps an inert scaler created column out of the request and flags the dangling role', () => {
      service.selectedDataModel.set(mockDataModel);
      service.setSelectedDatasets(['ds1']);
      // Saved chain: the scaler creates age_scaled; the PCA step reads it.
      service.upsertTransformation({
        id: 'scaler-saved',
        name: 'standard_scaler',
        parameters: { source_variables: ['age'], new_column_names: ['age_scaled'] },
      });
      service.upsertTransformation({
        id: 'pca-on-scaler',
        name: 'pca_column_creator',
        parameters: { new_column_names: ['pca_pc1'], n_components: 1, variables: ['age_scaled'] },
      });
      service.setAlgorithmY([{ code: 'age_scaled', label: 'age_scaled', isCreatedColumn: true }]);

      // A catalog without standard_scaler: the scaler is inert, age_scaled is left out, and
      // the PCA step that reads age_scaled is left out with it. The saved role would send
      // age_scaled as a raw CDE, so the run gate must flag it instead.
      service.loadBackendAlgorithms().subscribe();
      flushSpecifications(
        [toAlgorithmSpec(mockRawAlgo)],
        [{ name: 'categorical_column_creator', label: '', desc: '', parameters: {} }],
      );

      expect(service.unavailableCreatedColumnDependencies()).toEqual(['age_scaled']);

      const body = service.buildRequestBody('mock_algo');
      const steps = (body.analysisRequest.preprocessing ?? []) as AnalysisPreprocessingStep[];
      expect(steps.map((step) => step.name)).not.toContain('standard_scaler');
      expect(steps.map((step) => step.name)).not.toContain('pca_column_creator');
      expect(body.analysisRequest.inputdata.variables).not.toContain('age_scaled');
      expect(body.analysisRequest.inputdata.variables).not.toContain('pca_pc1');
    });

    it('types PCA columns numerical before the preprocessing catalog has loaded', () => {
      service.upsertTransformation({
        id: 'pca-x',
        name: 'pca_column_creator',
        parameters: { new_column_names: ['pca_pc1'], selected_components: ['PC1'], n_components: 1, variables: ['a', 'b'] },
      });

      const node = service.algorithmAssignableVariables().find((v) => v.code === 'pca_pc1');
      expect(node?.type).toBe('real');
    });

    it('clears every transformation step in one write', () => {
      service.upsertTransformation(categoricalStep);
      service.upsertTransformation(pcaAStep);

      service.clearTransformations();

      expect(service.appliedTransformations()).toEqual([]);
    });

    it('keeps a re-edited categorical step before a dependent K-means step', () => {
      // A K-means step that clusters on the categorical output ('grp') so it is a real dependent.
      const kmeansOnCat: any = {
        id: 'kmeans-cat',
        name: 'kmeans_cluster_creator',
        parameters: {
          new_column_names: ['km'],
          k: 2,
          enumeration_prefix: 'cluster_',
          reusable_preprocessing: { cluster_variables: ['grp'] },
        },
      };
      service.upsertTransformation(categoricalStep);
      service.upsertTransformation(kmeansOnCat);
      expect(service.appliedTransformations().map((s) => s.id)).toEqual(['cat', 'kmeans-cat']);

      // Re-editing the categorical step (keeping its output 'grp') must not relocate it
      // after the K-means step.
      service.upsertTransformation({
        ...categoricalStep,
        parameters: { ...categoricalStep.parameters, default_enumeration: 'other_edited' },
      });
      expect(service.appliedTransformations().map((s) => s.id)).toEqual(['cat', 'kmeans-cat']);

      // The K-means step still depends on the categorical output at its original index.
      expect(service.transformationDependents(categoricalStep.id).map((s) => s.id)).toEqual(['kmeans-cat']);
    });

    it('refuses an upsert that drops a column a later step reads', () => {
      service.upsertTransformation(pcaAStep);
      service.upsertTransformation(kmeansOnPcaA);

      const accepted = service.upsertTransformation({
        ...pcaAStep,
        parameters: { ...pcaAStep.parameters, new_column_names: ['pca_a1'], n_components: 1 },
      });

      expect(accepted).toBe(false);
      expect(service.appliedTransformations()[0].parameters['new_column_names']).toEqual(['pca_a1', 'pca_a2']);
      expect(service.outputsInUse('pcaA', ['pca_a1'])).toEqual(['pca_a2']);
    });

    it('writes nothing when an upsert repeats the stored step', () => {
      service.upsertTransformation(pcaAStep);
      const before = service.appliedTransformations();

      expect(service.upsertTransformation({ ...pcaAStep })).toBe(true);
      expect(service.appliedTransformations()).toBe(before);
    });
  });
});

describe('AnalysisStudioService with an old exaflow catalog (no standard_scaler spec)', () => {
  let service: AnalysisStudioService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    sessionStorage.clear();
    TestBed.configureTestingModule({
      imports: [HttpClientTestingModule],
      providers: [provideZonelessChangeDetection(), SessionStorageService, ErrorService],
    });

    service = TestBed.inject(AnalysisStudioService);
    httpMock = TestBed.inject(HttpTestingController);

    httpMock.expectOne('/services/specifications/inputdata').flush({
      data_model: { label: '', desc: '', types: ['text'], required: true },
      datasets: { label: '', desc: '', types: ['text'], required: true },
      filters: { label: '', desc: '', types: ['jsonObject'], required: false },
      variables: { label: '', desc: '', types: ['real', 'int', 'text'], required: true, min_count: 1 },
    });
    // Pre-fe651d2c5 exaflow: the preprocessing catalog has no standard_scaler entry.
    httpMock.expectOne('/services/specifications/preprocessing').flush([
      {
        name: 'pca_column_creator',
        label: 'PCA Column Creator',
        desc: '',
        parameters: {},
        outputs: {
          new_column_names_param: 'new_column_names',
          columns: [
            { type: 'real', stattype: 'numerical', column_count_param: 'n_components', enumerations: null },
          ],
        },
      },
    ]);
    httpMock.expectOne('/services/specifications/algorithms').flush([]);
  });

  afterEach(() => {
    httpMock.verify();
    sessionStorage.clear();
  });

  it('hides the standard_scaler creator when the catalog does not know it', () => {
    expect(service.hasPreprocessingSpec('standard_scaler')).toBe(false);
    expect(service.availableCreatorNames()).not.toContain('standard_scaler');
  });

  it('keeps a saved standard_scaler step in the store but inert when the catalog is old', () => {
    service.upsertTransformation({
      id: 'scaler-saved',
      name: 'standard_scaler',
      parameters: { source_variables: ['age'], new_column_names: ['age_scaled'] },
    });

    // The stage UI keeps the stored step (it renders as Unavailable).
    expect(service.appliedTransformations().map((step) => step.name)).toContain('standard_scaler');
    // An old catalog hides the creator...
    expect(service.hasPreprocessingSpec('standard_scaler')).toBe(false);
    expect(service.availableCreatorNames()).not.toContain('standard_scaler');
    // ...and emits no assignable node: requestableTransformations() keeps the
    // unknown step out of the pool and out of the request instead of crashing.
    expect(service.algorithmAssignableVariables().some((variable) => variable.code === 'age_scaled')).toBe(false);
  });
});
