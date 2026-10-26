import type { Mock } from 'vitest';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { AnalysisStudioService } from '../../../../services/analysis-studio.service';
import { AlgorithmRoleAssignmentComponent } from './algorithm-role-assignment.component';

describe('AlgorithmRoleAssignmentComponent', () => {
  let fixture: ComponentFixture<AlgorithmRoleAssignmentComponent>;
  let analysisStudioService: {
    algorithmAssignableVariables: ReturnType<typeof signal<any[]>>;
    algorithmY: ReturnType<typeof signal<any[]>>;
    algorithmX: ReturnType<typeof signal<any[]>>;
    setAlgorithmY: Mock;
    setAlgorithmX: Mock;
    unavailableVariables: ReturnType<typeof signal<ReadonlyMap<string, readonly string[]>>>;
  };

  const age = { code: 'age', label: 'Age', type: 'continuous' };
  const sex = { code: 'sex', label: 'Sex', type: 'nominal' };
  const bmi = { code: 'bmi', label: 'BMI', type: 'continuous' };
  const derived = { code: 'derived_col', label: 'Derived column', type: 'continuous', isCreatedColumn: true };

  beforeEach(async () => {
    analysisStudioService = {
      algorithmAssignableVariables: signal<any[]>([age, sex, bmi, derived]),
      algorithmY: signal<any[]>([]),
      algorithmX: signal<any[]>([]),
      unavailableVariables: signal<ReadonlyMap<string, readonly string[]>>(new Map()),
      setAlgorithmY: vi.fn().mockImplementation((nodes: any[]) => {
        analysisStudioService.algorithmY.set(nodes);
      }),
      setAlgorithmX: vi.fn().mockImplementation((nodes: any[]) => {
        analysisStudioService.algorithmX.set(nodes);
      }),
    };

    await TestBed.configureTestingModule({
      imports: [AlgorithmRoleAssignmentComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: AnalysisStudioService, useValue: analysisStudioService },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(AlgorithmRoleAssignmentComponent);
    fixture.detectChanges();
  });

  it('assigns a pool member to y via setAlgorithmY', () => {
    fixture.componentInstance.assignTo('y', age);

    expect(analysisStudioService.setAlgorithmY).toHaveBeenCalledWith([age]);
    expect(analysisStudioService.algorithmY()).toEqual([age]);
  });

  it('assigns a pool member to x via setAlgorithmX', () => {
    fixture.componentInstance.assignTo('x', sex);

    expect(analysisStudioService.setAlgorithmX).toHaveBeenCalledWith([sex]);
    expect(analysisStudioService.algorithmX()).toEqual([sex]);
  });

  it('routes a pool role change through assignTo', () => {
    fixture.componentInstance.onPoolSetRole({ node: age, role: 'y' });

    expect(analysisStudioService.setAlgorithmY).toHaveBeenCalledWith([age]);
    expect(analysisStudioService.algorithmY()).toEqual([age]);
  });

  it('ignores a pool role change with an empty role', () => {
    fixture.componentInstance.onPoolSetRole({ node: age, role: '' });

    expect(analysisStudioService.setAlgorithmY).not.toHaveBeenCalled();
    expect(analysisStudioService.setAlgorithmX).not.toHaveBeenCalled();
  });

  it('removes a member from a role via setAlgorithmY/setAlgorithmX', () => {
    analysisStudioService.algorithmY.set([age, bmi]);
    analysisStudioService.algorithmX.set([sex]);
    fixture.detectChanges();

    fixture.componentInstance.removeFrom('y', age);
    expect(analysisStudioService.setAlgorithmY).toHaveBeenCalledWith([bmi]);
    expect(analysisStudioService.algorithmY()).toEqual([bmi]);

    fixture.componentInstance.removeFrom('x', sex);
    expect(analysisStudioService.setAlgorithmX).toHaveBeenCalledWith([]);
    expect(analysisStudioService.algorithmX()).toEqual([]);
  });

  it('renders a created badge for nodes flagged as created columns', () => {
    analysisStudioService.algorithmY.set([derived]);
    fixture.detectChanges();

    expect(fixture.componentInstance.isCreated(derived)).toBe(true);
    expect(fixture.componentInstance.isCreated(age)).toBe(false);
    const nativeElement = fixture.nativeElement as HTMLElement;
    expect(nativeElement.textContent).toContain('Derived column');
    expect(nativeElement.querySelector('.role-chip-created')).toBeTruthy();
  });

  it('assigning to y removes the node from x (disjoint roles)', () => {
    analysisStudioService.algorithmX.set([age]);
    fixture.detectChanges();

    fixture.componentInstance.assignTo('y', age);

    expect(analysisStudioService.setAlgorithmX).toHaveBeenCalledWith([]);
    expect(analysisStudioService.setAlgorithmY).toHaveBeenCalledWith([age]);
    expect(analysisStudioService.algorithmX()).toEqual([]);
    expect(analysisStudioService.algorithmY()).toEqual([age]);
  });

  it('assigning to x removes the node from y (disjoint roles)', () => {
    analysisStudioService.algorithmY.set([bmi]);
    fixture.detectChanges();

    fixture.componentInstance.assignTo('x', bmi);

    expect(analysisStudioService.setAlgorithmY).toHaveBeenCalledWith([]);
    expect(analysisStudioService.setAlgorithmX).toHaveBeenCalledWith([bmi]);
    expect(analysisStudioService.algorithmY()).toEqual([]);
    expect(analysisStudioService.algorithmX()).toEqual([bmi]);
  });

  it('assigning an already-assigned node is a no-op and keeps it out of the other role', () => {
    analysisStudioService.algorithmY.set([sex]);
    fixture.detectChanges();
    analysisStudioService.setAlgorithmY.mockClear();
    analysisStudioService.setAlgorithmX.mockClear();

    fixture.componentInstance.assignTo('y', sex);

    expect(analysisStudioService.setAlgorithmY).not.toHaveBeenCalled();
    expect(analysisStudioService.setAlgorithmX).not.toHaveBeenCalled();
    expect(analysisStudioService.algorithmY()).toEqual([sex]);
    expect(analysisStudioService.algorithmX()).toEqual([]);
  });

  it('drops a chip dragged into the other role slot', () => {
    analysisStudioService.algorithmX.set([age]);
    fixture.detectChanges();

    const previous = {} as any;
    // Move age from predictors to outcome.
    fixture.componentInstance.onChipDrop(
      { previousContainer: previous, container: {}, item: { data: age } } as any,
      'y',
    );
    expect(analysisStudioService.algorithmX()).toEqual([]);
    expect(analysisStudioService.algorithmY()).toEqual([age]);

    // Releasing inside its own slot changes nothing.
    fixture.componentInstance.onChipDrop(
      { previousContainer: previous, container: previous, item: { data: age } } as any,
      'y',
    );
    expect(analysisStudioService.algorithmY()).toEqual([age]);
  });

  it('renders the role band as a horizontal strip above the pool', () => {
    analysisStudioService.algorithmY.set([age]);
    analysisStudioService.algorithmX.set([sex, bmi]);
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const band = root.querySelector<HTMLElement>('.role-band')!;
    const rails = root.querySelector<HTMLElement>('.rails')!;
    const outcome = rails.querySelector<HTMLElement>('.rail--y')!;
    const predictor = rails.querySelector<HTMLElement>('.rail--x')!;

    expect(getComputedStyle(rails).display).toBe('flex');
    expect(band.textContent).toContain('Roles');
    expect(band.textContent).toContain('Outcome');
    expect(band.textContent).toContain('Predictors');
    // Outcome and predictor sit on the same band row.
    expect(Math.abs(outcome.getBoundingClientRect().top - predictor.getBoundingClientRect().top))
      .toBeLessThanOrEqual(1);
    // The collapsible pool lives below the band.
    const pool = root.querySelector<HTMLElement>('app-role-variable-pool')!;
    expect(pool).toBeTruthy();
    expect(pool.getBoundingClientRect().top).toBeGreaterThanOrEqual(band.getBoundingClientRect().bottom - 1);
  });

  it('grays an unavailable assigned chip, undraggable and removable', () => {
    analysisStudioService.algorithmY.set([sex]);
    analysisStudioService.unavailableVariables.set(new Map([['sex', ['Dataset B']]]));
    fixture.detectChanges();

    const chip = fixture.nativeElement.querySelector('.chip--y') as HTMLElement;
    expect(chip.classList).toContain('is-unavailable');
    expect(chip.classList).toContain('cdk-drag-disabled');
    expect(chip.getAttribute('aria-disabled')).toBe('true');
    expect(chip.getAttribute('title')).toBe('Not available in: Dataset B');

    fixture.componentInstance.assignTo('x', sex);
    expect(analysisStudioService.algorithmY()).toEqual([sex]);
    expect(analysisStudioService.setAlgorithmX).not.toHaveBeenCalled();

    (chip.querySelector('.chip-x') as HTMLButtonElement).click();
    expect(analysisStudioService.setAlgorithmY).toHaveBeenCalledWith([]);
  });
});