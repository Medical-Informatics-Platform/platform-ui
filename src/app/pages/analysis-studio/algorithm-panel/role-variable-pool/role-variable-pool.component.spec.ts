import { provideZonelessChangeDetection, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { AnalysisStudioService } from '../../../../services/analysis-studio.service';
import { RoleVariablePoolComponent } from './role-variable-pool.component';

describe('RoleVariablePoolComponent', () => {
  let fixture: ComponentFixture<RoleVariablePoolComponent>;
  let analysisStudioService: {
    algorithmAssignableVariables: ReturnType<typeof signal<any[]>>;
    algorithmY: ReturnType<typeof signal<any[]>>;
    algorithmX: ReturnType<typeof signal<any[]>>;
    unavailableVariables: ReturnType<typeof signal<ReadonlyMap<string, readonly string[]>>>;
  };

  const age = { code: 'age', label: 'Age', type: 'real' };
  const sex = { code: 'sex', label: 'Sex', type: 'nominal' };
  const bmi = { code: 'bmi', label: 'BMI', type: 'real' };
  const derived = { code: 'derived_col', label: 'Derived column', type: 'real', isCreatedColumn: true };

  beforeEach(async () => {
    analysisStudioService = {
      algorithmAssignableVariables: signal<any[]>([age, sex, bmi, derived]),
      algorithmY: signal<any[]>([]),
      algorithmX: signal<any[]>([]),
      unavailableVariables: signal<ReadonlyMap<string, readonly string[]>>(new Map()),
    };

    await TestBed.configureTestingModule({
      imports: [RoleVariablePoolComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: AnalysisStudioService, useValue: analysisStudioService },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(RoleVariablePoolComponent);
    fixture.detectChanges();
  });

  it('lists only unassigned variables and hides assigned ones', () => {
    analysisStudioService.algorithmY.set([age]);
    fixture.detectChanges();

    expect(fixture.componentInstance.source().some((n) => n.code === 'age')).toBe(false);
    expect(fixture.componentInstance.roleOf(age)).toBe('y');
    expect((fixture.nativeElement as HTMLElement).querySelector('.roster')?.textContent).not.toContain('Age');
  });

  it('filters the roster by name or type', () => {
    fixture.componentInstance.onFilter({ target: { value: 'nom' } } as unknown as Event);
    fixture.detectChanges();

    const names = fixture.componentInstance.filteredPool().map((n) => n.code);
    expect(names).toEqual(['sex']);
  });

  it('emits setRole when a role button is clicked and refuses unavailable rows', () => {
    const emitted: any[] = [];
    fixture.componentInstance.setRole.subscribe((e) => emitted.push(e));

    const buttons = (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('.roster .roles button');
    expect(buttons.length).toBe(8); // 4 pool rows x 2 roles
    expect(buttons[0].textContent).toContain('Outcome');
    expect(buttons[1].textContent).toContain('Predictor');
    buttons[0].click(); // first roster row is age; assign it as outcome
    expect(emitted).toEqual([{ node: age, role: 'y' }]);

    analysisStudioService.unavailableVariables.set(new Map([['sex', ['Dataset B']]]));
    fixture.detectChanges();
    const sexRow = Array.from<HTMLElement>(fixture.nativeElement.querySelectorAll('li.row'))
      .find((item) => item.textContent?.includes('Sex'))!;
    const outcome = sexRow.querySelector('button[data-role="y"]') as HTMLButtonElement;
    expect(sexRow.classList).toContain('is-unavailable');
    expect(sexRow.getAttribute('aria-disabled')).toBeNull();
    expect(sexRow.querySelector('.sr-only')?.textContent).toContain('Not available in: Dataset B');
    expect(outcome.getAttribute('aria-disabled')).toBe('true');
    expect(sexRow.querySelector('.role-tray')?.getAttribute('aria-describedby')).toBe('unavail-sex');
    outcome.click();
    expect(emitted.length).toBe(1); // no new emission for the unavailable row
  });

  it('collapses to just the header and expands back', () => {
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('.roster')).toBeTruthy();

    fixture.componentInstance.toggle();
    fixture.detectChanges();
    expect(root.querySelector('.roster')).toBeNull();
    expect(root.querySelector('.pool-search')).toBeNull();
    expect(root.querySelector('.pool-toggle')?.getAttribute('aria-expanded')).toBe('false');

    (root.querySelector('.pool-toggle') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(root.querySelector('.roster')).toBeTruthy();
    expect(root.querySelector('.pool-toggle')?.getAttribute('aria-expanded')).toBe('true');
  });

  it('renders a created badge for created-column rows', () => {
    expect(fixture.componentInstance.isCreated(derived)).toBe(true);
    expect(fixture.componentInstance.isCreated(age)).toBe(false);
    expect(fixture.nativeElement.querySelector('.role-chip-created')).toBeTruthy();
  });

  it('moves the role with Arrow keys and keeps a roving tabindex', () => {
    const emitted: any[] = [];
    fixture.componentInstance.setRole.subscribe((e) => emitted.push(e));

    const firstRow = (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('li.row')!;
    const yBtn = firstRow.querySelector<HTMLButtonElement>('button[data-role="y"]')!;
    const xBtn = firstRow.querySelector<HTMLButtonElement>('button[data-role="x"]')!;
    // Unassigned row: only the first radio is a tab stop.
    expect(yBtn.getAttribute('tabindex')).toBe('0');
    expect(xBtn.getAttribute('tabindex')).toBe('-1');

    yBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(emitted).toEqual([{ node: age, role: 'x' }]);
  });

  it('caps the roster at five rows and scrolls the overflow', () => {
    analysisStudioService.algorithmAssignableVariables.set([
      age,
      sex,
      bmi,
      derived,
      { code: 'a', label: 'A', type: 'real' },
      { code: 'b', label: 'B', type: 'real' },
      { code: 'c', label: 'C', type: 'real' },
    ]);
    fixture.detectChanges();

    const roster = (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('.roster')!;
    const style = getComputedStyle(roster);

    expect(style.overflowY).toBe('auto');
    expect(style.maxHeight).toBe('220px');
  });
});