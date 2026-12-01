import { ChangeDetectionStrategy, Component, computed, inject, output, signal } from '@angular/core';
import { AnalysisStudioService } from '../../../../services/analysis-studio.service';
import { unavailableTooltipFor } from '../../../../core/variable-availability.utils';

type AlgorithmRole = 'y' | 'x';
type PoolRole = AlgorithmRole | '';

/**
 * The unassigned-variable pool: a collapsible panel holding the filter box and
 * the roster of variables not yet given a role. The whole panel folds away to
 * its header when collapsed. Role changes are emitted to the parent so the
 * single assignment path (rails + pool) stays in one place.
 */
@Component({
  selector: 'app-role-variable-pool',
  templateUrl: './role-variable-pool.component.html',
  styleUrl: './role-variable-pool.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RoleVariablePoolComponent {
  private readonly analysisStudioService = inject(AnalysisStudioService);

  private readonly assignable = this.analysisStudioService.algorithmAssignableVariables;
  private readonly y = this.analysisStudioService.algorithmY;
  private readonly x = this.analysisStudioService.algorithmX;

  readonly poolFilter = signal('');
  /** Collapsible: the whole pool (search + list) folds away to its header. */
  readonly expanded = signal(true);

  /** Assignable pool members not yet assigned to either role. */
  readonly source = computed(() => {
    const inY = new Set(this.y().map((v) => v.code));
    const inX = new Set(this.x().map((v) => v.code));
    return this.assignable().filter((v) => !inY.has(v.code) && !inX.has(v.code));
  });

  /** Unassigned variables only — assigned ones live as chips in the role slots. */
  readonly filteredPool = computed(() => {
    const q = this.poolFilter().trim().toLowerCase();
    const list = this.source();
    if (!q) return list;
    return list.filter((node) => {
      const name = this.label(node).toLowerCase();
      const type = String(node?.type ?? '').toLowerCase();
      return name.includes(q) || type.includes(q);
    });
  });

  /** Emitted so the parent keeps the single role-assignment path (rails + pool). */
  readonly setRole = output<{ node: any; role: PoolRole }>();

  onFilter(event: Event): void {
    this.poolFilter.set((event.target as HTMLInputElement).value);
  }

  clearFilter(): void {
    this.poolFilter.set('');
  }

  toggle(): void {
    this.expanded.update((value) => !value);
  }

  onSetRole(node: any, role: PoolRole): void {
    if (this.isUnavailable(node)) return;
    this.setRole.emit({ node, role });
  }

  /** Roving radiogroup: Left/Right move the role and keep focus on the chosen radio. */
  onRoleKeydown(event: KeyboardEvent, node: any): void {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const role: AlgorithmRole = event.key === 'ArrowRight' ? 'x' : 'y';
    const tray = (event.target as HTMLElement).closest('.role-tray');
    this.onSetRole(node, role);
    requestAnimationFrame(() => {
      tray?.querySelector<HTMLButtonElement>(`button[data-role="${role}"]`)?.focus();
    });
  }

  roleOf(node: any): PoolRole {
    if (this.isAssigned(node, 'y')) return 'y';
    if (this.isAssigned(node, 'x')) return 'x';
    return '';
  }

  isAssigned(node: any, role: AlgorithmRole): boolean {
    const list = role === 'y' ? this.y() : this.x();
    return list.some((v) => v.code === node.code);
  }

  label(node: any): string {
    return node?.label ?? node?.name ?? node?.code ?? '';
  }

  /** "Not available in: …" for a variable missing from a selected dataset, '' otherwise. */
  unavailableTooltip(node: any): string {
    return unavailableTooltipFor(this.analysisStudioService.unavailableVariables(), { code: node?.code });
  }

  isUnavailable(node: any): boolean {
    return this.unavailableTooltip(node) !== '';
  }

  isCreated(node: any): boolean {
    return !!node?.isCreatedColumn;
  }
}