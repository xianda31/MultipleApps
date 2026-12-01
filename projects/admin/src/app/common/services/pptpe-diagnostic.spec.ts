import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AppComponent } from '../../../../../pptpe/src/app/app.component';
import { AcrBleReaderService } from '../../../../../pptpe/src/app/nfc/acr-ble-reader.service';
import { NfcTagReaderService, TagScan } from '../../../../../pptpe/src/app/nfc/nfc-tag-reader.service';
import { NfcRelayService } from '../../../../../pptpe/src/app/nfc/nfc-relay.service';

describe('ppTPE reader diagnostic', () => {
  it('shows only the latest UID and time on one line for each reader', () => {
    const scans = signal<readonly TagScan[]>([
      { uid: '04E50142E37384', scannedAt: '2026-01-01T12:34:56' },
      { uid: 'OLDUID', scannedAt: '2026-01-01T12:30:00' },
    ]);
    const battery = signal({ level: 80 as number | null, measuredAt: new Date('2026-01-01T12:34:56') as Date | null, error: '' });
    const reader = { state: signal({ status: 'ready', message: 'Lecteur prêt' }), scans, readError: signal(''), battery };
    const relay = {
      connected: signal(false), collector: signal({ status: 'stopped', tournament: '', message: '' }),
      lastReading: signal(null), feedback: signal(null),
    };
    spyOn(AppComponent.prototype, 'ngOnInit');
    spyOn(AppComponent.prototype, 'ngOnDestroy');
    TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        { provide: NfcTagReaderService, useValue: reader },
        { provide: AcrBleReaderService, useValue: reader },
        { provide: NfcRelayService, useValue: relay },
      ],
    });
    const fixture = TestBed.createComponent(AppComponent);
    fixture.nativeElement.style.width = '320px';
    fixture.detectChanges();

    const rows = fixture.nativeElement.querySelectorAll('.nfc-diagnostic__last-scan') as NodeListOf<HTMLElement>;
    expect(rows.length).toBe(2);
    for (const row of Array.from(rows)) {
      expect(row.textContent).toContain('04E50142E37384');
      expect(row.textContent).toContain('12:34:56');
      expect(row.parentElement!.textContent).not.toContain('OLDUID');
      const uidBounds = row.querySelector('code')!.getBoundingClientRect();
      const timeBounds = row.querySelector('small')!.getBoundingClientRect();
      expect(uidBounds.width).toBeGreaterThan(0);
      expect(uidBounds.top).toBeLessThan(timeBounds.bottom);
      expect(timeBounds.top).toBeLessThan(uidBounds.bottom);
    }

    expect(rows[0].parentElement!.textContent).toContain('Batterie : 80 %');
    expect(rows[1].parentElement!.textContent).not.toContain('Batterie :');
    battery.set({ level: null, measuredAt: null, error: 'Niveau de batterie indisponible.' });
    fixture.detectChanges();
    expect(rows[0].parentElement!.textContent).toContain('Niveau de batterie indisponible.');
    expect(rows[0].parentElement!.textContent).not.toContain('Batterie : 80 %');

    scans.set([{ uid: '12345678', scannedAt: '2026-01-01T13:00:00' }]);
    fixture.detectChanges();
    expect(rows[0].textContent).toContain('12345678');
    expect(rows[0].textContent).not.toContain('04E50142E37384');
    fixture.destroy();
  });

  it('displays the TPE battery level and clears invalid measurements', () => {
    const reader = { state: signal({ status: 'unsupported', message: '' }), scans: signal([]), readError: signal(''), battery: signal(null) };
    const relay = {
      connected: signal(false), collector: signal({ status: 'stopped', tournament: '', message: '' }),
      lastReading: signal(null), feedback: signal(null),
    };
    spyOn(AppComponent.prototype, 'ngOnInit');
    spyOn(AppComponent.prototype, 'ngOnDestroy');
    TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        { provide: NfcTagReaderService, useValue: reader },
        { provide: AcrBleReaderService, useValue: reader },
        { provide: NfcRelayService, useValue: relay },
      ],
    });
    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;
    app.mode = 'test';
    app.state = 'connected';
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Batterie : en attente');
    app['updateTpeBattery'](0.82, true);
    expect(fixture.nativeElement.textContent).toContain('Batterie : 82 % · en charge');
    spyOn(console, 'warn');
    app['updateTpeBattery'](101, false);
    expect(fixture.nativeElement.textContent).toContain('Batterie : en attente');
    expect(fixture.nativeElement.textContent).not.toContain('Batterie : 82 %');
    fixture.destroy();
  });

  it('keeps the admin relay and its latest verdict inside the NFC device card', () => {
    const reader = {
      state: signal({ status: 'ready', message: 'Lecteur prêt' }),
      scans: signal([]), readError: signal(''), battery: signal({ level: 80, measuredAt: new Date(), error: '' }),
    };
    const relay = {
      connected: signal(true), collector: signal({ status: 'active', tournament: 'Tournoi', message: '' }),
      lastReading: signal({ uid: '12345678', result: 'refused', message: 'Carte inconnue.', at: new Date() }),
      feedback: signal(null),
    };
    spyOn(AppComponent.prototype, 'ngOnInit');
    spyOn(AppComponent.prototype, 'ngOnDestroy');
    TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        { provide: NfcTagReaderService, useValue: reader },
        { provide: AcrBleReaderService, useValue: reader },
        { provide: NfcRelayService, useValue: relay },
      ],
    });
    const fixture = TestBed.createComponent(AppComponent);
    fixture.componentInstance.state = 'connected';
    fixture.detectChanges();
    const cards = fixture.nativeElement.querySelectorAll('.device-card') as NodeListOf<HTMLElement>;
    expect(cards.length).toBe(3);
    expect(cards[0].textContent).toContain('Terminal TPE');
    const details = cards[1].querySelector('details')!;
    expect(details.open).toBeTrue();
    expect(details.textContent).toContain('Pointage — Tournoi');
    expect(details.textContent).toContain('Carte inconnue.');
    relay.collector.set({ status: 'stopped', tournament: '', message: 'Pointage arrêté.' });
    fixture.detectChanges();
    expect(details.open).toBeTrue();
    expect(details.textContent).toContain('Pointage arrêté.');
    relay.collector.set({ status: 'stopped', tournament: '', message: '' });
    fixture.detectChanges();
    expect(details.open).toBeFalse();
    fixture.destroy();
  });
});
