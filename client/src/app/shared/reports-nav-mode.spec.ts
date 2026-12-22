import { reportsNavMode } from './reports-nav-mode';

describe('reportsNavMode', () => {
  it('runs the override in a non-Teach group that registers one', () => {
    expect(reportsNavMode(false, true)).toBe('override');
  });

  it('links a non-Teach group without an override to the case-details report page', () => {
    expect(reportsNavMode(false, false)).toBe('case-details');
  });

  it('opens the Teach reports menu when a Teach group has no override', () => {
    expect(reportsNavMode(true, false)).toBe('teach-menu');
  });

  it('runs the override in a Teach group that registers one', () => {
    expect(reportsNavMode(true, true)).toBe('override');
  });
});
