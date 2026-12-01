import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { CdkDragDrop, DragDropModule } from '@angular/cdk/drag-drop';
import { AnalysisStudioService } from '../../../../services/analysis-studio.service';
import { unavailableTooltipFor } from '../../../../core/variable-availability.utils';
import { RoleVariablePoolComponent } from '../role-variable-pool/role-variable-pool.component';

type AlgorithmRole = 'y' | 'x';
type PoolRole = AlgorithmRole | '';

@Component({
  selector: 'app-algorithm-role-assignment',
  imports: [DragDropModule, RoleVariablePoolComponent],
  templateUrl: './algorithm-role-assignment.component.html',
  styleUrl: './algorithm-role-assignment.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AlgorithmRoleAssignmentComponent {
  private readonly analysisStudioService = inject(AnalysisStudioService);

  readonly y = this.analysisStudioService.algorithmY;
  readonly x = this.analysisStudioService.algorithmX;

  /** A chip released over the other slot moves there; drops inside its own slot are ignored. */
  onChipDrop(event: CdkDragDrop<unknown>, role: AlgorithmRole): void {
    if (event.previousContainer === event.container) return;
    this.assignTo(role, event.item.data);
  }

  /** Role change from the pool roster; the pool owns filtering and collapse state. */
  onPoolSetRole(event: { node: any; role: PoolRole }): void {
    if (event.role) this.assignTo(event.role, event.node);
  }

  assignTo(role: AlgorithmRole, node: any): void {
    // Missing from a selected dataset: cannot be given a role or moved between roles.
    if (this.isUnavailable(node)) return;
    const target = role === 'y' ? this.y() : this.x();
    // Guard: a node can never appear in both roles. If it is already in the
    // target role, assigning again is a no-op; if it is in the opposite role,
    // remove it there so the roles stay disjoint.
    if (target.some((v) => v.code === node.code)) return;
    const opposite = role === 'y' ? this.x() : this.y();
    const otherNext = opposite.filter((v) => v.code !== node.code);
    const next = [...target, node];
    if (role === 'y') {
      this.analysisStudioService.setAlgorithmX(otherNext);
      this.analysisStudioService.setAlgorithmY(next);
    } else {
      this.analysisStudioService.setAlgorithmY(otherNext);
      this.analysisStudioService.setAlgorithmX(next);
    }
  }

  removeFrom(role: AlgorithmRole, node: any): void {
    const list = role === 'y' ? this.y() : this.x();
    const next = list.filter((v) => v.code !== node.code);
    if (role === 'y') {
      this.analysisStudioService.setAlgorithmY(next);
    } else {
      this.analysisStudioService.setAlgorithmX(next);
    }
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