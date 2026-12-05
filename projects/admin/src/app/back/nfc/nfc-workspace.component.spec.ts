import { fakeAsync, flushMicrotasks, TestBed, tick } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { of } from 'rxjs';
import { NfcWorkspaceComponent } from './nfc-workspace.component';
import { NfcWorkspaceService } from '../../common/services/nfc-workspace.service';
import { TabletNfcBridgeService } from '../../common/services/tablet-nfc-bridge.service';
import { NfcLockService } from '../../common/services/nfc-lock.service';
import { ToastService } from '../../common/services/toast.service';
import { MembersService } from '../../common/services/members.service';
import { MemberSettingsService } from '../../common/services/member-settings.service';
import type { NfcSnapshot } from '../../../../../common/nfc-contract';

describe('NFC workspace', () => {
  const snapshot: NfcSnapshot = {
    members: [{ id: 'one', firstname: 'Alex', lastname: 'Exemple', license_number: '00123456', lifecycleStatus: 'ACTIVE' }],
    cards: [{
      uid: '04E50142E37384', licenseNumber: '00123456', kind: 'WHITE', stockState: 'ASSIGNED',
      status: 'ACTIVE', createdAt: '2026-11-14T10:00:00Z', updatedAt: '2026-11-14T10:00:00Z',
    }],
    requests: [], batches: [],
  };
  async function setup() {
    const service = jasmine.createSpyObj<NfcWorkspaceService>('NfcWorkspaceService', ['snapshot', 'history', 'card', 'commit', 'preview']);
    service.snapshot.and.resolveTo(snapshot);
    service.history.and.resolveTo([]);
    const tablet = jasmine.createSpyObj<TabletNfcBridgeService>('TabletNfcBridgeService', ['readOnce', 'status']);
    const toast = jasmine.createSpyObj<ToastService>('ToastService', ['showInfo']);
    const lock = jasmine.createSpyObj<NfcLockService>('NfcLockService', ['acquire', 'status']);
    lock.acquire.and.resolveTo({ token: 'test-token', release: async () => {} });
    lock.status.and.resolveTo({ occupied: false });
    tablet.readOnce.and.resolveTo(snapshot.cards[0].uid);
    tablet.status.and.resolveTo({
      sessionId: 'tablet-1', version: 'ppTPE', readerStatus: 'Ready', readerName: 'ACR1555U',
      message: 'Lecteur prêt', capturing: false,
      hardwareProbe: { state: 'Responsive', pcdPiccStatus: 1, message: 'Lecteur connecté à la tablette.', checkedAt: '' },
    });
    await TestBed.configureTestingModule({
      imports: [NfcWorkspaceComponent],
      providers: [
        { provide: NfcWorkspaceService, useValue: service },
        { provide: TabletNfcBridgeService, useValue: tablet },
        { provide: NfcLockService, useValue: lock },
        { provide: ToastService, useValue: toast },
        { provide: ActivatedRoute, useValue: { queryParamMap: of(convertToParamMap({ license: '00123456' })) } },
        { provide: MembersService, useValue: {} },
        { provide: MemberSettingsService, useValue: {} },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(NfcWorkspaceComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, service, tablet, toast, lock };
  }

  it('uses the ppTPE tablet even when the previous preference was PC', async () => {
    localStorage.setItem('fees-nfc-source', 'pc');
    const { fixture, tablet, service } = await setup();
    await fixture.componentInstance.readCard();
    fixture.detectChanges();
    expect(tablet.readOnce).toHaveBeenCalledOnceWith(jasmine.any(AbortSignal), jasmine.any(String), jasmine.any(String), 'test-token');
    expect(fixture.nativeElement.textContent).toContain('Alex Exemple');
    expect(service.commit).not.toHaveBeenCalled();
    localStorage.removeItem('fees-nfc-source');
  });

  it('shows the shared reader indicator in the single-card panel', async () => {
    const { fixture, tablet } = await setup();
    const indicator = fixture.nativeElement.querySelector('#nfc-unit-card h3 + app-nfc-reader-indicator .nfc-reader-icon') as HTMLElement;
    expect(indicator.querySelector('svg')).not.toBeNull();
    expect(indicator.classList.contains('state-connected')).toBeTrue();
    expect(indicator.title).toContain('Lecteur connecté');
    expect(fixture.nativeElement.querySelector('#nfc-unit-card').textContent).not.toContain('Lecteur : tablette avec ppBCSTO');
    expect(tablet.status).toHaveBeenCalled();
    fixture.destroy();
  });

  it('disables reading while NFC is occupied and enables it after release', fakeAsync(() => {
    let context!: Awaited<ReturnType<typeof setup>>;
    void setup().then(result => context = result);
    tick();
    const { fixture, tablet, lock } = context;
    lock.status.and.resolveTo({ occupied: true, kind: 'checkin', label: 'Tournoi' });
    tick(5000);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('NFC occupé : Tournoi');
    const readButton = fixture.nativeElement.querySelector('#nfc-unit-card button.btn-primary') as HTMLButtonElement;
    expect(readButton.disabled).toBeTrue();
    expect(readButton.title).toContain('NFC occupé : Tournoi');
    readButton.click();
    expect(tablet.readOnce).not.toHaveBeenCalled();
    lock.status.and.resolveTo({ occupied: false });
    tick(5000);
    fixture.detectChanges();
    expect(readButton.disabled).toBeFalse();
    fixture.destroy();
  }));

  it('still rejects a read if another post acquires NFC after the status check', fakeAsync(() => {
    let context!: Awaited<ReturnType<typeof setup>>;
    void setup().then(result => context = result);
    tick();
    const { fixture, tablet, lock } = context;
    lock.acquire.and.rejectWith(new Error('Lecteur NFC occupé : Tournoi.'));
    spyOn(console, 'error');
    void fixture.componentInstance.readCard();
    flushMicrotasks();
    fixture.detectChanges();
    expect(tablet.readOnce).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain('Lecteur NFC occupé : Tournoi');
    fixture.destroy();
  }));

  it('updates reader health after a disconnect and reconnection without starting a scan', fakeAsync(() => {
    let context!: Awaited<ReturnType<typeof setup>>;
    void setup().then(result => context = result);
    tick();
    flushMicrotasks();
    const { fixture, tablet } = context;
    const indicator = fixture.nativeElement.querySelector('#nfc-unit-card app-nfc-reader-indicator .nfc-reader-icon') as HTMLElement;
    const readButton = fixture.nativeElement.querySelector('#nfc-unit-card button.btn-primary') as HTMLButtonElement;
    expect(readButton.disabled).toBeFalse();
    tablet.status.and.rejectWith(new Error('Tablette indisponible'));
    tick(5_000);
    flushMicrotasks();
    fixture.detectChanges();
    expect(indicator.classList.contains('state-disconnected')).toBeTrue();
    expect(indicator.title).toContain('Tablette indisponible');
    expect(readButton.disabled).toBeTrue();
    expect(readButton.title).toContain('Tablette indisponible');
    readButton.click();
    expect(tablet.readOnce).not.toHaveBeenCalled();
    tablet.status.and.resolveTo({
      sessionId: 'tablet-1', version: 'ppTPE', readerStatus: 'Ready', readerName: 'ACR1555U',
      message: 'Lecteur prêt', capturing: false,
      hardwareProbe: { state: 'Responsive', pcdPiccStatus: 1, message: 'Lecteur connecté à la tablette.', checkedAt: '' },
    });
    tick(5_000);
    flushMicrotasks();
    fixture.detectChanges();
    expect(indicator.classList.contains('state-connected')).toBeTrue();
    expect(readButton.disabled).toBeFalse();
    expect(tablet.readOnce).not.toHaveBeenCalled();
    tablet.status.and.returnValue(new Promise(() => {}));
    tick(10_000);
    fixture.detectChanges();
    expect(indicator.classList.contains('state-disconnected')).toBeTrue();
    expect(readButton.disabled).toBeTrue();
    expect(readButton.title).toContain('expirée');
    fixture.destroy();
    const count = tablet.status.calls.count();
    tick(10_000);
    expect(tablet.status.calls.count()).toBe(count);
  }));

  it('identifies a presented card without opening a member or modifying its attribution', async () => {
    const { fixture, service, toast } = await setup();
    await fixture.componentInstance.readCard();
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    expect(root.textContent).toContain('Alex Exemple');
    expect(root.textContent).toContain('Blanche — Active');
    expect(toast.showInfo).toHaveBeenCalledWith('Espace NFC', 'Lecture terminée : aucun pointage ni changement d’attribution.');
    expect(root.querySelector('.alert-info')).toBeNull();
    expect(root.textContent).toContain('Mettre hors service');
    expect(root.textContent).not.toContain('Déclarer perdue');
    expect(service.card).not.toHaveBeenCalled();
    expect(service.commit).not.toHaveBeenCalled();
    expect(fixture.componentInstance.query).toBe('00123456');
  });

  it('shows card modification confirmation as a toast', async () => {
    const { fixture, service, toast } = await setup();
    spyOn(window, 'confirm').and.returnValue(true);
    fixture.componentInstance.selectedUid = snapshot.cards[0].uid;
    await fixture.componentInstance.cardAction('DISABLE');
    fixture.detectChanges();
    expect(service.card).toHaveBeenCalled();
    expect(toast.showInfo).toHaveBeenCalledWith('Espace NFC', 'Modification enregistrée.');
    expect(fixture.nativeElement.querySelector('.alert-info')).toBeNull();
  });

  it('offers correction for a disabled personal card and makes new personal assignments explicit', async () => {
    const { fixture, tablet, service } = await setup();
    const component = fixture.componentInstance;
    component.data = { ...snapshot, cards: [{ ...snapshot.cards[0], kind: 'PERSONAL', status: 'DISABLED' }] };
    component.selectedUid = snapshot.cards[0].uid;
    component.identified = true;
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    expect(root.textContent).toContain('Corriger : carte blanche');
    expect(root.textContent).not.toContain('Restituer et remettre en stock');

    tablet.readOnce.and.resolveTo('04E50142E37385');
    await component.readCard();
    fixture.detectChanges();
    expect(root.textContent).toContain('Ajouter au stock des cartes blanches');
    const inputGroup = root.querySelector('#nfc-owner')!.closest('.input-group')!;
    expect(inputGroup.querySelector('label')?.textContent).toContain('Affecter à');
    expect(inputGroup.querySelector('button')?.textContent?.trim()).toBe('Valider');
    const confirm = spyOn(window, 'confirm').and.returnValue(false);
    await component.cardAction('ASSIGN');
    expect(confirm).toHaveBeenCalledWith(jasmine.stringMatching(/comme nominative/));
    expect(service.card).not.toHaveBeenCalled();
  });

  it('offers an explicit restoration after reading lost or retired white and personal cards', async () => {
    const { fixture, service } = await setup();
    const root: HTMLElement = fixture.nativeElement;
    for (const kind of ['WHITE', 'PERSONAL'] as const) {
      for (const stockState of ['LOST', 'RETIRED'] as const) {
        service.snapshot.and.resolveTo({
          ...snapshot, cards: [{ ...snapshot.cards[0], kind, stockState, status: 'DISABLED' }],
        });
        await fixture.componentInstance.readCard();
        fixture.detectChanges();
        expect(root.textContent).toContain('Remettre en service');
        expect(root.textContent).toContain('Hors service');
        expect(root.textContent).not.toContain('perdue');
        expect(root.querySelector('#nfc-owner')).toBeNull();
      }
    }
    expect(service.card).not.toHaveBeenCalled();
  });

  it('does not treat unavailable data as an unknown card or write after a declined confirmation', async () => {
    const { fixture, service } = await setup();
    spyOn(window, 'confirm').and.returnValue(false);
    fixture.componentInstance.selectedUid = snapshot.cards[0].uid;
    await fixture.componentInstance.cardAction('RETURN');
    expect(service.card).not.toHaveBeenCalled();
    service.snapshot.and.rejectWith(new Error('Backend absent'));
    await fixture.componentInstance.readCard();
    fixture.detectChanges();
    expect(fixture.componentInstance.identified).toBeFalse();
    expect(fixture.nativeElement.textContent).toContain('Backend absent');
  });

  it('shows reader errors inside the unit card and keeps refresh errors at page level', async () => {
    const { fixture, tablet, service } = await setup();
    tablet.readOnce.and.rejectWith(new Error('Tablette indisponible'));
    await fixture.componentInstance.readCard();
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelector('#nfc-unit-card [role="alert"]')?.textContent).toContain('Tablette indisponible');
    expect(root.querySelectorAll('[role="alert"]').length).toBe(1);

    service.snapshot.and.rejectWith(new Error('Backend absent'));
    await fixture.componentInstance.refresh();
    fixture.detectChanges();
    expect(root.querySelector('#nfc-unit-card [role="alert"]')).toBeNull();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('Backend absent');
  });

  it('lists active card recipients surname first, sorted by surname then first name', async () => {
    const { fixture, service } = await setup();
    service.snapshot.and.resolveTo({
      ...snapshot,
      members: [
        { id: 'one', firstname: 'Alice', lastname: 'Zola', license_number: '00123456', lifecycleStatus: 'ACTIVE' },
        { id: 'two', firstname: 'Zoé', lastname: 'Évrard', license_number: '00123457', lifecycleStatus: 'ACTIVE' },
        { id: 'three', firstname: 'Bruno', lastname: 'Évrard', license_number: '00123458', lifecycleStatus: 'ACTIVE' },
      ],
    });

    await fixture.componentInstance.readCard();
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const options = Array.from(root.querySelectorAll<HTMLOptionElement>('#nfc-owner option')).slice(1);
    expect(options.map(option => option.text)).toEqual([
      'Évrard Bruno — 00123458',
      'Évrard Zoé — 00123457',
      'Zola Alice — 00123456',
    ]);
  });

  it('disables assignment with an explanation when the recipient has another active card', async () => {
    const { fixture } = await setup();
    const component = fixture.componentInstance;
    component.selectedUid = '04E50142E37385';
    component.identified = true;
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const inputGroup = root.querySelector('#nfc-owner')!.closest('.input-group')!;
    const button = inputGroup.querySelector<HTMLButtonElement>('button')!;
    expect(button.disabled).toBeTrue();
    expect(root.querySelector('#nfc-active-card-conflict')?.textContent).toContain(snapshot.cards[0].uid);
    expect(root.textContent).not.toContain('Carte active d’un autre titulaire');
    component.data = { ...snapshot, cards: [{ ...snapshot.cards[0], status: 'DISABLED' }] };
    fixture.detectChanges();
    expect(button.disabled).toBeFalse();
    expect(root.querySelector('#nfc-active-card-conflict')).toBeNull();
  });

  it('shows actionable import results and permits confirmation only when all checks pass', async () => {
    const { fixture } = await setup();
    const component = fixture.componentInstance;
    const row = {
      line: 2, firstname: 'Alex', lastname: 'Exemple', licenseNumber: '00123456',
      uid: '04E50142E37384', outcome: 'CREATE' as const, message: 'Nouvelle attribution',
    };
    component.fileRows = [row];
    component.checks = [row];
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const confirm = () => Array.from(root.querySelectorAll('button'))
      .find(button => button.textContent?.includes('Confirmer et lancer'))!;
    expect(root.textContent).toContain('1 ligne vérifiée');
    expect(root.textContent).toContain('1 à créer, 0 déjà attribuée(s) au même adhérent, 0 anomalie(s)');
    expect(root.querySelector('details tbody')?.textContent).toContain('Alex');
    expect(root.querySelector('details tbody')?.textContent).toContain('Exemple');
    expect(root.querySelector('details tbody')?.textContent).toContain('00123456');
    expect(confirm().disabled).toBeFalse();

    component.checks = [{ ...row, outcome: 'ERROR', message: 'Licence inconnue ou ambiguë.' }];
    fixture.detectChanges();
    expect(root.querySelector('.table-danger')?.textContent).toContain('Licence inconnue ou ambiguë.');
    expect(confirm().disabled).toBeTrue();
  });

  it('automatically verifies all CSV rows after loading without writing', async () => {
    const { fixture, service } = await setup();
    const component = fixture.componentInstance;
    const row = { firstname: 'Alex', lastname: 'Exemple', licenseNumber: '123456', uid: '04E50142E37384' };
    const rows = Array.from({ length: 158 }, () => row);
    service.preview.and.returnValue(rows.map((entry, index) => ({
      ...entry, line: index + 2, outcome: 'CREATE' as const, message: 'Nouvelle attribution',
    })));
    const csv = ['prenom;nom;licence;uid', ...rows.map(entry =>
      `${entry.firstname};${entry.lastname};${entry.licenseNumber};${entry.uid}`)].join('\n');
    const input = document.createElement('input');
    input.type = 'file';
    const files = new DataTransfer();
    files.items.add(new File([csv], 'cards.csv', { type: 'text/csv' }));
    input.files = files.files;
    const event = new Event('change');
    Object.defineProperty(event, 'target', { value: input });
    await component.readFile(event);
    fixture.detectChanges();

    expect(service.preview).toHaveBeenCalledOnceWith(rows, snapshot);
    expect(fixture.nativeElement.textContent).toContain('158 lignes vérifiées');
    expect(fixture.nativeElement.querySelector('#nfc-import-count')).toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain('Visualiser et vérifier');
    expect(component.canImport).toBeTrue();
    expect(service.commit).not.toHaveBeenCalled();
  });

  it('only mentions already registered cards in the confirmation when there are any', async () => {
    const { fixture } = await setup();
    const component = fixture.componentInstance;
    const row = {
      line: 2, firstname: 'Alex', lastname: 'Exemple', licenseNumber: '00123456',
      uid: '04E50142E37384', outcome: 'CREATE' as const, message: 'Nouvelle attribution',
    };
    const confirm = spyOn(window, 'confirm').and.returnValue(false);
    component.filename = 'cards.csv';
    component.fileRows = [row];
    component.checks = [row];
    await component.startImport();
    expect(confirm).toHaveBeenCalledWith('Importer 1 carte du fichier cards.csv ?');
    component.fileRows = [row, row];
    component.checks = [row, { ...row, line: 3, outcome: 'SKIP' }];
    await component.startImport();
    expect(confirm.calls.mostRecent().args[0]).toContain('1 carte déjà enregistrée sera ignorée.');
  });

  it('filters the pools independently and lists personal cards by surname and first name', async () => {
    const { fixture } = await setup();
    const component = fixture.componentInstance;
    component.query = '';
    component.showPersonalCards = false;
    component.data = {
      ...snapshot,
      members: [
        { id: 'one', firstname: 'Alice', lastname: 'Zola', license_number: '00123456', lifecycleStatus: 'ACTIVE' },
        { id: 'two', firstname: 'Zoé', lastname: 'Évrard', license_number: '00123457', lifecycleStatus: 'ACTIVE' },
        { id: 'three', firstname: 'Bruno', lastname: 'Évrard', license_number: '00123458', lifecycleStatus: 'ACTIVE' },
      ],
      cards: [
        snapshot.cards[0],
        { ...snapshot.cards[0], uid: '04E50142E37385', kind: 'PERSONAL' },
        { ...snapshot.cards[0], uid: '04E50142E37386', kind: 'PERSONAL', licenseNumber: '00123457' },
        { ...snapshot.cards[0], uid: '04E50142E37387', kind: 'PERSONAL', licenseNumber: '00123458' },
        { ...snapshot.cards[0], uid: '04E50142E37388', kind: undefined },
      ],
    };
    const root: HTMLElement = fixture.nativeElement;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const pools = root.querySelector<HTMLElement>('section[aria-labelledby="nfc-pools-heading"]')!;
    const white = root.querySelector<HTMLInputElement>('#nfc-show-white')!;
    const personal = root.querySelector<HTMLInputElement>('#nfc-show-personal')!;
    expect(white.checked).toBeTrue();
    expect(personal.checked).toBeFalse();
    expect(pools.textContent).toContain('Cartes blanches');
    expect(pools.textContent).not.toContain('Cartes nominatives');
    expect(root.textContent).toContain('Cartes dont le type reste à préciser');

    personal.click();
    white.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(pools.textContent).not.toContain('Cartes blanches');
    expect(Array.from(pools.querySelectorAll('tbody tr code')).map(element => element.textContent?.trim()))
      .toEqual(['04E50142E37387', '04E50142E37386', '04E50142E37385', '04E50142E37388']);
    expect(pools.textContent).toContain('Évrard Bruno');
    expect(pools.textContent).toContain('Nominative');

    component.showPersonalCards = false;
    component.searchCards('Évrard Bruno');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(personal.checked).toBeTrue();
    expect(Array.from(pools.querySelectorAll('tbody tr code')).map(element => element.textContent?.trim()))
      .toEqual(['04E50142E37387']);
    expect(root.textContent).not.toContain('Cartes dont le type reste à préciser');
  });

  it('places the pools before the unit and CSV card sections on the same page', async () => {
    const { fixture } = await setup();
    const root: HTMLElement = fixture.nativeElement;
    const pools = root.querySelector<HTMLElement>('#nfc-pools-heading')!;
    const unit = Array.from(root.querySelectorAll('h3')).find(heading => heading.textContent?.includes('Carte unitaire'))!;
    const csv = Array.from(root.querySelectorAll('h3')).find(heading => heading.textContent?.includes('Import par lot CSV'))!;
    expect(pools.compareDocumentPosition(unit) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(unit.closest('.col-lg-6')).not.toBeNull();
    expect(csv.closest('.col-lg-6')).not.toBeNull();
    expect(unit.closest('.col-lg-6')).not.toBe(csv.closest('.col-lg-6'));
    expect(root.querySelector('#nfc-import-file')).not.toBeNull();
    expect(root.querySelector('nav[aria-label="Sections NFC"]')).toBeNull();
  });

  it('opens a card from the pool in the unit card section', async () => {
    const { fixture, service } = await setup();
    const root: HTMLElement = fixture.nativeElement;
    const scroll = spyOn(HTMLElement.prototype, 'scrollIntoView');
    root.querySelector<HTMLButtonElement>('section[aria-labelledby="nfc-pools-heading"] tbody button')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(service.history).toHaveBeenCalledWith(`card:${snapshot.cards[0].uid}`);
    expect(root.querySelector('section[aria-labelledby="nfc-add-heading"]')?.textContent).toContain(snapshot.cards[0].uid);
    expect(scroll).toHaveBeenCalled();
  });
});
