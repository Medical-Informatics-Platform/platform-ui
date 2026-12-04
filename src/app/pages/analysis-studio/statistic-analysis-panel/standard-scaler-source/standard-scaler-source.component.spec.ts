import type { Mock } from 'vitest';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';

import { AnalysisStudioService } from '../../../../services/analysis-studio.service';
import { StandardScalerSourceComponent } from './standard-scaler-source.component';

describe('StandardScalerSourceComponent', () => {
  let fixture: ComponentFixture<StandardScalerSourceComponent>;
  let component: StandardScalerSourceComponent;
  let studio: {
    selectedVariables: Mock;
    algorithmAssignableVariables: Mock;
    appliedTransformations: ReturnType<typeof signal<any[]>>;
    upsertTransformation: Mock;
    outputsInUse: Mock;
    removeTransformation: Mock;
  };
  /** Live pool behind the studio mocks: a signal so computed reactivity works in tests. */
  let variablePool: ReturnType<typeof signal<any[]>>;

  const variables = [
    { code: 'crp', label: 'CRP', type: 'real' },
    { code: 'subjectage', label: 'Age', type: 'real' },
    { code: 'sex', label: 'Sex', type: 'nominal', enumerations: [{ code: 'M' }, { code: 'F' }] },
  ];

  beforeEach(async () => {
    variablePool = signal<any[]>(variables);
    studio = {
      selectedVariables: vi.fn(() => variablePool()),
      algorithmAssignableVariables: vi.fn(() => variablePool()),
      appliedTransformations: signal([] as any[]),
      outputsInUse: vi.fn().mockReturnValue([]),
      upsertTransformation: vi.fn((step: any) => {
        const current = studio.appliedTransformations();
        const index = current.findIndex((existing) => existing.id === step.id);
        studio.appliedTransformations.set(
          index === -1 ? [...current, step] : current.map((existing, i) => (i === index ? step : existing)),
        );
      }),
      removeTransformation: vi.fn((id: string) => {
        studio.appliedTransformations.set(studio.appliedTransformations().filter((step) => step.id !== id));
      }),
    };

    await TestBed.configureTestingModule({
      imports: [StandardScalerSourceComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: AnalysisStudioService, useValue: studio },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(StandardScalerSourceComponent);
    fixture.componentRef.setInput('stepId', 'scaler-step-1');
    component = fixture.componentInstance;
  });

  it('applies one standard_scaler step with sources and matching names', () => {
    fixture.detectChanges();

    component.toggleSource('crp');
    component.toggleSource('subjectage');
    component.apply();

    expect(studio.upsertTransformation).toHaveBeenCalledWith({
      id: 'scaler-step-1',
      name: 'standard_scaler',
      parameters: {
        source_variables: ['crp', 'subjectage'],
        new_column_names: ['crp_scaled', 'subjectage_scaled'],
      },
    });
  });

  it('offers only numerical variables and keeps pool order', () => {
    fixture.detectChanges();

    expect(component.sourcePool().map((variable: any) => variable.code)).toEqual(['crp', 'subjectage']);

    component.toggleSource('subjectage');
    component.toggleSource('crp');
    expect(component.selectedSources()).toEqual(['crp', 'subjectage']);
  });

  it('never submits a source that left the pool', () => {
    fixture.detectChanges();

    component.toggleSource('crp');
    component.toggleSource('subjectage');

    // The variable drops out of the analysis upstream (step 1 pool shrinkage).
    variablePool.set([variables[0]]);
    fixture.detectChanges();

    expect(component.validSources()).toEqual(['crp']);
    expect(component.canApply()).toBe(true);

    component.apply();
    expect(studio.upsertTransformation).toHaveBeenCalledWith({
      id: 'scaler-step-1',
      name: 'standard_scaler',
      parameters: {
        source_variables: ['crp'],
        new_column_names: ['crp_scaled'],
      },
    });
  });

  it('drops a deselected source name and restores the default on reselect', () => {
    fixture.detectChanges();

    component.toggleSource('crp');
    component.setColumnName('crp', 'my_crp');
    component.toggleSource('crp');
    expect(component.columnNameFor('crp')).toBe('');

    component.toggleSource('crp');
    expect(component.columnNameFor('crp')).toBe('crp_scaled');
  });

  it('does not apply blank, invalid, or duplicate names', () => {
    fixture.detectChanges();

    component.toggleSource('crp');
    component.toggleSource('subjectage');

    component.setColumnName('crp', '  ');
    component.apply();
    expect(studio.upsertTransformation).not.toHaveBeenCalled();

    component.setColumnName('crp', '9bad');
    component.apply();
    expect(component.error()).toMatch(/letters, digits and underscores/);
    expect(studio.upsertTransformation).not.toHaveBeenCalled();

    component.setColumnName('crp', 'same');
    component.setColumnName('subjectage', 'same');
    component.apply();
    expect(component.error()).toBe('Column names must be unique.');
    expect(studio.upsertTransformation).not.toHaveBeenCalled();
  });

  it('refuses a name the stage reports as used', () => {
    fixture.componentRef.setInput('columnNameError', () => 'Name already used');
    fixture.detectChanges();

    component.toggleSource('crp');
    component.apply();

    expect(component.error()).toBe('Name already used');
    expect(studio.upsertTransformation).not.toHaveBeenCalled();
  });

  it('blocks apply while a later step reads an output column', () => {
    studio.outputsInUse.mockReturnValue(['crp_scaled']);
    fixture.detectChanges();

    component.toggleSource('crp');
    component.apply();

    expect(component.error()).toBe('Used by a later step: crp_scaled');
    expect(studio.upsertTransformation).not.toHaveBeenCalled();
  });

  it('shows the applied summary and removes through the studio', () => {
    studio.appliedTransformations.set([
      {
        id: 'scaler-step-1',
        name: 'standard_scaler',
        parameters: { source_variables: ['crp'], new_column_names: ['crp_scaled'] },
      },
    ]);
    fixture.detectChanges();

    expect(component.applied()).toEqual({ source_variables: ['crp'], new_column_names: ['crp_scaled'] });

    component.remove();
    expect(studio.removeTransformation).toHaveBeenCalledWith('scaler-step-1');
  });

  it('gates remove on canRemove', () => {
    fixture.componentRef.setInput('canRemove', false);
    fixture.detectChanges();

    component.remove();
    expect(studio.removeTransformation).not.toHaveBeenCalled();
  });
});