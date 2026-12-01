import { fakeAsync, flushMicrotasks, tick } from '@angular/core/testing';
import { NfcLockBusyError, NfcLockService, type NfcLease } from './nfc-lock.service';

describe('NFC lock client', () => {
  const token = 'b814482e-3c45-4df4-a3ef-b7a4ec0446e7';

  it('renews a lease and releases it after an in-flight renewal', fakeAsync(() => {
    const service = new NfcLockService();
    let finishRenewal!: (value: object) => void;
    const mutation = jasmine.createSpy().and.callFake(({ input }: { input: string }) => {
      const request = JSON.parse(input);
      if (request.action === 'acquire') return Promise.resolve({ data: JSON.stringify({ acquired: true, token }) });
      if (request.action === 'renew') return new Promise(resolve => { finishRenewal = resolve; });
      return Promise.resolve({ data: JSON.stringify({ released: true }) });
    });
    Object.defineProperty(service, 'client', { value: { mutations: { controlNfcLock: mutation } } });
    let lease!: NfcLease;
    void service.acquire('checkin', 'Tournoi', fail).then(value => lease = value);
    flushMicrotasks();
    tick(12_000);
    void lease.release();
    flushMicrotasks();
    expect(mutation.calls.count()).toBe(2);
    finishRenewal({ data: JSON.stringify({ renewed: true }) });
    flushMicrotasks();
    expect(mutation.calls.count()).toBe(3);
    expect(JSON.parse(mutation.calls.mostRecent().args[0].input)).toEqual({ action: 'release', token });
  }));

  it('signals a lost lease when renewal times out and does not report release as successful', fakeAsync(() => {
    const service = new NfcLockService();
    const mutation = jasmine.createSpy().and.callFake(({ input }: { input: string }) =>
      JSON.parse(input).action === 'acquire'
        ? Promise.resolve({ data: JSON.stringify({ acquired: true, token }) })
        : new Promise(() => {}));
    Object.defineProperty(service, 'client', { value: { mutations: { controlNfcLock: mutation } } });
    const onLost = jasmine.createSpy('onLost');
    spyOn(console, 'error');
    let lease!: NfcLease;
    void service.acquire('workspace', 'Cartes', onLost).then(value => lease = value);
    flushMicrotasks();
    tick(20_000);
    expect(onLost).toHaveBeenCalledOnceWith(jasmine.any(Error));
    void lease.release();
    flushMicrotasks();
    expect(mutation.calls.count()).toBe(2);
  }));

  it('explains which activity occupies the reader', async () => {
    const service = new NfcLockService();
    Object.defineProperty(service, 'client', { value: { mutations: {
      controlNfcLock: async () => ({ data: JSON.stringify({ acquired: false, occupied: true, kind: 'checkin', label: 'Tournoi' }) }),
    } } });
    await expectAsync(service.acquire('workspace', 'Cartes', fail)).toBeRejectedWithError(NfcLockBusyError, /occupé.*Tournoi/);
  });
});
