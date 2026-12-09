import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AppComponent } from '../../../../../pptpe/src/app/app.component';
import { AcrBleReaderService } from '../../../../../pptpe/src/app/nfc/acr-ble-reader.service';
import { NfcRelayService } from '../../../../../pptpe/src/app/nfc/nfc-relay.service';

describe('ppBCSTO firmware connection', () => {
  beforeEach(() => jasmine.clock().install());
  afterEach(() => jasmine.clock().uninstall());

  async function setup() {
    const reader = { state: signal({ status: 'unsupported', message: '' }), scans: signal([]), readError: signal(''), battery: signal(null) };
    const relay = {
      connected: signal(false), collector: signal({ status: 'stopped', tournament: '', message: '' }),
      lastReading: signal(null), feedback: signal(null), hasPendingReads: false,
    };
    spyOn(AppComponent.prototype, 'ngOnInit');
    spyOn(AppComponent.prototype, 'ngOnDestroy');
    TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        { provide: AcrBleReaderService, useValue: reader },
        { provide: NfcRelayService, useValue: relay },
      ],
    });
    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;
    app.mode = 'test';
    app['tpeSessionId'] = 'test-session';
    Object.defineProperties(app, {
      initCapacitor: { value: () => Promise.resolve() },
      discoverReaders: { value: () => Promise.resolve([{ deviceType: 'wisepad3' }]) },
      getCachedConnectionToken: { value: () => Promise.resolve('test-token') },
      upsertTPESession: { value: () => Promise.resolve() },
      startHeartbeat: { value: () => {} },
      subscribePaymentRequests: { value: () => {} },
    });
    const disconnect = jasmine.createSpy('disconnectReader').and.resolveTo();
    let resolveConnection!: () => void;
    const connect = jasmine.createSpy('connectReader').and.returnValue(
      new Promise<void>(resolve => { resolveConnection = resolve; }),
    );
    Object.defineProperty(app, 'stripeTerminal', { value: { connectReader: connect, disconnectReader: disconnect } });
    const connection = app['startTPE']();
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(app.state).toBe('connecting');
    return { app, fixture, connect, disconnect, resolveConnection, connection };
  }

  it('lets a long firmware update finish without disconnecting or retrying', async () => {
    const { app, fixture, connect, disconnect, resolveConnection, connection } = await setup();
    jasmine.clock().tick(50_000);
    app['onFirmwareUpdateStarted']();
    app.firmwareProgress = 23;
    jasmine.clock().tick(15 * 60_000);
    fixture.detectChanges();

    expect(app.state).toBe('connecting');
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(app.canSignOut).toBeFalse();
    expect(fixture.nativeElement.textContent).toContain('23%');
    expect(fixture.nativeElement.textContent).toContain('plus de 15 minutes');

    app['onFirmwareUpdateFinished']();
    resolveConnection();
    await connection;
    expect(app.state).toBe('connected');
    expect(app.firmwareWarning).toBe('');
    expect(disconnect).toHaveBeenCalledTimes(1);
    fixture.destroy();
  });

  it('restarts the 90-second connection timeout after the update ends', async () => {
    const { app, fixture, disconnect, connection } = await setup();
    jasmine.clock().tick(80_000);
    app['onFirmwareUpdateStarted']();
    jasmine.clock().tick(120_000);
    app['onFirmwareUpdateFinished']();
    jasmine.clock().tick(89_999);
    expect(disconnect).toHaveBeenCalledTimes(1);
    jasmine.clock().tick(1);
    await connection;
    expect(disconnect).toHaveBeenCalledTimes(2);
    expect(app.errorMessage).toContain('90 s');
    app['clearTpeRetry']();
    fixture.destroy();
  });

  it('still times out an ordinary connection after 90 seconds', async () => {
    const { app, fixture, disconnect, connection } = await setup();
    jasmine.clock().tick(90_000);
    await connection;
    expect(disconnect).toHaveBeenCalledTimes(2);
    expect(app.state).toBe('error');
    app['clearTpeRetry']();
    fixture.destroy();
  });
});
