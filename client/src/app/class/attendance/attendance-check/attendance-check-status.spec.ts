import { AttendanceCheckComponent } from './attendance-check.component';
import { readStatusConfig } from '../../_services/attendance-rules';
import { DateTime } from 'luxon';

// Core attendance reads the attendance form: a `status` input's options (1/2/3 or present/absent/left_early)
// are the statuses, inputs after it are follow-up questions asked on the tap, and a `missed_sessions`
// clause asks a return reason. No status input = Present / Absent only.
const form = (followUps = '') => `<tangy-form><tangy-form-item><template>
  <tangy-radio-blocks name="status"><option value="1">Present</option><option value="2">Absent</option><option value="3">Left early</option></tangy-radio-blocks>
  ${followUps}
</template></tangy-form-item></tangy-form>`;

describe('AttendanceCheckComponent statuses from the attendance form', () => {
  let saves: any[];
  let stamped: any[];
  let run: any[];
  let component: AttendanceCheckComponent;

  const teachStub: any = {
    saveAttendance: async (r: any) => { saves.push(JSON.parse(JSON.stringify(r))); },
    buildAttendanceRegister: (p: any, list: any[]) => ({ attendanceList: list, period: '', reportDate: '2026-11-25' }),
    getContext: async () => ({ classId: 'c', curriculumId: 'k' }),
    getAttendance: async () => ({ list: [], history: {} }),
    getReturnRun: async () => run,
    saveReturnReason: async (r: any, id: string, field: string, reason: any) => { stamped.push({ r, id, field, reason }); },
  };

  const row = () => component.attendanceList[0];
  const lastRow = () => saves[saves.length - 1].attendanceList[0];

  beforeEach(() => {
    saves = []; stamped = []; run = [];
    component = new AttendanceCheckComponent(
      teachStub,
      { navigate: () => {} } as any,
      { queryParams: { subscribe: () => {} } } as any,
      { showText: () => {} } as any
    );
    component.register = { attendanceList: [], period: '', reportDate: '2026-11-25' } as any;
    component.attendanceList = [{ id: 's1', absent: null }] as any;
    component.register.attendanceList = component.attendanceList;
  });

  it('without a status input toggles Present / Absent and writes absent only', async () => {
    component.statusConfig = null;
    await component.toggleAttendance('present', row());
    expect(lastRow()).toEqual({ id: 's1', absent: true });
    await component.toggleAttendance('absent', row());
    expect(lastRow()).toEqual({ id: 's1', absent: false });
  });

  it('a status with no follow-up saves at once with the option value', async () => {
    component.statusConfig = readStatusConfig(form());
    await component.selectStatus(row(), '3');
    expect(component.followUp).toBeNull();
    expect(lastRow()).toEqual({ id: 's1', status: '3', absent: false });
  });

  it('a status with a follow-up asks first; Save stores the answer, Cancel stores nothing', async () => {
    component.statusConfig = readStatusConfig(form(
      `<tangy-radio-buttons name="early_reason" show-if="getValue('status')==='3'"><option value="bus">Bus</option></tangy-radio-buttons>`));
    await component.selectStatus(row(), '3');
    expect(saves.length).toBe(0);
    expect(component.followUp.items.map((i: any) => i.name)).toEqual(['early_reason']);
    component.cancelFollowUp();
    expect(saves.length).toBe(0);
    await component.selectStatus(row(), '3');
    await component.saveFollowUp({ early_reason: 'bus' });
    expect(lastRow()).toEqual({ id: 's1', status: '3', absent: false, early_reason: 'bus' });
  });

  it('a required follow-up left empty keeps the dialog open and saves nothing', async () => {
    component.statusConfig = readStatusConfig(form(
      `<tangy-radio-buttons name="absent_reason" required show-if="getValue('status')==='2'"><option value="sick">Sick</option></tangy-radio-buttons>`));
    await component.selectStatus(row(), '2');
    await component.saveFollowUp({ absent_reason: '' });
    expect(saves.length).toBe(0);
    expect(component.followUp.missing).toEqual(['absent_reason']);
  });

  it('asks the return reason only after the missed sessions the form names, and stamps them', async () => {
    component.statusConfig = readStatusConfig(form(
      `<tangy-radio-buttons name="absence_reason" required show-if="getValue('status')==='1' && getValue('missed_sessions') > 1"><option value="health">Health</option></tangy-radio-buttons>`));
    run = [{ reportDate: '2026-11-24' }];
    await component.selectStatus(row(), '1');
    expect(component.followUp).toBeNull();
    expect(lastRow()).toEqual({ id: 's1', status: '1', absent: false });

    run = [{ reportDate: '2026-11-20' }, { reportDate: '2026-11-24' }];
    await component.selectStatus(row(), '1');
    expect(component.followUp.items.map((i: any) => i.name)).toEqual(['absence_reason']);
    await component.saveFollowUp({ absence_reason: 'health' });
    expect(lastRow()).toEqual({ id: 's1', status: '1', absent: false,
      absence_reason: 'health', reason_covers: '2026-11-20,2026-11-24' });
    expect(stamped).toEqual([{ r: run, id: 's1', field: 'absence_reason', reason: 'health' }]);
  });

  describe('"Add reason" on the learner card (owner 2026-11-26)', () => {
    const reasonForm = () => readStatusConfig(form(
      `<tangy-radio-buttons name="absence_reason" required show-if="getValue('status')==='1' && getValue('missed_sessions') > 0"><option value="health">Health</option></tangy-radio-buttons>`));

    it('opening the register reads every learner\'s missed run, and an unmarked learner back from absence gets the link', async () => {
      let asked: any = null;
      teachStub.getAttendance = async () => ({ list: [{ id: 's1', absent: null }, { id: 's2', absent: null }], history: {},
        statusConfig: reasonForm(), register: { attendanceList: [], reportDate: '2026-11-25' }, reportDate: '2026-11-25',
        editableAttendanceDate: true });
      teachStub.getReturnRuns = async (c: string, k: string, ids: string[], day: string) => {
        asked = { c, k, ids, day }; return { s1: [{ reportDate: '2026-11-24' }], s2: [] };
      };
      await component.ngOnInit();
      expect(asked).toEqual({ c: 'c', k: 'k', ids: ['s1', 's2'], day: DateTime.local().toISODate() });
      expect(component.canAddReason(component.attendanceList[0])).toBeTrue();
      expect(component.canAddReason(component.attendanceList[1])).toBeFalse();
      teachStub.getAttendance = async () => ({ list: [], history: {} });
      delete teachStub.getReturnRuns;
    });

    it('asks only the return reason; Save marks the learner present with the reason and stamps the run; the link goes', async () => {
      component.statusConfig = reasonForm();
      run = [{ reportDate: '2026-11-24' }];
      component.runs = { s1: run };
      component.addReason(row());
      expect(component.followUp.items.map((i: any) => i.name)).toEqual(['absence_reason']);
      await component.saveFollowUp({ absence_reason: 'health' });
      expect(lastRow()).toEqual({ id: 's1', status: '1', absent: false,
        absence_reason: 'health', reason_covers: '2026-11-24' });
      expect(stamped).toEqual([{ r: run, id: 's1', field: 'absence_reason', reason: 'health' }]);
      expect(component.canAddReason(row())).toBeFalse();
    });

    it('Cancel saves nothing and the link stays; a view-only date shows no link', async () => {
      component.statusConfig = reasonForm();
      component.runs = { s1: [{ reportDate: '2026-11-24' }] };
      component.addReason(row());
      component.cancelFollowUp();
      expect(saves.length).toBe(0);
      expect(component.canAddReason(row())).toBeTrue();
      component.readOnlyDate = true;
      expect(component.canAddReason(row())).toBeFalse();
      component.addReason(row());
      expect(component.followUp).toBeNull();
    });
  });

  it('a view-only date saves nothing and asks nothing', async () => {
    component.statusConfig = readStatusConfig(form());
    component.readOnlyDate = true;
    await component.selectStatus(row(), '2');
    expect(saves.length).toBe(0);
    expect(component.followUp).toBeNull();
  });
});
