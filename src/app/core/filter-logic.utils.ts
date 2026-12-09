import { isCategoricalVariableType, isNumericalVariableType } from './data-model.utils';
import { enumerationCodeAsInteger, isIntegerCoded } from './enumeration-codes.utils';
import { BackendFilter, BackendFilterNode, BackendRule } from '../models/filters.model';
/**
 * The one operator vocabulary the app shares between the filter builder, the filter
 * display, and anything that sends a filter tree to the backend.
 *
 * A builder-side `symbol` is what a condition block holds and what a `<select>` binds;
 * `backend` is the operator name exaflow expects. Every lookup accepts either form and
 * returns the input untouched when it is not in the table, so an operator the builder
 * cannot author is preserved verbatim instead of silently becoming `equal`.
 */
export type FilterOperatorValueKind =
  /** One value: a category, a number, a string. */
  | 'single'
  /** Any number of values, sent as an array: `in`, `not_in`. */
  | 'values'
  /** No value at all: `is null`, `is not null`. */
  | 'none';

export interface FilterOperatorSpec {
  symbol: string;
  backend: string;
  /** How the builder names the operator to the user. */
  label: string;
  /** How a rule summary reads it: `Age is at least 40`. */
  phrase: string;
  valueKind: FilterOperatorValueKind;
  /** Offered only for variables the data model types as real/integer. */
  numericOnly?: boolean;
}

export const FILTER_OPERATORS: readonly FilterOperatorSpec[] = [
  { symbol: '=', backend: 'equal', label: 'Equals', phrase: 'is', valueKind: 'single' },
  { symbol: '!=', backend: 'not_equal', label: 'Does not equal', phrase: 'is not', valueKind: 'single' },
  { symbol: 'IN', backend: 'in', label: 'In (any of)', phrase: 'is any of', valueKind: 'values' },
  { symbol: 'NOT IN', backend: 'not_in', label: 'Not in (none of)', phrase: 'is none of', valueKind: 'values' },
  { symbol: '>', backend: 'greater', label: 'Greater than', phrase: 'is greater than', valueKind: 'single', numericOnly: true },
  { symbol: '>=', backend: 'greater_or_equal', label: 'Greater than or equal to', phrase: 'is at least', valueKind: 'single', numericOnly: true },
  { symbol: '<', backend: 'less', label: 'Less than', phrase: 'is less than', valueKind: 'single', numericOnly: true },
  { symbol: '<=', backend: 'less_or_equal', label: 'Less than or equal to', phrase: 'is at most', valueKind: 'single', numericOnly: true },
  { symbol: 'IS NULL', backend: 'is_null', label: 'Is null', phrase: 'is empty', valueKind: 'none' },
  { symbol: 'IS NOT NULL', backend: 'is_not_null', label: 'Is not null', phrase: 'is not empty', valueKind: 'none' },
];

/** Looks an operator up by builder symbol or by backend name — callers never convert first. */
export function filterOperatorSpec(operator: string | null | undefined): FilterOperatorSpec | null {
  return FILTER_OPERATORS.find((entry) => entry.symbol === operator || entry.backend === operator) ?? null;
}

/** Backend name → builder symbol. Anything outside the table is returned unchanged. */
export function filterOperatorSymbolFor(operator: string): string {
  return filterOperatorSpec(operator)?.symbol ?? operator;
}

/** Rule-summary verb; `between` has no builder symbol but is still worded. */
export function filterOperatorPhrase(operator: string): string {
  return filterOperatorSpec(operator)?.phrase ?? (operator.toLowerCase() === 'between' ? 'is between' : operator);
}

/** Builder symbol → backend name. Anything outside the table is returned unchanged. */
export function filterOperatorBackendFor(operator: string): string {
  return filterOperatorSpec(operator)?.backend ?? operator;
}

export function filterOperatorValueKind(operator: string): FilterOperatorValueKind {
  return filterOperatorSpec(operator)?.valueKind ?? 'single';
}

export function isUnaryFilterOperator(operator: string): boolean {
  return filterOperatorValueKind(operator) === 'none';
}

/** `in` / `not_in`: the value is a set, so any number of categories can be picked. */
export function isMultiValueFilterOperator(operator: string): boolean {
  return filterOperatorValueKind(operator) === 'values';
}

/** Operator symbols offered for a data-model variable type. */
export function filterOperatorSymbolsForType(type: string | null | undefined): string[] {
  const numeric = !isCategoricalVariableType(type);
  return FILTER_OPERATORS.filter((entry) => numeric || !entry.numericOnly).map((entry) => entry.symbol);
}

/** The CDE shape the coercion needs: its type and enumeration levels. */
type CoercionVariable = { type?: unknown; enumerations?: unknown };

/**
 * The value coercion the filter editor applies when it saves: Exaflow type-checks a rule
 * value against the column, so integer-coded categorical levels (nominal, ordinal, binary,
 * dataset) go out as JSON integers and numerical variables as JSON numbers; text-coded
 * columns and anything unparseable keep the string.
 */
function coerceFilterRuleValue(variable: CoercionVariable | undefined, value: unknown): unknown {
  if (typeof value !== 'string') return value;
  if (isIntegerCoded(variable)) return enumerationCodeAsInteger(value) ?? value;
  const numeric = Number(value);
  return isNumericalVariableType(variable?.type) && value.trim() !== '' && Number.isFinite(numeric)
    ? numeric
    : value;
}

/** Coerces one rule's value(s) against the column its field names; unknown fields pass through. */
export function coerceBackendRuleValues(
  rule: BackendRule,
  variableByCode: ReadonlyMap<string, CoercionVariable | undefined>,
): BackendRule {
  const variable = rule.field ? variableByCode.get(String(rule.field)) : undefined;
  if (!variable) return rule;
  const value = Array.isArray(rule.value) ? rule.value.map((entry) => coerceFilterRuleValue(variable, entry)) : coerceFilterRuleValue(variable, rule.value);
  return value === rule.value ? rule : { ...rule, value };
}

/**
 * Coerces every rule value of a filter tree for the column types the backend holds, looked
 * up by variable code. The editor already coerces on save, but logic hydrated from a stored
 * analysis or an older session can still carry strings; the run boundary coerces again
 * (idempotent: numbers pass through, unparseable strings stay strings). A logic object
 * without an array of rules is malformed and passes through untouched.
 */
export function coerceFilterLogicValues(
  logic: BackendFilter | null | undefined,
  variableByCode: ReadonlyMap<string, CoercionVariable | undefined>,
): BackendFilter | null {
  if (!logic) return null;
  if (!Array.isArray(logic.rules)) return logic;
  const coerceRule = (node: BackendFilterNode): BackendFilterNode => {
    if (Array.isArray((node as BackendFilter).rules)) {
      return { ...(node as BackendFilter), rules: (node as BackendFilter).rules.map(coerceRule) };
    }
    return coerceBackendRuleValues(node as BackendRule, variableByCode);
  };
  return { ...logic, rules: logic.rules.map(coerceRule) };
}

