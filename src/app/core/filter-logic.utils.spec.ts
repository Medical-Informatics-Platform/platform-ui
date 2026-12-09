import { describe, expect, it } from 'vitest';
import { BackendFilter, BackendRule } from '../models/filters.model';
import { coerceBackendRuleValues, coerceFilterLogicValues } from './filter-logic.utils';

describe('coerceFilterLogicValues', () => {
  const variables = new Map<string, any>([
    ['sex', { code: 'sex', type: 'binary', enumerations: [{ code: '0' }, { code: '1' }] }],
    ['dataset', { code: 'dataset', type: 'nominal', enumerations: [{ code: '12' }, { code: '13' }] }],
    ['notes', { code: 'notes', type: 'nominal', enumerations: [{ code: 'M' }] }],
    ['age', { code: 'age', type: 'continuous' }],
    ['visitid', { code: 'visitid', type: 'nominal', enumerations: [{ code: '1', label: 'Baseline' }, { code: '2', label: 'Follow-up' }] }],
  ]);

  const rule = (field: string, operator: string, value: unknown): BackendRule => ({
    id: `${field}-${operator}`,
    field,
    type: 'string',
    input: 'text',
    operator,
    value,
  });

  it('sends integer-coded levels as integers, in groups and arrays alike', () => {
    const logic: BackendFilter = {
      condition: 'AND',
      rules: [
        rule('sex', 'equal', '1'),
        { condition: 'OR', rules: [rule('dataset', 'in', ['12', '13'])] },
      ],
    };
    const coerced = coerceFilterLogicValues(logic, variables)!;
    expect(coerced.rules[0]).toMatchObject({ field: 'sex', value: 1 });
    expect((coerced.rules[1] as BackendFilter).rules[0]).toMatchObject({ field: 'dataset', value: [12, 13] });
  });

  it('keeps text-coded levels and unparseable values as strings', () => {
    const logic: BackendFilter = {
      condition: 'AND',
      rules: [rule('notes', 'equal', 'M'), rule('sex', 'equal', 'F')],
    };
    const coerced = coerceFilterLogicValues(logic, variables)!;
    expect(coerced.rules[0]).toMatchObject({ field: 'notes', value: 'M' });
    expect(coerced.rules[1]).toMatchObject({ field: 'sex', value: 'F' });
  });

  it('sends integer-coded identifier levels as integers', () => {
    const logic: BackendFilter = {
      condition: 'AND',
      rules: [rule('visitid', 'in', ['1', '2'])],
    };
    const coerced = coerceFilterLogicValues(logic, variables)!;
    expect(coerced.rules[0]).toMatchObject({ field: 'visitid', value: [1, 2] });
  });

  it('keeps text-coded identifier levels as strings', () => {
    const legacy = new Map<string, any>([
      ['visitid', { code: 'visitid', type: 'nominal', enumerations: [{ code: 'BL', label: 'Baseline' }] }],
    ]);
    const logic: BackendFilter = { condition: 'AND', rules: [rule('visitid', 'equal', 'BL')] };
    const coerced = coerceFilterLogicValues(logic, legacy)!;
    expect(coerced.rules[0]).toMatchObject({ field: 'visitid', value: 'BL' });
  });

  it('keeps leading-zero identifier codes as strings, matching exaflow text codes', () => {
    const legacy = new Map<string, any>([
      ['visitid', { code: 'visitid', type: 'nominal', enumerations: [{ code: '07', label: 'Week 7' }, { code: '1', label: 'Baseline' }] }],
    ]);
    const logic: BackendFilter = { condition: 'AND', rules: [rule('visitid', 'in', ['07'])] };
    const coerced = coerceFilterLogicValues(logic, legacy)!;
    expect(coerced.rules[0]).toMatchObject({ field: 'visitid', value: ['07'] });
  });

  it('coerces numerical variables and leaves numbers untouched', () => {
    const logic: BackendFilter = {
      condition: 'AND',
      rules: [rule('age', 'greater', '60'), rule('age', 'less', 30)],
    };
    const coerced = coerceFilterLogicValues(logic, variables)!;
    expect(coerced.rules[0]).toMatchObject({ value: 60 });
    expect(coerced.rules[1]).toMatchObject({ value: 30 });
  });

  it('keeps unknown fields as they are and returns null for null logic', () => {
    const logic: BackendFilter = { condition: 'AND', rules: [rule('ghost', 'equal', '7')] };
    expect(coerceFilterLogicValues(logic, variables)!.rules[0]).toMatchObject({ field: 'ghost', value: '7' });
    expect(coerceFilterLogicValues(null, variables)).toBeNull();
  });

  it('passes a malformed logic without an array of rules through untouched', () => {
    const malformed = { condition: 'AND' } as unknown as BackendFilter;
    expect(coerceFilterLogicValues(malformed, variables)).toBe(malformed);
  });

  it('coerces a single backend rule value against its column', () => {
    const single = rule('sex', 'equal', '1');
    expect(coerceBackendRuleValues(single, variables)).toMatchObject({ field: 'sex', value: 1 });
    expect(coerceBackendRuleValues(rule('notes', 'equal', 'M'), variables)).toMatchObject({ value: 'M' });
  });
});