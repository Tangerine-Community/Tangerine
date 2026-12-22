/**
 * The percentage on a result row is the one the form saved, not the reporting engine's recount.
 * Fixtures are items as saved, trimmed to the fields the engine reads.
 */
import { itemPercentage } from './scoring-triplet';
import { DashboardService } from './dashboard.service';
import { ClassUtils } from '../class-utils';

const radio = (name: string, selected: string) => ({
  name, tagName: 'TANGY-RADIO-BUTTONS',
  value: [{ name: '0', value: selected === '0' ? 'on' : '' }, { name: '1', value: selected === '1' ? 'on' : '' }]
});
const grid = (name: string, size: number, pressed: number[]) => ({
  name, tagName: 'TANGY-UNTIMED-GRID',
  value: Array.from({ length: size }, (_, i) => ({
    name: String(i + 1), value: pressed.includes(i + 1) ? 'on' : '', pressed: pressed.includes(i + 1), tagName: 'TANGY-TOGGLE-BUTTON'
  }))
});
const box = (name: string) => ({ name, tagName: 'TANGY-BOX', value: '' });
const triplet = (id: string, score: any, denominator: any, percent: any) => [
  { name: id + '_score', tagName: 'TANGY-INPUT', value: score, max: '' },
  { name: id + '_score_denominator', tagName: 'TANGY-INPUT', value: denominator, max: '' },
  { name: id + '_score_percent', tagName: 'TANGY-INPUT', value: percent, max: '' }
];

/** Old-format sitting: two comprehension radios, 1 of 2 right, saved as 50%. */
const OLD_RADIO_ITEM = {
  id: 'section_1_sen_read',
  inputs: [
    box('currStudentName'), box('header'),
    radio('sent_v1_01', '0'), radio('sent_v1_02', '1'),
    { name: 'section_1_sen_read_result', tagName: 'TANGY-TEMPLATE', value: '' },
    ...triplet('section_1_sen_read', 1, 2, 50)
  ]
};

/** New-format sitting: two word grids (7/8 and 6/6) and their questions, saved as 94%. */
const NEW_GRID_ITEM = {
  id: 'section_2_sen_read2',
  inputs: [
    box('currStudentName'), box('header'),
    grid('sent_v2_01_grid', 8, [7]), radio('sent_v2_01', '1'),
    grid('sent_v2_02_grid', 6, []), radio('sent_v2_02', '1'),
    { name: 'section_2_sen_read2_result', tagName: 'TANGY-TEMPLATE', value: '' },
    ...triplet('section_2_sen_read2', 94, 100, 94)
  ]
};

/** A section with no scoring section at all: only the engine can grade it. */
const UNSCORED_RADIO_ITEM = {
  id: 'quiz',
  inputs: [radio('q1', '1'), radio('q2', '0')]
};

function engineRow(item: any, formChildren: any[] = []) {
  const self: any = { classUtils: new ClassUtils() };
  const form = { id: item.id, title: item.id, children: formChildren };
  const doc = { _id: 'r1', startUnixtime: 1, items: [item], metadata: { studentRegistrationDoc: { id: 's1' } } };
  return (DashboardService.prototype as any).populateTransformedResult.call(self, item, 0, form, { doc });
}

describe('itemPercentage', () => {
  it('returns the percentage the form saved', () => {
    expect(itemPercentage(OLD_RADIO_ITEM, 33.33)).toBe(50);
    expect(itemPercentage(NEW_GRID_ITEM, 12.5)).toBe(94);
  });

  it('recomputes from _score / _score_denominator when the percent was not saved', () => {
    const item = { id: 's', inputs: [...triplet('s', 3, 4, '')] };
    expect(itemPercentage(item, 10)).toBe(75);
  });

  it('falls back to the engine number when the item scored nothing itself', () => {
    expect(itemPercentage(UNSCORED_RADIO_ITEM, 50)).toBe(50);
  });

  it('hands the engine value back UNCHANGED, undefined included -- consumers test typeof undefined', () => {
    expect(itemPercentage(UNSCORED_RADIO_ITEM, undefined)).toBeUndefined();
    expect(itemPercentage(null, undefined)).toBeUndefined();
  });
});

describe('populateTransformedResult percentage', () => {
  it('shows an old radio sitting at the 50% it saved, not the engine recount of 33.33', () => {
    expect(engineRow(OLD_RADIO_ITEM).scorePercentageCorrect).toBe(50);
  });

  it('shows a grid sitting at the 94% it saved', () => {
    const children = [
      { tagName: 'TANGY-UNTIMED-GRID', name: 'sent_v2_01_grid' },
      { tagName: 'TANGY-UNTIMED-GRID', name: 'sent_v2_02_grid' }
    ];
    expect(engineRow(NEW_GRID_ITEM, children).scorePercentageCorrect).toBe(94);
  });

  it('still grades a section with no scoring section the way it always did', () => {
    // 0, not 50: with no answer keys the engine scores every radio 0. Not this fix's business --
    // only that a section which scored nothing itself keeps the engine's number.
    expect(engineRow(UNSCORED_RADIO_ITEM).scorePercentageCorrect).toBe(0);
  });
});

// Class attendance report: Left early (code 3) is not present.
describe('processAttendanceReport — Left early is not present', () => {
  it('counts only Present toward presentPercentage', async () => {
    const service: any = new DashboardService(null, null, null, null, null, null, null);
    const register: any = { attendanceList: [{ id: 'a' }] };
    await service.processAttendanceReport([{ id: 'a', status: '1', absent: false }], register);
    await service.processAttendanceReport([{ id: 'a', status: '3', absent: false }], register);
    expect(register.attendanceList[0].presentCount).toBe(1);
    expect(register.attendanceList[0].presentPercentage).toBe(50);
  });
});
