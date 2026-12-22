// app.module FIRST: the UserService import cycle, same as syncing-transport-choice.spec.ts.
import '../app.module';
import { UserProfileComponent } from './user-profile.component';

/** A profile save never carries a trust state: trust lives only in the server's trust store. */
describe('UserProfileComponent.improvedProfileGuard: trust is not a profile field', () => {
  const guard = (profile: any, prior: any) =>
    UserProfileComponent.prototype.improvedProfileGuard.call({ findLocationValue: () => null }, profile, prior, null);

  it('does not copy a legacy syncTrustState from the stored profile onto the saved one', () => {
    const saved: any = { _id: 'p1' };
    expect(guard(saved, { _id: 'p1', syncTrustState: 'trusted' })).toBe(true);
    expect(saved.syncTrustState).toBeUndefined();
  });

  it('ADMIT: still carries the sync scope forward', () => {
    const scope = [{ path: [{ level: 'school', value: 's1' }] }];
    const saved: any = { _id: 'p1' };
    expect(guard(saved, { _id: 'p1', syncScope: scope })).toBe(true);
    expect(saved.syncScope).toEqual(scope);
  });
});
