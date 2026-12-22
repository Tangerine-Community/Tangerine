/**
 * Picks what the bottom-nav Reports button does.
 * @param isClassEnabled the group is a Teach group
 * @param hasOverride the group's code registered window.T.navOverrides.reports
 * @returns 'override', 'teach-menu' or 'case-details'
 */
export function reportsNavMode(isClassEnabled: boolean, hasOverride: boolean): 'override' | 'teach-menu' | 'case-details' {
  if (hasOverride) return 'override';
  return isClassEnabled ? 'teach-menu' : 'case-details';
}
