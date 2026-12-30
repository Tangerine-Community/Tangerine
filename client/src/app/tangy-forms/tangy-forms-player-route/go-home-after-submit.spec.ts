// app.module FIRST: the UserService import cycle, same as syncing-transport-choice.spec.ts.
import '../../app.module';
import { Subject } from 'rxjs';
import { TangyFormsPlayerRouteComponent } from './tangy-forms-player-route.component';

/**
 * With `goHomeAfterFormSubmit` on, submitting a form returns to the form list (#3830); with it off the form stays open.
 */
describe('TangyFormsPlayerRouteComponent: after submit', () => {
  const submitWith = async (appConfig: any) => {
    const router = { navigateByUrl: jasmine.createSpy('navigateByUrl') };
    const component = new TangyFormsPlayerRouteComponent(
      { params: new Subject() } as any, router as any,
      { getAppConfig: async () => appConfig } as any, {} as any);
    const $afterSubmit = new Subject<boolean>();
    component.formPlayer = { $afterSubmit } as any;
    component.ngOnInit();
    await Promise.resolve(); await Promise.resolve();
    expect(router.navigateByUrl).not.toHaveBeenCalled();
    $afterSubmit.next(true);
    component.ngOnDestroy();
    return router.navigateByUrl;
  };

  it('goes home once when the group turned it on', async () => {
    const navigate = await submitWith({ goHomeAfterFormSubmit: true });
    expect(navigate).toHaveBeenCalledOnceWith('/');
  });

  it('stays on the form when it is off', async () => {
    expect(await submitWith({ goHomeAfterFormSubmit: false })).not.toHaveBeenCalled();
  });
});
