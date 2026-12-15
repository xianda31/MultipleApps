import { fakeAsync, flushMicrotasks, TestBed, tick } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';
import { DBhandler } from '../../../common/services/graphQL.service';
import { Game } from '../fees.interface';
import { TournamentCashierConflictComponent } from './tournament-cashier-conflict.component';
import {
  CashierPresenceState, TournamentCashierPresenceMonitor, TournamentCashierPresenceStore,
} from './tournament-cashier-presence.service';

describe('Tournament cashier presence', () => {
  type Presence = Awaited<ReturnType<TournamentCashierPresenceStore['list']>>[number];

  it('detects two roles for the same tournament and clears the conflict when one leaves', fakeAsync(() => {
    const records = new Map<string, Presence>();
    const store = jasmine.createSpyObj<TournamentCashierPresenceStore>('store', ['write', 'list', 'remove']);
    store.write.and.callFake(async presence => {
      const updatedAt = new Date().toISOString();
      records.set(presence.id, { ...presence, updatedAt });
      return updatedAt;
    });
    store.list.and.callFake(async gameId => [...records.values()].filter(item => item.gameId === gameId));
    store.remove.and.callFake(async id => { records.delete(id); });
    const pointage = new TournamentCashierPresenceMonitor(store);
    const boutique = new TournamentCashierPresenceMonitor(store);
    let pointageState: CashierPresenceState = 'inactive';
    let boutiqueState: CashierPresenceState = 'inactive';
    pointage.state$.subscribe(state => pointageState = state);
    boutique.state$.subscribe(state => boutiqueState = state);

    pointage.start('2026_1', 'pointage');
    flushMicrotasks();
    expect(pointageState).toBe('clear');
    boutique.start('2026_1', 'boutique');
    flushMicrotasks();
    expect(boutiqueState).toBe('conflict');
    tick(10_000);
    expect(pointageState).toBe('conflict');

    boutique.stop();
    flushMicrotasks();
    tick(10_000);
    expect(pointageState).toBe('clear');
    expect(boutiqueState).toBe('inactive');
    pointage.stop();
    flushMicrotasks();
  }));

  it('ignores expired and unrelated presences, reports failures and retries', fakeAsync(() => {
    const store = jasmine.createSpyObj<TournamentCashierPresenceStore>('store', ['write', 'list', 'remove']);
    store.write.and.callFake(async () => new Date().toISOString());
    store.remove.and.resolveTo();
    const now = Date.now();
    store.list.and.resolveTo([
      { id: 'expired', gameId: 'game', role: 'boutique', updatedAt: new Date(now - 151_000).toISOString(), ttl: 1 },
      { id: 'other', gameId: 'other', role: 'boutique', updatedAt: new Date(now).toISOString(), ttl: 1 },
      { id: 'same-role', gameId: 'game', role: 'pointage', updatedAt: new Date(now).toISOString(), ttl: 1 },
    ]);
    spyOn(console, 'error');
    const monitor = new TournamentCashierPresenceMonitor(store);
    let state: CashierPresenceState = 'inactive';
    monitor.state$.subscribe(value => state = value);
    monitor.start('game', 'pointage');
    flushMicrotasks();
    expect(state).toBe('clear');
    store.list.and.rejectWith(new Error('offline'));
    tick(10_000);
    expect(state).toBe('unknown');
    store.list.and.resolveTo([{ id: 'cashier', gameId: 'game', role: 'boutique', updatedAt: new Date(now).toISOString(), ttl: 1 }]);
    tick(10_000);
    expect(state).toBe('conflict');
    store.write.and.resolveTo('2020-01-01T00:00:10.000Z');
    store.list.and.resolveTo([{ id: 'cashier', gameId: 'game', role: 'boutique', updatedAt: '2020-01-01T00:00:00.000Z', ttl: 1 }]);
    tick(10_000);
    expect(state).toBe('conflict');
    store.list.and.resolveTo([{ id: 'cashier', gameId: 'game', role: 'boutique', updatedAt: null, ttl: 1 }]);
    tick(10_000);
    expect(state).toBe('unknown');
    monitor.stop();
    flushMicrotasks();
  }));

  it('removes a write that finishes after the page stops monitoring', fakeAsync(() => {
    const store = jasmine.createSpyObj<TournamentCashierPresenceStore>('store', ['write', 'list', 'remove']);
    let finish!: (value: string) => void;
    store.write.and.returnValue(new Promise<string>(resolve => finish = resolve));
    store.remove.and.resolveTo();
    spyOn(console, 'error');
    const monitor = new TournamentCashierPresenceMonitor(store);
    let state: CashierPresenceState = 'inactive';
    monitor.state$.subscribe(value => state = value);
    monitor.start('game', 'boutique');
    tick(8_000);
    expect(state).toBe('unknown');
    monitor.stop();
    expect(store.remove).toHaveBeenCalledTimes(1);
    finish(new Date().toISOString());
    flushMicrotasks();
    expect(store.remove).toHaveBeenCalledTimes(2);
    expect(store.list).not.toHaveBeenCalled();
    expect(state).toBe('inactive');
  }));

  it('displays presence conflicts without a false warning in the cashier panel', async () => {
    const state = new BehaviorSubject<CashierPresenceState>('unknown');
    const monitor = jasmine.createSpyObj<TournamentCashierPresenceMonitor>('monitor', ['start', 'stop'], { state$: state });
    await TestBed.configureTestingModule({
      imports: [TournamentCashierConflictComponent],
      providers: [{ provide: DBhandler, useValue: { create_custom_key: (season: string, id: number) => `${season}_${id}` } }],
    }).overrideComponent(TournamentCashierConflictComponent, {
      set: { providers: [{ provide: TournamentCashierPresenceMonitor, useValue: monitor }] },
    }).compileComponents();
    const fixture = TestBed.createComponent(TournamentCashierConflictComponent);
    fixture.componentRef.setInput('game', { season: '2026', tournament: { id: 1 } } as Game);
    fixture.componentRef.setInput('claimsCashier', true);
    fixture.detectChanges();
    expect(monitor.start).toHaveBeenCalledWith('2026_1', 'pointage');
    expect(fixture.nativeElement.querySelector('.alert-warning')?.textContent).toContain('Impossible de vérifier');
    state.next('conflict');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.alert-danger')?.textContent).toContain('Caisse active sur les deux postes');
    fixture.componentRef.setInput('cashierView', true);
    fixture.detectChanges();
    expect(monitor.start).toHaveBeenCalledWith('2026_1', 'boutique');
    state.next('unknown');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.alert-warning')).toBeNull();
    state.next('conflict');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.alert-danger')?.textContent).toContain('Caisse active sur les deux postes');
    fixture.componentRef.setInput('claimsCashier', false);
    fixture.detectChanges();
    expect(monitor.stop).toHaveBeenCalled();
    fixture.destroy();
  });
});
