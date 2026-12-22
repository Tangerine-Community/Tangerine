import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { OverlayContainer } from '@angular/cdk/overlay';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { AppDialogComponent } from './app-dialog.component';
import { AppDialogService } from '../../_services/app-dialog.service';

/**
 * The editor's in-app replacement for window.confirm / window.alert. Every call site awaits the
 * answer, so the contract that matters is what the promise resolves to for each way the dialog can
 * close: the confirm button is the ONLY thing that yields true.
 */
describe('AppDialogService', () => {
  let service: AppDialogService;
  let overlay: HTMLElement;

  const settle = async () => {
    await new Promise(r => setTimeout(r, 0));
    TestBed.inject(ApplicationRef).tick();
    await new Promise(r => setTimeout(r, 0));
  };
  const buttons = () => Array.from(overlay.querySelectorAll('button')) as HTMLButtonElement[];
  const button = (label: string) => buttons().find(b => b.textContent.trim() === label);

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [MatDialogModule, MatButtonModule, NoopAnimationsModule, TranslateModule.forRoot()],
      declarations: [AppDialogComponent]
    });
    service = TestBed.inject(AppDialogService);
    overlay = TestBed.inject(OverlayContainer).getContainerElement();
  });

  afterEach(async () => {
    TestBed.inject(MatDialog).closeAll();
    await settle();
  });

  it('confirm shows the message with Cancel and OK, and OK resolves true (admit)', async () => {
    const answer = service.confirm('Delete this form?');
    await settle();
    expect(overlay.textContent).toContain('Delete this form?');
    expect(buttons().map(b => b.textContent.trim())).toEqual(['Cancel', 'OK']);
    button('OK').click();
    expect(await answer).toBe(true);
  });

  it('confirm resolves false on Cancel', async () => {
    const answer = service.confirm('Delete this form?');
    await settle();
    button('Cancel').click();
    expect(await answer).toBe(false);
  });

  it('confirm resolves false when the dialog is closed any other way (Escape, backdrop)', async () => {
    const answer = service.confirm('Delete this form?');
    await settle();
    TestBed.inject(MatDialog).closeAll();
    expect(await answer).toBe(false);
  });

  it('confirm uses the given title and button labels', async () => {
    const answer = service.confirm('Unsynced records will be lost.', { title: 'Lock device', confirmLabel: 'Lock', cancelLabel: 'Keep' });
    await settle();
    expect(overlay.querySelector('h2').textContent.trim()).toBe('Lock device');
    expect(buttons().map(b => b.textContent.trim())).toEqual(['Keep', 'Lock']);
    button('Lock').click();
    expect(await answer).toBe(true);
  });

  it('ask with an extra button resolves "extra" for it, true for confirm, false for Cancel', async () => {
    let answer = service.ask('Approve alice?', { extraLabel: 'Edit sync scope', confirmLabel: 'Approve' });
    await settle();
    expect(buttons().map(b => b.textContent.trim())).toEqual(['Edit sync scope', 'Cancel', 'Approve']);
    button('Edit sync scope').click();
    expect(await answer).toBe('extra');

    answer = service.ask('Approve alice?', { extraLabel: 'Edit sync scope' });
    await settle();
    button('OK').click();
    expect(await answer).toBe(true);

    answer = service.ask('Approve alice?', { extraLabel: 'Edit sync scope' });
    await settle();
    button('Cancel').click();
    expect(await answer).toBe(false);
  });

  it('confirm never resolves true for the extra button', async () => {
    const answer = service.confirm('Approve alice?', { extraLabel: 'Edit sync scope' });
    await settle();
    button('Edit sync scope').click();
    expect(await answer).toBe(false);
  });

  it('alert shows one OK button and resolves when it is pressed', async () => {
    let done = false;
    const closed = service.alert('Archived successfully.').then(() => { done = true; });
    await settle();
    expect(overlay.textContent).toContain('Archived successfully.');
    expect(buttons().map(b => b.textContent.trim())).toEqual(['OK']);
    expect(done).toBe(false);
    button('OK').click();
    await closed;
    expect(done).toBe(true);
  });

  it('keeps line breaks in the message, so a list of lines reads as a list', async () => {
    service.confirm('Remove these users?\n\nalice\nbob');
    await settle();
    const message = overlay.querySelector('.app-dialog-message') as HTMLElement;
    expect(getComputedStyle(message).whiteSpace).toBe('pre-line');
    expect(message.textContent).toContain('alice\nbob');
  });

  it('renders the message as text, never as HTML', async () => {
    service.alert('<img src=x onerror="window.__pwned=1">');
    await settle();
    expect(overlay.querySelector('.app-dialog-message img')).toBeNull();
    expect(overlay.textContent).toContain('<img src=x');
  });

  it('translates the title, message and labels through the editor translations', async () => {
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('fr', { 'Delete this form?': 'Supprimer ce formulaire ?', 'OK': 'Valider', 'Cancel': 'Annuler', 'Confirm': 'Confirmer' });
    translate.use('fr');
    service.confirm('Delete this form?', { title: 'Confirm' });
    await settle();
    expect(overlay.textContent).toContain('Supprimer ce formulaire ?');
    expect(overlay.querySelector('h2').textContent.trim()).toBe('Confirmer');
    expect(buttons().map(b => b.textContent.trim())).toEqual(['Annuler', 'Valider']);
  });

  it('is reachable from form markup outside Angular as window.appDialog', () => {
    expect((window as any).appDialog).toBe(service);
  });
});
