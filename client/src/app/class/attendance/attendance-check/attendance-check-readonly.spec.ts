import { AttendanceCheckComponent } from './attendance-check.component';

// A view-only attendance date saves nothing (owner 2026-11-06: "view only registers save only
// the current date and nothing else"). Disabling the buttons is not enough — a scripted click
// still reaches the handler, which saved a past register on the rig. Every save path refuses.
describe('AttendanceCheckComponent on a view-only date', () => {
  let saves: any[];
  let component: AttendanceCheckComponent;

  const teachStub: any = {
    saveAttendance: async (r: any) => { saves.push(r); },
    buildAttendanceRegister: () => ({ attendanceList: [], period: '' }),
    getContext: async () => ({ classId: '', curriculumId: '' }),
    getAttendance: async () => ({ list: [], history: {} })
  };

  beforeEach(() => {
    saves = [];
    component = new AttendanceCheckComponent(
      teachStub,
      { navigate: () => {} } as any,
      { queryParams: { subscribe: () => {} } } as any,
      { showText: () => {} } as any
    );
    component.register = { attendanceList: [], period: '' } as any;
    component.attendanceList = [{ id: 's1', absent: false }] as any;
  });

  it('does not save when a status is toggled', async () => {
    component.readOnlyDate = true;
    await component.toggleAttendance('present', component.attendanceList[0]);
    expect(saves.length).toBe(0);
  });

  it('does not save when the period is changed', async () => {
    component.readOnlyDate = true;
    await component.onPeriodChange({ value: 'morning' });
    expect(saves.length).toBe(0);
  });

  it('does not start a register', async () => {
    component.readOnlyDate = true;
    await component.confirmAttendanceRecord();
    expect(saves.length).toBe(0);
  });

  it('still saves a toggle when the date is not view-only', async () => {
    component.readOnlyDate = false;
    await component.toggleAttendance('present', component.attendanceList[0]);
    expect(saves.length).toBe(1);
  });
});
