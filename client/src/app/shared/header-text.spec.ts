import { cleanHeaderText, headerTextFromEvent, HeaderText } from './header-text';

/** A `tangy-location` value: full depth, unselected levels carry `value: ''`. */
const locationPath = (school: string, teacher = '', teacherLabel = '') => [
  { level: 'Region', value: 'TZ54', label: 'Unguja' },
  { level: 'School', value: school, label: school ? 'Kiembe Samaki' : '' },
  { level: 'Teacher', value: teacher, label: teacherLabel }
];

const locationEvent = (value: any) => ({ target: { tagName: 'TANGY-LOCATION', value } });

describe('header text', () => {

  describe('cleanHeaderText (T.SetHeaderText)', () => {

    it('keeps a plain name as it is', () => {
      expect(cleanHeaderText('Amina Juma')).toBe('Amina Juma');
    });

    it('drops markup, so a name can never become HTML', () => {
      expect(cleanHeaderText('<img src=x onerror=alert(1)>Amina <b>Juma</b>')).toBe('Amina Juma');
    });

    it('keeps the header to one trimmed line', () => {
      expect(cleanHeaderText('  Amina\n\tJuma \u0000 ')).toBe('Amina Juma');
    });

    it('caps a long text', () => {
      expect(cleanHeaderText('x'.repeat(500)).length).toBe(80);
    });

    it('takes a number', () => {
      expect(cleanHeaderText(7)).toBe('7');
    });

    // Empty means "no app text": the header falls back to Welcome <username>.
    it('reads nothing, an object or an array as no text', () => {
      [null, undefined, '', '   ', {}, ['Amina']].forEach(text => expect(cleanHeaderText(text)).toBe(''));
    });
  });

  describe('headerTextFromEvent (the generic default)', () => {

    it('shows the bottom level of the list once it is selected', () => {
      expect(headerTextFromEvent(locationEvent(locationPath('S1', '990002', 'Amina Juma')))).toBe('Amina Juma');
    });

    // Only the bottom level counts: picking a school on the way down must not show the school.
    it('shows nothing while the bottom level is still unselected', () => {
      expect(headerTextFromEvent(locationEvent(locationPath('S1')))).toBe('');
    });

    // `show-levels` stores only the levels shown, so the bottom one SHOWN is the last entry:
    // a 3-level list showing 2 shows the second pick without waiting for a third.
    it('takes the bottom shown level when show-levels hides the rest', () => {
      const shown = [{ level: 'county', value: 'c1', label: 'Nairobi' }, { level: 'school', value: 's1', label: 'Kibera Primary' }];
      expect(headerTextFromEvent(locationEvent(shown))).toBe('Kibera Primary');
    });

    it('cleans the label it shows', () => {
      expect(headerTextFromEvent(locationEvent(locationPath('S1', '990002', '<b>Amina</b>')))).toBe('Amina');
    });

    // A cleared selection hands the header back to Welcome <username>.
    it('gives empty text when nothing is selected', () => {
      expect(headerTextFromEvent(locationEvent([{ level: 'Region', value: '', label: '' }]))).toBe('');
      expect(headerTextFromEvent(locationEvent([]))).toBe('');
      expect(headerTextFromEvent(locationEvent(undefined))).toBe('');
    });

    // Every other input's change event passes through untouched.
    it('ignores an event that is not from a location input', () => {
      expect(headerTextFromEvent({ target: { tagName: 'TANGY-INPUT', value: 'Amina' } })).toBeNull();
      expect(headerTextFromEvent({ target: null })).toBeNull();
    });
  });

  // Leaving a form asks "Are you sure you would like to exit the form?" from a CanDeactivate guard,
  // which runs AFTER NavigationStart. Cancel keeps the form open, so its text must come back:
  // clearing for good on Start flipped the toolbar between Welcome and the teacher on one screen.
  describe('HeaderText across a navigation', () => {

    it('shows the location text, and the app text over it', () => {
      const header = new HeaderText();
      header.location = 'Teacher 06';
      expect(header.text).toBe('Teacher 06');
      header.app = 'Visit summary';
      expect(header.text).toBe('Visit summary');
    });

    it('clears when a navigation starts and stays clear when it ends', () => {
      const header = new HeaderText();
      header.location = 'Teacher 06';
      header.navigationStarted();
      expect(header.text).toBe('');
      header.navigationEnded();
      expect(header.text).toBe('');
    });

    it('brings the text back when the navigation is cancelled (Cancel on "exit the form?")', () => {
      const header = new HeaderText();
      header.app = 'Visit summary';
      header.location = 'Teacher 06';
      header.navigationStarted();
      header.navigationCancelled();
      expect(header.app).toBe('Visit summary');
      expect(header.location).toBe('Teacher 06');
    });

    it('does not bring back an old text after a navigation that completed', () => {
      const header = new HeaderText();
      header.location = 'Teacher 06';
      header.navigationStarted();
      header.navigationEnded();
      header.navigationCancelled();
      expect(header.text).toBe('');
    });
  });
});
