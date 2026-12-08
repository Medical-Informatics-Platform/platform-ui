import { describe, expect, it } from 'vitest';
import { isOutlierEligibleVariable } from './outlier-rules';

describe('isOutlierEligibleVariable', () => {
  it('accepts numerical CDEs, including discrete scores that carry enumeration levels', () => {
    expect(isOutlierEligibleVariable({ code: 'age', type: 'continuous' })).toBe(true);
    expect(isOutlierEligibleVariable({ code: 'score', type: 'discrete' })).toBe(true);
    // The CDE type is the single source of truth: enumeration levels on a numerical CDE
    // (e.g. a score coded 0, 1, 2) do not disqualify it.
    expect(isOutlierEligibleVariable({ code: 'score', type: 'discrete', enumerations: [{ code: '0' }, { code: '1' }] })).toBe(true);
  });

  it('rejects categorical, legacy and unknown types', () => {
    expect(isOutlierEligibleVariable({ code: 'sex', type: 'nominal', enumerations: [{ code: '0' }] })).toBe(false);
    expect(isOutlierEligibleVariable({ code: 'stage', type: 'ordinal', enumerations: [{ code: '1' }] })).toBe(false);
    expect(isOutlierEligibleVariable({ code: 'flag', type: 'binary', enumerations: [{ code: '0' }, { code: '1' }] })).toBe(false);
    expect(isOutlierEligibleVariable({ code: 'notes', type: 'text' })).toBe(false);
    expect(isOutlierEligibleVariable({ code: 'x', type: 'unknown' })).toBe(false);
  });

  it('rejects variables without a code', () => {
    expect(isOutlierEligibleVariable({ code: '', type: 'continuous' })).toBe(false);
    expect(isOutlierEligibleVariable(null as never)).toBe(false);
  });
});