import * as d3 from 'd3';
import {
  EMPTY_UNAVAILABLE_VARIABLES,
  UnavailableVariablesMap,
  unavailableDatasetsFor,
  unavailableVariableTooltip,
} from '../../../../core/variable-availability.utils';

/**
 * Partially available leaves (missing in some selected dataset, see variable-availability.utils):
 * view only — clickable to plot, but never added to the analysis. Grey, not amber:
 * "not available everywhere" reads as disabled, not as a category colour.
 */
export const PARTIAL_AVAILABILITY_FILL = '#94a3b8';
/** Dashed outline keeps the "not everywhere available" signal without hiding the leaf. */
const UNAVAILABLE_STROKE_DASH = '3 2';

// helpers
// Splits labels


// Creates label + background rect
function createLabelGroup(
  group: d3.Selection<SVGGElement, any, any, any>,
  d: any,
  isSelected: boolean,
) {
  group.selectAll('*').remove();

  const label = d.data.label || '';
  const maxCharsPerLine = 20;

  // Split label into lines
  const words = label.split(/\s+/);
  const lines: string[] = [];
  let currentLine: string[] = [];

  words.forEach((word: string) => {
    const potentialLine = [...currentLine, word].join(' ');
    if (potentialLine.length <= maxCharsPerLine) {
      currentLine.push(word);
    } else {
      if (currentLine.length > 0) lines.push(currentLine.join(' '));
      currentLine = [word];
    }
  });
  if (currentLine.length > 0) lines.push(currentLine.join(' '));

  const fontSize = d.children ? 15 : 10;
  const hangFromTop = !!d.children;

  const textNode = group
    .append('text')
    .attr('class', 'label')
    .attr('text-anchor', 'middle')
    .style('font-size', `${fontSize}px`)
    .style('font-weight', '600')
    // Same size and weight on every bubble; only the ink changes. White on the
    // selection blue is ~6.9:1, and an outline blurs it, so only the unselected
    // label keeps its white halo.
    .style('fill', isSelected ? '#ffffff' : '#0f172a');

  if (!isSelected) {
    textNode
      .style('paint-order', 'stroke')
      .style('stroke', 'rgba(255,255,255,0.9)')
      .style('stroke-width', 2)
      .style('stroke-linejoin', 'round');
  }

  // Add tspans
  lines.forEach((lineStr, i) => {
    const firstDy = hangFromTop
      ? '1em'
      : (lines.length === 1 ? '0.35em' : `-${(lines.length - 1) * 0.6}em`);
    textNode.append('tspan')
      .attr('x', 0)
      .attr('dy', i === 0 ? firstDy : '1.2em')
      .text(lineStr);
  });

  if (!d.children) return;
}

// Get code/id from nodes
const codeOf = (x: any): string | undefined =>
  x?.code ?? x?.uniqueId ?? x?.id ??
  x?.data?.code ?? x?.data?.uniqueId ?? x?.data?.id ??
  x?.label;

// Turns input arrays into new Set<string> -- copies
const toCodeSet = (arr: any[] | undefined | null): Set<string> =>
  new Set(
    ([...(arr ?? [])] as any[]) // shallow copy
      .map(codeOf)
      .filter((v): v is string => !!v)
  );

/** Text alternative for the packed chart: the shape of the data, not the 294 circles. */
const bubbleChartLabel = (root: d3.HierarchyNode<any>): string => {
  const nodes = root.descendants().slice(1);
  const groups = nodes.filter((d) => d.children).length;
  const leaves = nodes.length - groups;
  const groupWord = groups === 1 ? 'group' : 'groups';
  const leafWord = leaves === 1 ? 'variable' : 'variables';
  return (
    `Variable hierarchy bubble chart, ${groups} ${groupWord} and ${leaves} ${leafWord}. ` +
    `Double-click a bubble to add it to the pool, or use the search field to find a variable by name.`
  );
};

export type BubbleColorConfig = {
  variable: string;
  covariate: string;
  filter: string;
  selected: string;
  /** Ring of the selected bubble: a darker step of the same selection blue. */
  selectedRing: string;
  groupStart: string;
  groupEnd: string;
};

/**
 * The component reads `--primary-color` / `--primary-dark` when it renders
 * (see BubbleChartComponent.selectionColors); these are the fallbacks. Selection
 * is the page's primary-blue idiom, not the old steel-blue slate.
 */
export const DEFAULT_BUBBLE_COLORS: BubbleColorConfig = {
  variable: '#ffba08',     // MIP golden yellow
  covariate: '#bba66f',    // MIP tan/beige
  filter: '#483300',       // MIP dark brown
  selected: '#2b33e9',     // --primary-color
  selectedRing: '#1b21a3', // --primary-dark
  groupStart: '#c8d5f0',   // Light pale blue
  groupEnd: '#3340e8',     // Deep blue
};

// Calculate leaf color
const colorForLeaf = (
  d: any,
  sets: { vars: Set<string>; filters: Set<string> },
  colors: BubbleColorConfig,
  tutorialHighlightCode: string | null,
  tutorialHighlightColor: string
): string => {
  const code = codeOf(d.data);
  if (!code) return 'white';
  if (tutorialHighlightCode && code === tutorialHighlightCode) return tutorialHighlightColor;
  if (sets.vars.has(code)) return colors.variable; // variable
  if (sets.filters.has(code)) return colors.filter; // filter
  return 'white';
};

// MAIN FACTORY

export function createZoomableCirclePacking(
  data: any,
  container: HTMLElement,
  onNodeClick: (node: any) => void,
  onNodeDoubleClick: (node: any) => void,
  options?: {
    selectedVariables?: any[];
    selectedFilters?: any[];
    colors?: Partial<BubbleColorConfig>;
    tutorialHighlightCode?: string | null;
    tutorialHighlightColor?: string;
    unavailableVariables?: UnavailableVariablesMap;
    onAnimationStart?: () => void;
    onAnimationEnd?: () => void;
    onFocusChange?: (path: Array<{ code: string; label: string }>) => void;
  }
): {
  zoomToNode: (d: any) => void;
  refreshColors: (opts?: any) => void;
  resetZoom: () => void;
  destroy?: () => void;
} {

  // local snapshots, decouple references of the analysis studio service signals
  let sets = {
    vars: toCodeSet(options?.selectedVariables),
    filters: toCodeSet(options?.selectedFilters),
  };

  let colors: BubbleColorConfig = { ...DEFAULT_BUBBLE_COLORS, ...(options?.colors ?? {}) };
  let tutorialHighlightCode = options?.tutorialHighlightCode ?? null;
  let tutorialHighlightColor = options?.tutorialHighlightColor ?? '#ffba08';
  let unavailableVariables: UnavailableVariablesMap = options?.unavailableVariables ?? EMPTY_UNAVAILABLE_VARIABLES;
  // unavailableDatasetsFor already skips groups: d.data.children is what d3 builds d.children from.
  const unavailableIn = (d: any): readonly string[] => unavailableDatasetsFor(unavailableVariables, d?.data);
  const isUnavailable = (d: any): boolean => unavailableIn(d).length > 0;
  const leafFillOpacity = (d: any): number => (d.children ? 0.6 : 1);

  const bounds = container.getBoundingClientRect();
  const width = Math.floor(bounds.width || 0) || 700;
  const height = Math.floor(bounds.height || 0) || 728;
  // Depth-1 labels sit inside their own circles, so no strip is reserved for them.
  const size = Math.min(width, height);
  let groupColor = d3.scaleLinear<string>()
    .domain([0, 5])
    .range([colors.groupStart, colors.groupEnd])
    .interpolate(d3.interpolateHcl);

  if (!container) {
    console.error('No container provided');
    return { zoomToNode: () => { }, refreshColors: () => { }, resetZoom: () => { } };
  }
  container.innerHTML = '';

  // Tooltip setup
  const tooltip = d3
    .select('body')
    .append('div')
    .attr('class', 'tooltip');

  function decodeUnicode(str: string): string {
    try {
      return str.replace(/\\u[\dA-Fa-f]{4}/g, (match) =>
        String.fromCharCode(parseInt(match.replace(/\\u/g, ''), 16))
      );
    } catch {
      return str;
    }
  }

  function appendTooltipRow(name: string, value: string): void {
    const row = tooltip.append('div').style('margin-top', '4px');
    row.append('strong').text(name);
    row.append('span').text(' ' + value);
  }

  function showTooltip(event: MouseEvent, d: any) {
    const label = d.data.label || '(no label)';
    const descriptionRaw = d.data.description || '';
    const description = decodeUnicode(descriptionRaw.trim());
    const type = d.data.type || '';

    tooltip.selectAll('*').remove();
    tooltip.append('div').append('strong').text(label);
    if (type) appendTooltipRow('Type:', type);
    if (description) appendTooltipRow('Description:', description);
    const missingIn = unavailableIn(d);
    if (missingIn.length) {
      tooltip.append('div').style('margin-top', '4px').text(unavailableVariableTooltip(missingIn));
    }

    tooltip
      .style('left', `${event.clientX + 10}px`)
      .style('top', `${event.clientY + 10}px`)
      .transition()
      .duration(150)
      .style('opacity', 1);
  }

  function moveTooltip(event: MouseEvent) {
    tooltip
      .style('left', `${event.clientX + 10}px`)
      .style('top', `${event.clientY + 10}px`);
  }

  function hideTooltip() {
    tooltip.transition().duration(150).style('opacity', 0);
  }

  // Padding shrinks with depth: a flat 3px at every level of a 4-5 level tree
  // ate most of each leaf cluster and left the variables as specks. Gaps stay
  // visible when zoomed in, because the zoom scales the padding with the circles.
  const root = d3.pack<any>()
    .size([size, size])
    .padding((d: any) => (d.depth === 0 ? 4 : d.depth === 1 ? 1.5 : 0.4))(
    d3.hierarchy<any>(data, (d: any) => d.children)
      .sum((d: any) => d.value ?? 0)
      .sort((a: any, b: any) => (b.value ?? 0) - (a.value ?? 0))
  );

  const rootView = fitTopLevelToViewport(root, width, height, size);
  /** The view that frames a node: the fitted top-level box for the root, the circle otherwise. */
  const viewFor = (d: any): [number, number, number] => (d === root ? rootView : [d.x, d.y, d.r * 2.05]);

  let focus = root;
  let view: [number, number, number] = rootView;
  /** The scale the drawing is at right now, so labels are rebuilt at the same size. */
  let currentK = size / view[2];
  let selectedDataNode: d3.HierarchyNode<any> | null = null;

  const svg = d3
    .create('svg')
    .attr('viewBox', `0 0 ${width} ${height}`)
    .attr('preserveAspectRatio', 'xMidYMid meet')
    // The 294 circles carry no semantics of their own, so expose the chart as one
    // labelled image and let the search field stay the keyboard path to a variable.
    .attr('role', 'img')
    .attr(
      'aria-label',
      bubbleChartLabel(root)
    )
    .attr(
      'style',
      `width: 100%; height: 100%; display: block; margin: 0;
       background: transparent; cursor: pointer;`
    );

  const defs = svg.append('defs');
  defs.append('filter')
    .attr('id', 'node-glow')
    .attr('x', '-50%')
    .attr('y', '-50%')
    .attr('width', '200%')
    .attr('height', '200%')
    .append('feDropShadow')
    .attr('dx', 0)
    .attr('dy', 0)
    .attr('stdDeviation', 2.5)
    .attr('flood-color', 'rgba(0,0,0,0.35)');

  const fillForNode = (d: any): string => {
    if (d.children) {
      return groupColor(d.depth);
    }

    // Partially available: view only.
    if (isUnavailable(d)) {
      return PARTIAL_AVAILABILITY_FILL;
    }

    if (tutorialHighlightCode) {
      const code = codeOf(d.data);
      if (code && code === tutorialHighlightCode) {
        return tutorialHighlightColor;
      }
    }

    if (d === selectedDataNode) {
      return colors.selected;
    }

    return colorForLeaf(d, sets, colors, tutorialHighlightCode, tutorialHighlightColor);
  };

  // Nodes
  const node = svg.append('g')
    .selectAll('circle')
    .data(root.descendants().slice(1))
    .join('circle')
    .attr('class', (d: any) => (d.children ? 'group' : 'leaf'))
    .attr('fill', (d: any) => fillForNode(d))
    .attr('fill-opacity', (d: any) => leafFillOpacity(d))
    .attr('stroke', (d: any) => (d.children ? 'rgba(0,0,0,0.08)' : 'rgba(0,0,0,0.12)'))
    .attr('stroke-width', (d: any) => (d.children ? 1 : 0.6))
    // Every leaf is clickable to plot it; adding a partially available one stays blocked (dblclick).
    .style('cursor', 'pointer')
    .attr('stroke-dasharray', (d: any) => (isUnavailable(d) ? UNAVAILABLE_STROKE_DASH : null))
    .on('click', (event: MouseEvent, d: any) => {
      event.stopPropagation();
      if (!d.children) {
        selectedDataNode = d;
        onNodeClick(d.data);
        updateSelection();
        return;
      }
      zoom(event, d);
    })
    .on('dblclick', (event: MouseEvent, d: any) => {
      event.stopPropagation();
      // Double click adds: a partially available leaf never joins the analysis pool.
      if (!d.children && !isUnavailable(d)) {
        onNodeDoubleClick(d.data);
      }
    })
    .on('mouseover', function (event, d: any) {
      d3.select(this)
        .attr('stroke', '#2b33e9')
        .attr('stroke-width', 1.5)
        .attr('fill-opacity', d.children ? 0.78 : leafFillOpacity(d));
      showTooltip(event, d);
    })
    .on('mousemove', function (event) {
      moveTooltip(event);
    })
    .on('mouseout', function () {
      updateSelection();
      hideTooltip();
    });


  // Labels
  const labelsGroup = svg.append('g').attr('pointer-events', 'none');
  const labelNodes = labelsGroup
    .selectAll('g.label-group')
    .data(root.descendants())
    .join('g')
    .attr('class', 'label-group')
    .attr('transform', (d: any) => `translate(${d.x},${d.y})`)
    .style('display', (d: any) => (d.parent === focus ? 'inline' : 'none'));

  zoomTo(viewFor(focus));
  emitFocusChange();
  container.appendChild(svg.node()!);

  // Functions
  function zoomTo(v: [number, number, number]) {
    const k = size / v[2];
    view = v;
    currentK = k;

    const cx = width / 2;
    const cy = height / 2;
    node.attr('transform', (d: any) => `translate(${(d.x - v[0]) * k + cx}, ${(d.y - v[1]) * k + cy})`);
    node.attr('r', (d: any) => d.r * k);

    labelNodes.attr('transform', (d: any) => {
      const x = (d.x - v[0]) * k + cx;
      const y = (d.y - v[1]) * k + cy;
      const topY = d.children ? y - d.r * k + 2 : y;
      return `translate(${x}, ${topY})`;
    });
    refreshLabels();
  }

  const isTutorialTarget = (d: any): boolean =>
    !d.children && !!tutorialHighlightCode && codeOf(d.data) === tutorialHighlightCode;

  function updateSelection() {
    node.transition().duration(200)
      .attr('fill', (d: any) => fillForNode(d))
      .attr('fill-opacity', (d: any) => leafFillOpacity(d))
      .attr('stroke', (d: any) => {
        if (isTutorialTarget(d)) return '#15803d';
        // The ring is a darker step of the selection blue, so selection survives
        // without colour (and never reads as a black error ring).
        if (d === selectedDataNode) return colors.selectedRing;
        if (d.children) return 'rgba(0,0,0,0.08)';
        return 'rgba(0,0,0,0.12)';
      })
      .attr('stroke-width', (d: any) => {
        if (isTutorialTarget(d)) return 2.5;
        // Thicker than every resting leaf (0.6) and its hover (1.5).
        if (d === selectedDataNode) return 2.5;
        if (d.children) return 1;
        return 0.6;
      })
      .attr('filter', (d: any) => (d === selectedDataNode ? 'url(#node-glow)' : 'none'))
      .attr('stroke-dasharray', (d: any) => (isUnavailable(d) ? UNAVAILABLE_STROKE_DASH : null));

    // The fill transition is the animation; the label is set straight away so the
    // clicked bubble reads as selected the moment its ring lands.
    refreshLabels();
  }

  /** Rebuilds the labels of the current focus, so a selection repaints its own label. */
  function refreshLabels() {
    labelNodes.each(function (d: any) {
      const el = d3.select(this as SVGGElement);
      if (d.parent === focus && shouldShowLabel(d, currentK)) {
        el.style('display', 'inline').style('fill-opacity', 0.92);
        createLabelGroup(el, d, d === selectedDataNode);
      } else el.style('display', 'none');
    });
  }

  function zoom(event: MouseEvent | null, d: any) {
    if (focus === d) return;
    focus = d;
    onNodeClick(d.data);

    const isFast = event && event.altKey;

    options?.onAnimationStart?.();

    svg.transition()
      .duration(isFast ? 7500 : 750)
      .tween('zoom', () => {
        const i = d3.interpolateZoom(view, viewFor(d));
        return (t: number) => zoomTo(i(t));
      })
      .on('end', () => {
        selectedDataNode = null;
        updateSelection();
        emitFocusChange();
        options?.onAnimationEnd?.();
      })
      .on('interrupt', () => {
        options?.onAnimationEnd?.();
      });
  }

  function zoomToNode(dataNode: any) {
    const code = dataNode?.code ?? dataNode;  // accepts {code} or "code"

    const target = root.descendants().find((n: any) => n.data.code === code);
    if (!target) return;

    // if group -> zoom to group
    // if leaf  -> zoom to parent
    const group = target.children ? target : (target.parent ?? root);

    if (focus === group) {
      selectedDataNode = target.children ? null : target;
      updateSelection();
      emitFocusChange();
      return;
    }

    const zoomTarget = viewFor(group);

    labelNodes.each(function (nd: any) {
      const el = d3.select(this as SVGGElement);
      if (nd.parent === group && shouldShowLabel(nd, size / zoomTarget[2])) {
        el.style('display', 'inline').style('fill-opacity', 0.6);
        createLabelGroup(el, nd, nd === selectedDataNode);
      } else el.style('display', 'none').style('fill-opacity', 0);
    });

    if (!view) view = viewFor(root);

    if (focus === root && !selectedDataNode) {
      focus = group;
      selectedDataNode = target.children ? null : target;
      zoomTo(zoomTarget);
      updateSelection();
      emitFocusChange();
    }

    options?.onAnimationStart?.();

    svg.transition()
      .duration(750)
      .tween('zoom', () => {
        const i = d3.interpolateZoom(view, zoomTarget);
        return (t: number) => zoomTo(i(t));
      })
      .on('end', () => {
        focus = group;
        selectedDataNode = target.children ? null : target; // group -> null
        updateSelection();

        labelNodes.each(function (nd: any) {
          const el = d3.select(this as SVGGElement);
          if (nd.parent === group && shouldShowLabel(nd, size / zoomTarget[2])) {
            el.style('display', 'inline')
              .transition()
              .duration(250)
              .style('fill-opacity', 0.92);
          } else el.style('display', 'none').style('fill-opacity', 0);
        });

        emitFocusChange();
        options?.onAnimationEnd?.();
      })
      .on('interrupt', () => {
        options?.onAnimationEnd?.();
      });
  }

  function emitFocusChange(): void {
    const path: Array<{ code: string; label: string }> = [];
    let current: any = focus;
    while (current) {
      path.unshift({
        code: String(current.data?.code ?? ''),
        label: String(current.data?.label ?? current.data?.name ?? ''),
      });
      current = current.parent;
    }
    options?.onFocusChange?.(path);
  }

  svg.on('click', function (event: MouseEvent) {
    if (event.target === this) zoom(event, root);
  });

  // immutable refreshColors
  function refreshColors(newOptions?: {
    selectedVariables?: any[];
    selectedFilters?: any[];
    colors?: Partial<BubbleColorConfig>;
    tutorialHighlightCode?: string | null;
    tutorialHighlightColor?: string;
    unavailableVariables?: UnavailableVariablesMap;
  }) {
    const hasTutorialHighlightCode = !!newOptions
      && Object.prototype.hasOwnProperty.call(newOptions, 'tutorialHighlightCode');
    const hasTutorialHighlightColor = !!newOptions
      && Object.prototype.hasOwnProperty.call(newOptions, 'tutorialHighlightColor');

    colors = { ...colors, ...(newOptions?.colors ?? {}) };
    if (hasTutorialHighlightCode) {
      tutorialHighlightCode = newOptions?.tutorialHighlightCode ?? null;
    }
    if (hasTutorialHighlightColor && newOptions?.tutorialHighlightColor) {
      tutorialHighlightColor = newOptions.tutorialHighlightColor;
    }
    if (newOptions && Object.prototype.hasOwnProperty.call(newOptions, 'unavailableVariables')) {
      unavailableVariables = newOptions.unavailableVariables ?? EMPTY_UNAVAILABLE_VARIABLES;
    }
    groupColor = d3.scaleLinear<string>()
      .domain([0, 5])
      .range([colors.groupStart, colors.groupEnd])
      .interpolate(d3.interpolateHcl);

    // Updates global snapshot
    sets = {
      vars: new Set(
        [...(newOptions?.selectedVariables ?? [])]
          .map(codeOf)
          .filter((v): v is string => !!v)
      ),
      filters: new Set(
        [...(newOptions?.selectedFilters ?? [])]
          .map(codeOf)
          .filter((v): v is string => !!v)
      ),
    };

    updateSelection();
  }

  function shouldShowLabel(d: any, k: number): boolean {
    if (d === root) return false;
    if (focus === root && !d.children) return false;
    const radius = d.r * k;
    if (d.children) return radius >= 18;
    return radius >= 22;
  }

  return {
    zoomToNode,
    refreshColors,
    resetZoom: () => {
      if (focus !== root) {
        zoom(null, root);
      }
    },
    destroy: () => {
      tooltip.remove();
    }
  };
}

/** Gap kept between the top-level circles and the canvas edge, in canvas pixels. */
const ROOT_VIEW_MARGIN = 10;

/**
 * Frames the root on the box around its top-level circles, not on the hidden root
 * circle: a circle in a rectangle leaves the corners empty, and the pack inside it
 * rarely reaches its edge. The cluster turns a quarter when that fits the canvas
 * better (a tall cluster on a wide canvas); only 0° and 90° are tried, so a small
 * resize never spins it to a new angle. Turning the whole tree moves no circle
 * relative to another. Returns the root view [cx, cy, diameter] for `zoomTo`, where
 * the scale is `size / diameter`.
 */
export function fitTopLevelToViewport(
  root: d3.HierarchyCircularNode<any>,
  width: number,
  height: number,
  size: number
): [number, number, number] {
  const top = root.children ?? [];
  if (!top.length) {
    return [root.x, root.y, root.r * 2.05];
  }
  const availableWidth = Math.max(1, width - ROOT_VIEW_MARGIN * 2);
  const availableHeight = Math.max(1, height - ROOT_VIEW_MARGIN * 2);
  const box = (turned: boolean) => {
    // A quarter turn about the root centre: (dx, dy) -> (-dy, dx).
    const xs = top.map((d) => (turned ? root.x - (d.y - root.y) : d.x));
    const ys = top.map((d) => (turned ? root.y + (d.x - root.x) : d.y));
    const minX = d3.min(top, (d, i) => xs[i] - d.r)!;
    const maxX = d3.max(top, (d, i) => xs[i] + d.r)!;
    const minY = d3.min(top, (d, i) => ys[i] - d.r)!;
    const maxY = d3.max(top, (d, i) => ys[i] + d.r)!;
    const scale = Math.min(availableWidth / (maxX - minX), availableHeight / (maxY - minY));
    return { minX, maxX, minY, maxY, scale };
  };
  const upright = box(false);
  const turned = box(true);
  const best = turned.scale > upright.scale ? turned : upright;
  if (best === turned) {
    for (const d of root.descendants()) {
      const dx = d.x - root.x;
      const dy = d.y - root.y;
      d.x = root.x - dy;
      d.y = root.y + dx;
    }
  }
  return [(best.minX + best.maxX) / 2, (best.minY + best.maxY) / 2, size / best.scale];
}
