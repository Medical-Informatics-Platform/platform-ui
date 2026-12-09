import type { Mock } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { FilterConfigModalComponent } from './filter-config-modal.component';
import { AnalysisStudioService } from '../../../../services/analysis-studio.service';

describe('FilterConfigModalComponent block builder', () => {
  let fixture: ComponentFixture<FilterConfigModalComponent>;
  let component: FilterConfigModalComponent;
  let analysisStudio: any;

  beforeEach(async () => {
    analysisStudio = {
      selectedDataModel: signal({
        code: 'dm',
        label: 'Data model',
        variables: [
          { code: 'age', label: 'Age', type: 'continuous' },
          {
            code: 'sex',
            label: 'Sex',
            type: 'nominal',
            enumerations: [
              { code: '1', label: 'Female' },
              { code: '2', label: 'Male' },
            ],
          },
        ],
      }),
      selectedVariables: signal<any[]>([
        {
          code: 'sex',
          label: 'Sex',
          type: 'nominal',
          enumerations: [
            { code: '1', label: 'Female' },
            { code: '2', label: 'Male' },
          ],
        },
        { code: 'mrs_score', label: 'mRS score', type: 'discrete' },
        { code: 'notes', label: 'Notes', type: 'nominal' },
      ]),
      setFilters: vi.fn(),
      setFilterLogic: vi.fn(),
      unavailableVariables: signal<ReadonlyMap<string, readonly string[]>>(new Map()),
    };

    await TestBed.configureTestingModule({
      imports: [FilterConfigModalComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: AnalysisStudioService, useValue: analysisStudio },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(FilterConfigModalComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    component.allFilterVariables.set([
      { code: 'age', label: 'Age', type: 'continuous' },
      {
        code: 'sex',
        label: 'Sex',
        type: 'nominal',
        enumerations: [
          { code: '1', label: 'Female' },
          { code: '2', label: 'Male' },
        ],
      },
    ]);
  });

  it('renders an existing nested filter tree as blocks', () => {
    fixture.componentRef.setInput('filterLogic', {
      condition: 'OR',
      rules: [
        { field: 'age', operator: 'greater', value: 2 },
        { condition: 'AND', rules: [{ field: 'sex', operator: 'equal', value: '1' }] },
      ],
    });
    fixture.detectChanges();

    expect(component.activeRulesCount()).toBe(2);
    expect(component.previewExpression()).toContain('Age > 2');
    expect(component.previewExpression()).toContain('Sex = Female');
  });

  it('associatively flattens nested groups that share the same condition', () => {
    fixture.componentRef.setInput('filterLogic', {
      condition: 'AND',
      rules: [
        {
          condition: 'AND',
          rules: [
            { field: 'age', operator: 'greater', value: 2 },
            { field: 'sex', operator: 'equal', value: '1' },
          ],
        },
        { field: 'mrs_score', operator: 'less', value: 5 },
      ],
    });
    fixture.detectChanges();

    const root = component.rootGroup();
    expect(root.rules.length).toBe(3);
    expect((root.rules[0] as any).field).toBe('age');
    expect((root.rules[1] as any).field).toBe('sex');
    expect((root.rules[2] as any).field).toBe('mrs_score');
  });

  it('manages active focus block and compact value summary', () => {
    const root = component.rootGroup();
    component.addCondition(root.id, 0);
    const condition = component.rootGroup().rules[0] as any;
    component.onConditionVariableTextChange(condition.id, 'Sex (nominal)');
    component.setConditionOperator(condition.id, 'IN');
    component.toggleCategory(condition.id, '1');
    component.toggleCategory(condition.id, '2');

    // Every edit replaces the block, so the summary is checked on the current one.
    expect(component.compactValueSummary(component.rootGroup().rules[0] as any)).toBe('Female, Male');

    // `<details>` owns the resting/expanded switch; the signal only follows it and
    // force-opens the row addCondition just created.
    expect(component.activeBlockId()).toBe(condition.id);
  });

  it('saves edited condition and nested group to backend filter payload', () => {
    const root = component.rootGroup();
    component.addCondition(root.id, 0);
    let condition = component.rootGroup().rules[0] as any;
    component.onConditionVariableTextChange(condition.id, 'Age (continuous)');
    component.setConditionOperator(condition.id, '>');
    component.setConditionValue(condition.id, '2');

    component.addGroup(root.id, 1);
    const group = component.rootGroup().rules[1] as any;
    component.setConnector(group.id, 'OR');
    component.addCondition(group.id, 0);
    condition = (component.rootGroup().rules[1] as any).rules[0];
    component.onConditionVariableTextChange(condition.id, 'Sex (nominal)');
    component.setConditionValue(condition.id, '1');

    component.saveFilters();

    expect(analysisStudio.setFilters).toHaveBeenCalledWith([
      expect.objectContaining({ code: 'age' }),
      expect.objectContaining({ code: 'sex' }),
    ]);
    expect(analysisStudio.setFilterLogic).toHaveBeenCalledWith(expect.objectContaining({
      condition: 'OR',
      rules: expect.any(Array),
      valid: true,
    }));
  });

  it('offers membership operators on nominal variables and exposes their categories', () => {
    const root = component.rootGroup();
    component.addCondition(root.id, 0);
    let condition = component.rootGroup().rules[0] as any;
    component.onConditionVariableTextChange(condition.id, 'Sex (nominal)');
    condition = component.rootGroup().rules[0] as any;

    expect(component.operatorOptions(condition)).toEqual(['=', '!=', 'IN', 'NOT IN', 'IS NULL', 'IS NOT NULL']);
    expect(component.categoryOptions(condition).map((item) => item.label)).toEqual(['Female', 'Male']);
  });

  it('shows nominal category labels in the preview while keeping stored codes', () => {
    const root = component.rootGroup();
    component.addCondition(root.id, 0);
    const condition = component.rootGroup().rules[0] as any;
    component.onConditionVariableTextChange(condition.id, 'Sex (nominal)');
    component.setConditionValue(condition.id, '1');

    expect(component.previewExpression()).toContain('Sex = Female');

    component.saveFilters();

    expect(analysisStudio.setFilterLogic).toHaveBeenCalledWith(expect.objectContaining({
      rules: [expect.objectContaining({
        field: 'sex',
        value: 1,
      })],
    }));
  });

  it('exposes null checks for numeric variables', () => {
    const root = component.rootGroup();
    component.addCondition(root.id, 0);
    let condition = component.rootGroup().rules[0] as any;
    component.onConditionVariableTextChange(condition.id, 'Age (continuous)');
    condition = component.rootGroup().rules[0] as any;

    expect(component.operatorOptions(condition)).toContain('IS NULL');
    expect(component.operatorOptions(condition)).toContain('IS NOT NULL');
  });

  it('renders readable operator labels without changing stored operator values', () => {
    expect(component.operatorDisplayLabel('=')).toBe('is');
    expect(component.operatorDisplayLabel('!=')).toBe('is not');
    expect(component.operatorDisplayLabel('>')).toBe('is greater than');
    expect(component.operatorDisplayLabel('>=')).toBe('is at least');
    expect(component.operatorDisplayLabel('<')).toBe('is less than');
    expect(component.operatorDisplayLabel('<=')).toBe('is at most');
    expect(component.operatorDisplayLabel('IS NULL')).toBe('is empty');
    expect(component.operatorDisplayLabel('IS NOT NULL')).toBe('is not empty');
  });

  it('saves null checks without requiring a value', () => {
    const root = component.rootGroup();
    component.addCondition(root.id, 0);
    const condition = component.rootGroup().rules[0] as any;
    component.onConditionVariableTextChange(condition.id, 'Age (continuous)');
    component.setConditionOperator(condition.id, 'IS NULL');

    component.saveFilters();

    expect(component.filterError()).toBeNull();
    expect(analysisStudio.setFilterLogic).toHaveBeenCalledWith(expect.objectContaining({
      rules: [expect.objectContaining({
        field: 'age',
        operator: 'is_null',
        value: null,
      })],
    }));
  });

  it('renders existing null checks as unary preview expressions', () => {
    fixture.componentRef.setInput('filterLogic', {
      condition: 'OR',
      rules: [
        { field: 'age', operator: 'greater', value: 2 },
        { field: 'age', operator: 'is_null', value: null },
      ],
    });
    fixture.detectChanges();

    expect(component.previewExpression()).toContain('Age > 2');
    expect(component.previewExpression()).toContain('Age IS NULL');
  });

  it('keeps a stored OR group inside an AND group instead of flattening it', () => {
    fixture.componentRef.setInput('filterLogic', {
      condition: 'AND',
      rules: [
        { field: 'age', operator: 'greater', value: 10 },
        {
          condition: 'OR',
          rules: [
            { field: 'sex', operator: 'equal', value: '1' },
            { field: 'sex', operator: 'equal', value: '2' },
          ],
        },
      ],
    });
    fixture.detectChanges();

    expect(component.previewExpression()).toBe('Age > 10 AND (Sex = Female OR Sex = Male)');

    component.saveFilters();

    expect(analysisStudio.setFilterLogic).toHaveBeenCalledWith(expect.objectContaining({
      condition: 'AND',
      rules: [
        expect.objectContaining({ field: 'age', value: 10 }),
        expect.objectContaining({
          condition: 'OR',
          rules: expect.arrayContaining([
            expect.objectContaining({ field: 'sex', value: 1 }),
            expect.objectContaining({ field: 'sex', value: 2 }),
          ]),
        }),
      ],
      valid: true,
    }));
    // arrayContaining ignores extra entries; the OR group must hold exactly these two.
    expect((vi.mocked(analysisStudio.setFilterLogic).mock.lastCall![0] as any).rules[1].rules).toHaveLength(2);
  });

  it('renders as an inline builder with no modal chrome', () => {
    fixture.detectChanges();
    const root = fixture.nativeElement.firstElementChild as HTMLElement;
    expect(root.classList).toContain('inline-filter-builder');
    for (const selector of ['.modal-overlay', '.filter-modal-header', '.filter-helper', '.filter-modal-footer', '.btn-preview']) {
      expect(fixture.nativeElement.querySelector(selector)).toBeNull();
    }
  });

  it('frames nested groups but not the empty root group', () => {
    fixture.detectChanges();
    const root = fixture.nativeElement.querySelector('.filter-block-group.is-root') as HTMLElement;
    expect(root.querySelector('.empty-filter-group')).toBeTruthy();
    expect(root.textContent).toContain('No conditions yet.');
    expect(root.textContent).toContain('Add condition');
    expect(root.textContent).toContain('Group');

    component.addGroup(component.rootGroup().id, 0);
    fixture.detectChanges();

    const nested = fixture.nativeElement.querySelector('.filter-block-group:not(.is-root)') as HTMLElement;
    expect(nested).toBeTruthy();
    // The nested scope label is exactly 'Group' now that the all/any tray is gone.
    expect(nested.querySelector('.scope-text')?.textContent?.trim()).toBe('Group');
    expect(nested.querySelector('.empty-filter-group')).toBeTruthy();
  });

  it('offers only the selected variables to a transformation rule builder', async () => {
    fixture.componentRef.setInput('variableScope', 'selectedVariables');
    await fixture.whenStable();
    fixture.detectChanges();

    // `age` exists in the data model but was never selected; `notes` cannot be filtered on.
    const codes = component.allFilterVariables().map((variable: any) => variable.code);
    expect(codes).toEqual(['sex', 'mrs_score']);

    component.addCondition(component.rootGroup().id, 0);
    fixture.detectChanges();
    const suggestions = Array.from(fixture.nativeElement.querySelectorAll('.condition-fields datalist option'))
      .map((option) => (option as HTMLOptionElement).value);
    expect(suggestions).toEqual(['Sex (nominal)', 'mRS score (discrete)']);
  });

  it('keeps the whole data model in the pool for the cohort filter station', async () => {
    analysisStudio.selectedDataModel.set({
      code: 'dm',
      label: 'Data model',
      variables: [{ code: 'mrs_score', label: 'mRS score', type: 'discrete' }],
    });
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.allFilterVariables().map((variable: any) => variable.code)).toEqual(['mrs_score']);
  });

  it('asks for a variable selection when the scoped pool is empty', async () => {
    analysisStudio.selectedVariables.set([]);
    fixture.componentRef.setInput('variableScope', 'selectedVariables');
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.where-error').textContent)
      .toContain('No variables are selected for the Data Handling pipeline yet.');
  });

  describe('membership rules (In (any of) / Not in (none of))', () => {
    it('names the membership operators the way the builder shows them', () => {
      expect(component.operatorDisplayLabel('IN')).toBe('is any of');
      expect(component.operatorDisplayLabel('NOT IN')).toBe('is none of');
    });

    it('reads a stored in-rule back with its operator and every value picked', () => {
      fixture.componentRef.setInput('filterLogic', {
        condition: 'AND',
        rules: [{ field: 'sex', operator: 'in', value: ['1', '2'], type: 'string' }],
      });
      fixture.detectChanges();

      const condition = component.rootGroup().rules[0] as any;
      expect(condition.operator).toBe('IN');
      expect(condition.values).toEqual(['1', '2']);
      expect(component.isCategorySelected(condition, '1')).toBe(true);
      expect(component.previewExpression()).toBe('Sex IN Female, Male');
    });

    it('keeps in/not_in and their arrays intact through a save', () => {
      fixture.componentRef.setInput('filterLogic', {
        condition: 'AND',
        rules: [
          { field: 'sex', operator: 'in', value: ['1'], type: 'string' },
          { field: 'sex', operator: 'not_in', value: ['2'], type: 'string' },
        ],
      });
      fixture.detectChanges();

      component.saveFilters();

      expect(component.filterError()).toBeNull();
      expect(analysisStudio.setFilterLogic).toHaveBeenCalledWith(expect.objectContaining({
        rules: [
          expect.objectContaining({ field: 'sex', operator: 'in', value: [1] }),
          expect.objectContaining({ field: 'sex', operator: 'not_in', value: [2] }),
        ],
      }));
    });

    it('lets the user tick any number of categories', () => {
      const root = component.rootGroup();
      component.addCondition(root.id, 0);
      let condition = component.rootGroup().rules[0] as any;
      component.onConditionVariableTextChange(condition.id, 'Sex (nominal)');
      condition = component.rootGroup().rules[0] as any;
      component.setConditionOperator(condition.id, 'IN');

      component.toggleCategory(condition.id, '1');
      component.toggleCategory(condition.id, '2');
      expect((component.rootGroup().rules[0] as any).values).toEqual(['1', '2']);

      component.toggleCategory(condition.id, '1');
      condition = component.rootGroup().rules[0] as any;
      expect(condition.values).toEqual(['2']);
      expect(component.previewExpression()).toBe('Sex IN Male');
    });

    it('treats a comma-separated line as the same set for a variable without categories', () => {
      const root = component.rootGroup();
      component.addCondition(root.id, 0);
      let condition = component.rootGroup().rules[0] as any;
      component.onConditionVariableTextChange(condition.id, 'Age (continuous)');
      condition = component.rootGroup().rules[0] as any;
      component.setConditionOperator(condition.id, 'IN');
      component.setMultiValueText(condition.id, '20, 35.5, ');

      condition = component.rootGroup().rules[0] as any;
      expect(condition.values).toEqual(['20', '35.5']);

      component.saveFilters();

      expect(analysisStudio.setFilterLogic).toHaveBeenCalledWith(expect.objectContaining({
        rules: [expect.objectContaining({ field: 'age', operator: 'in', value: [20, 35.5] })],
      }));
    });

    it('refuses to save a membership rule with nothing picked', () => {
      const root = component.rootGroup();
      component.addCondition(root.id, 0);
      let condition = component.rootGroup().rules[0] as any;
      component.onConditionVariableTextChange(condition.id, 'Sex (nominal)');
      condition = component.rootGroup().rules[0] as any;
      component.setConditionOperator(condition.id, 'IN');

      component.saveFilters();

      expect(component.filterError()).toBe('Choose at least one value for every condition.');
      expect(analysisStudio.setFilterLogic).not.toHaveBeenCalled();
    });

    it('keeps one value shape across operators instead of retyping it', () => {
      const root = component.rootGroup();
      component.addCondition(root.id, 0);
      let condition = component.rootGroup().rules[0] as any;
      component.onConditionVariableTextChange(condition.id, 'Sex (nominal)');
      condition = component.rootGroup().rules[0] as any;
      component.setConditionValue(condition.id, '1');
      component.setConditionOperator(condition.id, 'IN');

      condition = component.rootGroup().rules[0] as any;
      expect(condition.values).toEqual(['1']);

      component.toggleCategory(condition.id, '2');
      condition = component.rootGroup().rules[0] as any;
      component.setConditionOperator(condition.id, '=');
      condition = component.rootGroup().rules[0] as any;
      expect(condition.values).toEqual(['1', '2']);

      // A single-value operator reads the first entry, so nothing had to be reshaped.
      component.saveFilters();
      const saved = (analysisStudio.setFilterLogic as Mock).mock.lastCall![0];
      expect(saved.rules[0]).toEqual(expect.objectContaining({ field: 'sex', operator: 'equal', value: 1 }));
    });
  });

  describe('integer-coded categorical values', () => {
    function exportedRule(variable: any, values: string[], operator = '=') {
      component.allFilterVariables.set([variable]);
      const root = component.rootGroup();
      component.addCondition(root.id, 0);
      const condition = component.rootGroup().rules[0] as any;
      component.onConditionVariableTextChange(condition.id, variable.label);
      const picked = component.rootGroup().rules[0] as any;
      component.setConditionOperator(picked.id, operator);
      values.forEach((value) => component.toggleCategory(picked.id, value));
      return component.exportFilterLogic().rules[0];
    }

    it('sends a binary level as the integer 0 or 1, typed integer', () => {
      const rule = exportedRule(
        { code: 'sex', label: 'Sex', type: 'binary', enumerations: [{ code: '0', label: 'Male' }, { code: '1', label: 'Female' }] },
        ['0']
      );
      expect(rule).toMatchObject({ field: 'sex', type: 'integer', input: 'select', value: 0 });
    });

    it('sends the picked dataset codes as integers for in', () => {
      const rule = exportedRule(
        { code: 'dataset', label: 'Dataset', type: 'nominal', enumerations: [{ code: '12', label: 'EDSD' }, { code: '13', label: 'PPMI' }] },
        ['12', '13'],
        'IN'
      );
      expect(rule).toMatchObject({ type: 'integer', value: [12, 13] });
    });

    it('keeps a text-coded categorical level a string', () => {
      const rule = exportedRule(
        { code: 'legacy', label: 'Legacy', type: 'nominal', enumerations: [{ code: 'M', label: 'Male' }] },
        ['M']
      );
      expect(rule).toMatchObject({ type: 'string', value: 'M' });
    });

    it('sends an integer-coded visitid level as the integer code, typed integer', () => {
      const rule = exportedRule(
        { code: 'visitid', label: 'Visit', type: 'nominal', enumerations: [{ code: '1', label: 'Baseline' }, { code: '2', label: 'Follow-up' }] },
        ['1']
      );
      expect(rule).toMatchObject({ field: 'visitid', type: 'integer', input: 'select', value: 1 });
    });

    it('keeps a text-coded visitid level a string', () => {
      const rule = exportedRule(
        { code: 'visitid', label: 'Visit', type: 'nominal', enumerations: [{ code: 'BL', label: 'Baseline' }] },
        ['BL']
      );
      expect(rule).toMatchObject({ field: 'visitid', type: 'string', input: 'select', value: 'BL' });
    });

    it('keeps a leading-zero visitid code a string, which exaflow stores as text', () => {
      const rule = exportedRule(
        { code: 'visitid', label: 'Visit', type: 'nominal', enumerations: [{ code: '07', label: 'Week 7' }] },
        ['07']
      );
      expect(rule).toMatchObject({ field: 'visitid', type: 'string', input: 'select', value: '07' });
    });
  });

  it('reads a bare category-rule condition into one visible condition', () => {
    fixture.componentRef.setInput('filterLogic', {
      id: 'clinical_sdr',
      field: 'clinical_sdr',
      operator: 'in',
      value: ['1', '2'],
      type: 'string',
    });
    fixture.detectChanges();

    expect(component.activeRulesCount()).toBe(1);
    const condition = component.rootGroup().rules[0] as any;
    expect(condition.operator).toBe('IN');
    expect(condition.values).toEqual(['1', '2']);
  });

  it('exportFilterLogic returns payload without writing cohort filters', () => {
    const root = component.rootGroup();
    component.addCondition(root.id, 0);
    const condition = component.rootGroup().rules[0] as any;
    component.onConditionVariableTextChange(condition.id, 'Age (continuous)');
    component.setConditionOperator(condition.id, '>');
    component.setConditionValue(condition.id, '2');

    const logic = component.exportFilterLogic();

    expect(logic).toEqual(expect.objectContaining({
      condition: expect.any(String),
      rules: expect.any(Array),
      valid: true,
    }));
    expect(analysisStudio.setFilters).not.toHaveBeenCalled();
    expect(analysisStudio.setFilterLogic).not.toHaveBeenCalled();
  });

  describe('unavailable variables', () => {
    function openCondition(): any {
      component.ensureFirstCondition();
      fixture.detectChanges();
      return component.rootGroup().rules[0];
    }

    it('lists an unavailable variable grayed with the datasets that lack it, and does not resolve it', () => {
      analysisStudio.unavailableVariables.set(new Map([['sex', ['Dataset B']]]));
      const condition = openCondition();

      const options = Array.from<HTMLOptionElement>(fixture.nativeElement.querySelectorAll('datalist option'));
      const sexOption = options.find((option) => option.value === 'Sex (nominal)')!;
      expect(sexOption.getAttribute('label')).toBe('Not available in: Dataset B');
      const ageOption = options.find((option) => option.value === 'Age (continuous)')!;
      expect(ageOption.getAttribute('label')).toBeNull();

      component.onConditionVariableTextChange(condition.id, 'Sex (nominal)');
      fixture.detectChanges();
      const updated = component.rootGroup().rules[0] as any;
      expect(updated.field).toBe('');
      expect(updated.values).toEqual([]);
      const input = fixture.nativeElement.querySelector('.field-variable input') as HTMLInputElement;
      expect(input.classList).toContain('is-unavailable');
      expect(input.getAttribute('title')).toBe('Not available in: Dataset B');
      expect(fixture.nativeElement.querySelector('.filter-unavailable-note')?.textContent?.trim())
        .toBe('Not available in: Dataset B');

      component.onConditionVariableTextChange(condition.id, 'Age (continuous)');
      expect((component.rootGroup().rules[0] as any).field).toBe('age');
    });

    it('says which datasets lack a typed unavailable variable when saving', () => {
      analysisStudio.unavailableVariables.set(new Map([['sex', ['Dataset B', 'Dataset C']]]));
      const condition = openCondition();
      component.onConditionVariableTextChange(condition.id, 'Sex (nominal)');

      component.saveFilters();

      expect(component.filterError()).toBe('Sex is not available in: Dataset B, Dataset C.');
      expect(analysisStudio.setFilters).not.toHaveBeenCalled();
      expect(analysisStudio.setFilterLogic).not.toHaveBeenCalled();

      component.onConditionVariableTextChange(condition.id, 'nothing like this');
      component.saveFilters();
      expect(component.filterError()).toBe('Choose a variable for every condition.');
    });

    it('keeps a condition chosen before its variable became unavailable, grayed in the resting row', () => {
      const condition = openCondition();
      component.onConditionVariableTextChange(condition.id, 'Sex (nominal)');
      expect((component.rootGroup().rules[0] as any).field).toBe('sex');

      analysisStudio.unavailableVariables.set(new Map([['sex', ['Dataset B']]]));
      fixture.detectChanges();

      expect((component.rootGroup().rules[0] as any).field).toBe('sex');
      const compact = fixture.nativeElement.querySelector('.compact-variable') as HTMLElement;
      expect(compact.classList).toContain('is-unavailable');
      expect(compact.getAttribute('aria-disabled')).toBe('true');
      expect(compact.getAttribute('title')).toBe('Not available in: Dataset B');
    });
  });
});
