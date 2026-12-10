import { registerLocaleData } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { By } from '@angular/platform-browser';
import localeFr from '@angular/common/locales/fr';
import { fakeAsync, flushMicrotasks, TestBed, tick } from '@angular/core/testing';
import { NgbModal, NgbTooltip } from '@ng-bootstrap/ng-bootstrap';
import { Router } from '@angular/router';
import { BehaviorSubject, of, Subject } from 'rxjs';
import { TournamentService } from '../../../common/services/tournament.service';
import { MembersService } from '../../../common/services/members.service';
import { MemberNfcCardService } from '../../../common/services/member-nfc-card.service';
import { PdfService } from '../../../common/services/pdf.service';
import { SystemDataService } from '../../../common/services/system-data.service';
import { ToastService } from '../../../common/services/toast.service';
import { ProductService } from '../../../common/services/product.service';
import { BreakingNewsService } from '../../breaking-news/breaking-news.service';
import { FEE_RATE, Game, Gamer, Game_status } from '../fees.interface';
import { FeesCollectorComponent, computePlayerGridLayout } from './fees-collector.component';
import { FeesCollectorService } from './fees-collector.service';
import { FFB_proxyService } from '../../../common/ffb/services/ffb.service';
import { ClubMember } from '../../../common/ffb/interface/club-member.interface';
import { Member } from '../../../common/interfaces/member.interface';
import { rosterSignature } from './fees-pairs.util';
import { PaymentMode } from '../../shop/cart/cart.interface';
import { CartService } from '../../shop/cart/cart.service';
import { BuyerContextService } from '../../shop/services/buyer-context.service';
import { BookService } from '../../services/book.service';
import { GameCardService } from '../../services/game-card.service';
import { ShopInitializationService } from '../../shop/services/shop-initialization.service';
import { CardPaymentOrchestratorService } from '../../services/card-payment-orchestrator.service';
import { CardSaleService } from '../../services/card-sale.service';
import { ShopComponent } from '../../shop/shop.component';
import { StripeCheckoutOrchestrator } from '../../shop/stripe-checkout/stripe-checkout.orchestrator';
import { FeesNfcControlComponent } from './fees-nfc-control.component';
import { TournamentCashierConflictComponent } from './tournament-cashier-conflict.component';

@Component({ selector: 'app-shop', standalone: true, template: 'Vente en présentiel' })
class CashierShopStub {
  @Input() onlineMode = true;
  @Input() embedded = false;
  hasPendingSale = false;
  isSaving = false;
  tpePaymentInProgress = false;
}

@Component({ selector: 'app-fees-nfc-control', standalone: true, template: '' })
class NfcControlStub {
  @Input() game!: Game;
  @Input() paymentPreference = 'card';
  @Input() blocked = false;
  @Output() checkedIn = new EventEmitter<void>();
  @Output() lockBusy = new EventEmitter<string>();
  @Output() sessionState = new EventEmitter<boolean>();
  async stopForModeChange() { return true; }
}

@Component({ selector: 'app-tournament-cashier-conflict', standalone: true, template: '' })
class CashierConflictStub {
  @Input() game!: Game;
  @Input() cashierView = false;
  @Input() claimsCashier = false;
}

describe('FeesCollectorComponent player cards', () => {
  it('counts rendered slots, preserving placeholders until the list is compacted', () => {
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    const gamers = Array.from({ length: 54 }, (_, index) => ({
      license: String(index), validated: false,
    } as Gamer));
    Object.assign(component, {
      game: { gamers }, hideValidated: false, compactValidated: false,
      visibleGamerLicenses: new Set(gamers.map(gamer => gamer.license)),
    });
    expect(component.visiblePlayerSlotCount).toBe(54);
    component.hideValidated = true;
    gamers.slice(16).forEach(gamer => gamer.validated = true);
    expect(component.visiblePlayerSlotCount).toBe(54);
    component.compactValidated = true;
    expect(component.visiblePlayerSlotCount).toBe(16);
    component.game.gamers = [];
    expect(component.visiblePlayerSlotCount).toBe(0);
  });

  it('lays out an even column count that fills the visible height when possible', () => {
    const rem = 16;
    const small = computePlayerGridLayout(16, 1264, 640, rem);
    const medium = computePlayerGridLayout(36, 1264, 640, rem);
    const huge = computePlayerGridLayout(54, 1264, 640, rem);
    expect(small.cols).toBeLessThan(medium.cols);
    expect(small.density).toBeLessThan(medium.density);
    expect(huge.cols).toBe(medium.cols);
    expect(huge.density).toBeGreaterThanOrEqual(medium.density);
    for (const slots of [2, 8, 18, 30, 52, 80]) {
      const layout = computePlayerGridLayout(slots, 1264, 640, rem);
      expect(layout.cols % 2).toBe(0);
      expect(layout.density).toBeGreaterThanOrEqual(0);
      expect(layout.density).toBeLessThanOrEqual(1);
    }
    const short = computePlayerGridLayout(16, 1264, 320, rem);
    expect(short.cols).toBeGreaterThan(small.cols);
    // Viewport très large (ex. zoom 75 % sur écran 1920) : grandes fiches sur 6 colonnes.
    expect(computePlayerGridLayout(12, 2560, 1100, rem)).toEqual({ cols: 6, density: 0 });
    expect(computePlayerGridLayout(0, 1264, 640, rem).cols % 2).toBe(0);
    expect(computePlayerGridLayout(16, 3200, 640, rem).cols % 2).toBe(0);
  });

  it('looks up guest clubs by license, falls back to the name and retries failures', async () => {
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    const search = jasmine.createSpy('searchPlayersSuchAs');
    Object.assign(component, { guestClubs: new Map(), ffbService: { searchPlayersSuchAs: search } });
    const gamer = { is_member: false, license: '00123456', firstname: 'Jean', lastname: 'DUPONT' } as Gamer;
    search.and.resolveTo({ items: [], totalPages: 1 });
    search.withArgs('DUPONT Jean', { currentPage: 1, maxPerPage: 80 })
      .and.resolveTo({ items: [], totalPages: 2 });
    search.withArgs('DUPONT Jean', { currentPage: 2, maxPerPage: 80 }).and.resolveTo({
      items: [{ license_number: '00123456', club: { label: 'Bridge Club' } }], totalPages: 2,
    });
    await component.loadGuestClub(gamer);
    expect(component.guestClubDescription(gamer)).toBe('Bridge Club');
    expect(search).toHaveBeenCalledTimes(3);
    await component.loadGuestClub(gamer);
    expect(search).toHaveBeenCalledTimes(3);

    const other = { ...gamer, license: '00765432' };
    search.withArgs('765432', { currentPage: 1, maxPerPage: 80 }).and.rejectWith(new Error('offline'));
    spyOn(console, 'error');
    await component.loadGuestClub(other);
    expect(component.guestClubDescription(other)).toContain('indisponible');
    search.withArgs('765432', { currentPage: 1, maxPerPage: 80 }).and.resolveTo({
      items: [{ license_number: '00765432', club: {} }], totalPages: 1,
    });
    await component.loadGuestClub(other);
    expect(component.guestClubDescription(other)).toBe('Club non renseigné');
  });

  function quickSaleDependencies(debt = 0, asset = 0) {
    return {
      quickSaleCart: new CartService({} as BookService, jasmine.createSpyObj('ProductService', ['getProduct']), {} as GameCardService),
      buyerContext: { loadBalance: jasmine.createSpy().and.resolveTo({ debtAmount: debt, assetAmount: asset }) },
      cardProductId: 'card-product',
      cardProductReady: true,
    };
  }

  it('starts automatic settlement once after the last check-in and waits for an ongoing sale', fakeAsync(() => {
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    Object.assign(component, {
      selected_tournament: { id: 1, status: Game_status.RECOVERED },
      game: { tournament: { id: 1 }, gamers: [{ validated: true }] },
      pendingCheckIns: new Set<string>(), operationalMode: 'classic',
      quickSaleModalOpen: true, quickSaleSaving: false, pairChangePending: false,
      changingOperationalMode: false, destroyed: false, autoSettlementInProgress: false,
    });
    let finish!: (value: boolean) => void;
    const validate = spyOn(component, 'validate_fees').and.returnValue(new Promise(resolve => finish = resolve));
    component.check_status(true);
    component.check_status(true);
    expect(validate).not.toHaveBeenCalled();
    component.quickSaleModalOpen = false;
    tick(500);
    expect(validate).toHaveBeenCalledTimes(1);
    component.check_status(true);
    expect(validate).toHaveBeenCalledTimes(1);
    finish(true);
    flushMicrotasks();
  }));

  it('starts settlement on the cashier after the last cash payment', fakeAsync(() => {
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    const gamer = { license: '1', firstname: 'Jean', lastname: 'Test', price: 3, validated: false } as Gamer;
    const fees = {
      playersLoading: false, rosterLocked: false, paymentPreference: 'euro',
      collectGamerCash: jasmine.createSpy().and.callFake(async () => { gamer.validated = true; return true; }),
    };
    Object.assign(component, {
      selected_tournament: { id: 1, status: Game_status.RECOVERED },
      game: { tournament: { id: 1 }, gamers: [gamer] },
      feesCollectorService: fees, pendingCheckIns: new Set<string>(), operationalMode: 'cashier',
      modalService: { open: () => ({ componentInstance: {}, result: Promise.resolve(true) }) },
      toastService: jasmine.createSpyObj('ToastService', ['showSuccess', 'showWarning']),
      quickSaleModalOpen: false, quickSaleSaving: false, pairChangePending: false,
      changingOperationalMode: false, destroyed: false, autoSettlementInProgress: false,
    });
    const validate = spyOn(component, 'validate_fees').and.resolveTo(true);
    void component.collectCash(gamer);
    flushMicrotasks();
    expect(fees.collectGamerCash).toHaveBeenCalledOnceWith(gamer);
    expect(validate).toHaveBeenCalledTimes(1);
    tick(500);
    flushMicrotasks();
    expect(validate).toHaveBeenCalledTimes(1);
    expect(component.selected_tournament?.id).toBe(1);
  }));

  it('does not apply a deferred settlement to another tournament', fakeAsync(() => {
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    Object.assign(component, {
      selected_tournament: { id: 1, status: Game_status.RECOVERED },
      game: { tournament: { id: 1 }, gamers: [{ validated: true }] },
      pendingCheckIns: new Set<string>(), operationalMode: 'classic',
      quickSaleModalOpen: true, quickSaleSaving: false, changingOperationalMode: false,
      pairChangePending: false, destroyed: false,
    });
    const validate = spyOn(component, 'validate_fees').and.resolveTo(true);
    component.check_status(true);
    component.selected_tournament = { id: 2, status: Game_status.RECOVERED } as typeof component.selected_tournament;
    tick(500);
    expect(validate).not.toHaveBeenCalled();
  }));

  it('removes only the cashier tournament after a remote settlement and waits for pending operations', async () => {
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    const tournament = { id: 1, status: Game_status.RECOVERED };
    const toast = jasmine.createSpyObj('ToastService', ['showInfo', 'showWarning']);
    Object.assign(component, {
      cashierView: true, selected_tournament: tournament, pendingCheckIns: new Set(['1']),
      feesCollectorService: { readSettlementStatus: jasmine.createSpy().and.resolveTo('completed') },
      toastService: toast,
    });
    const clear = spyOn(component, 'clear_session');
    await component['syncSettlementStatus']();
    expect(tournament.status).toBe(Game_status.COMPLETED);
    expect(clear).not.toHaveBeenCalled();
    component.pendingCheckIns.clear();
    component.openingTournament = true;
    await component['syncSettlementStatus']();
    expect(clear).not.toHaveBeenCalled();
    component.openingTournament = false;
    await component['syncSettlementStatus']();
    expect(clear).toHaveBeenCalledOnceWith();
    expect(toast.showInfo).toHaveBeenCalledTimes(1);
  });

  it('closes the cashier panel only after a successful local or remote settlement', fakeAsync(() => {
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    const tournament = { id: 1, date: '2026-11-25', title: 'Tournoi', entryCount: 2, status: Game_status.RECOVERED };
    const fees = {
      save_fees: jasmine.createSpy().and.resolveTo(false),
      clear_tournament: jasmine.createSpy(),
      readSettlementStatus: jasmine.createSpy().and.resolveTo('completed'),
    };
    Object.assign(component, {
      cashierView: true, cashierPanelClosed: new EventEmitter<void>(), selected_tournament: tournament,
      game: { tournament: { id: 1 }, gamers: [{ validated: true }] }, next_tournaments: [tournament],
      feesCollectorService: fees, pendingCheckIns: new Set<string>(), operationalMode: 'cashier',
      toastService: jasmine.createSpyObj('ToastService', ['showInfo', 'showWarning']),
    });
    spyOn(component, 'cancelQuickSale');
    const closed = spyOn(component.cashierPanelClosed, 'emit');

    let saved: boolean | undefined;
    void component.validate_fees().then(result => saved = result);
    flushMicrotasks();
    expect(saved).toBeFalse();
    expect(closed).not.toHaveBeenCalled();
    expect(component.selected_tournament).toBe(tournament);
    fees.save_fees.and.resolveTo(true);
    component.check_status(true);
    flushMicrotasks();
    expect(closed).toHaveBeenCalledTimes(1);
    expect(fees.clear_tournament).toHaveBeenCalledTimes(1);

    tournament.status = Game_status.RECOVERED;
    component.selected_tournament = tournament as typeof component.selected_tournament;
    void component['syncSettlementStatus']();
    flushMicrotasks();
    expect(closed).toHaveBeenCalledTimes(2);
    expect(fees.clear_tournament).toHaveBeenCalledTimes(2);
  }));

  it('allows closing the tournament picker and blocks closing during pending work', () => {
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    const fees = { clear_tournament: jasmine.createSpy() };
    Object.assign(component, {
      cashierView: true, cashierPanelClosed: new EventEmitter<void>(), feesCollectorService: fees,
      pendingCheckIns: new Set<string>(), operationalMode: 'cashier',
      selected_tournament: { id: 1 }, game: { tournament: { id: 1 } },
    });
    spyOn(component, 'cancelQuickSale');
    const closed = spyOn(component.cashierPanelClosed, 'emit');
    component.pendingCheckIns.add('1');
    component.closeCashierPanel();
    expect(closed).not.toHaveBeenCalled();
    expect(fees.clear_tournament).not.toHaveBeenCalled();
    component.pendingCheckIns.clear();
    component['autoSettlementTimer'] = setTimeout(() => {}, 1000);
    component.closeCashierPanel();
    expect(closed).not.toHaveBeenCalled();
    clearTimeout(component['autoSettlementTimer']);
    component['autoSettlementTimer'] = undefined;
    component.closeCashierPanel();
    expect(fees.clear_tournament).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledTimes(1);
    component.closeCashierPanel();
    expect(fees.clear_tournament).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledTimes(2);
  });

  it('ignores a delayed settlement status for a previously selected tournament', async () => {
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    const first = { id: 1, status: Game_status.RECOVERED };
    const second = { id: 2, status: Game_status.RECOVERED };
    let finish!: (status: string) => void;
    Object.assign(component, {
      cashierView: true, selected_tournament: first,
      feesCollectorService: { readSettlementStatus: () => new Promise<string>(resolve => finish = resolve) },
      toastService: jasmine.createSpyObj('ToastService', ['showInfo', 'showWarning']),
    });
    const clear = spyOn(component, 'clear_session');
    const polling = component['syncSettlementStatus']();
    component.selected_tournament = second as typeof component.selected_tournament;
    finish('completed');
    await polling;
    expect(second.status).toBe(Game_status.RECOVERED);
    expect(clear).not.toHaveBeenCalled();
  });

  it('reports a lost settlement connection once and retries', async () => {
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    const read = jasmine.createSpy().and.rejectWith(new Error('offline'));
    const toast = jasmine.createSpyObj('ToastService', ['showInfo', 'showWarning']);
    Object.assign(component, {
      selected_tournament: { id: 1, status: Game_status.RECOVERED },
      feesCollectorService: { readSettlementStatus: read }, toastService: toast,
    });
    await component['syncSettlementStatus']();
    await component['syncSettlementStatus']();
    expect(read).toHaveBeenCalledTimes(2);
    expect(toast.showWarning).toHaveBeenCalledTimes(1);
  });

  it('waits for tournament initialization and recovery before synchronizing cards', async () => {
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    const refresh = jasmine.createSpy().and.resolveTo();
    Object.assign(component, {
      selected_tournament: { id: 1 }, openingTournament: true, recoveryDecisionPending: true,
      feesCollectorService: { refreshAdvanceData: refresh },
    });
    await component['syncAdvanceData']();
    component['openingTournament'] = false;
    await component['syncAdvanceData']();
    expect(refresh).not.toHaveBeenCalled();
    component.recoveryDecisionPending = false;
    await component['syncAdvanceData']();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('does not report a stale card synchronization failure on a different tournament', async () => {
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    let reject!: (error: Error) => void;
    const toast = jasmine.createSpyObj('ToastService', ['showWarning']);
    Object.assign(component, {
      selected_tournament: { id: 1 },
      feesCollectorService: { refreshAdvanceData: () => new Promise<void>((_, fail) => reject = fail) },
      toastService: toast,
    });
    spyOn(console, 'warn');
    const syncing = component['syncAdvanceData']();
    component.selected_tournament = { id: 2 } as typeof component.selected_tournament;
    reject(new Error('Tournament changed'));
    await syncing;
    expect(toast.showWarning).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalled();
  });

  it('reports card synchronization failures for the active tournament and retries', async () => {
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    const refresh = jasmine.createSpy().and.rejectWith(new Error('offline'));
    const toast = jasmine.createSpyObj('ToastService', ['showWarning']);
    Object.assign(component, {
      selected_tournament: { id: 1 },
      feesCollectorService: { refreshAdvanceData: refresh }, toastService: toast,
    });
    spyOn(console, 'error');
    await component['syncAdvanceData']();
    await component['syncAdvanceData']();
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(toast.showWarning).toHaveBeenCalledTimes(1);
  });

  it('does not settle automatically while a recovered tournament or NFC verdict needs attention', () => {
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    Object.assign(component, {
      operationalMode: 'classic', recoveryDecisionPending: true,
      selected_tournament: { id: 1, status: Game_status.RECOVERED },
      game: { tournament: { id: 1 }, gamers: [{ validated: true }] },
      nfcControl: { verdictUnconfirmed: true }, pendingCheckIns: new Set<string>(),
    });
    const validate = spyOn(component, 'validate_fees').and.resolveTo(true);
    component.check_status(true);
    Object.assign(component, { recoveryDecisionPending: false });
    component.check_status(true);
    expect(validate).not.toHaveBeenCalled();
  });

  it('renders progress, player status and the quick-sale action without selecting a payment', async () => {
    registerLocaleData(localeFr);
    const gamer: Gamer = {
      license: '00000001', firstname: 'Jean', lastname: 'DUPONT', is_member: true,
      game_credits: 0, debt: 2, credit: 0, index: 0, in_euro: false, price: 3,
      validated: false, enabled: true, photo_url$: null, member_id: '1', my_birthday: null,
    };
    const game: Game = {
      season: '2026', fee_rate: FEE_RATE.STANDARD, member_trn_price: 3,
      non_member_trn_price: 5, fees_doubled: false, alphabetic_sort: false,
      tournament: { id: 1, name: 'Tournoi', date: '2026-11-15', time: '14:00' },
      gamers: [gamer, { ...gamer, index: 1, license: '00000002', firstname: 'Anne', validated: true, enabled: false }],
    };
    let hideValidated = false;
    let compactValidated = false;
    const configuration$ = new BehaviorSubject({
      banks: [], membership_payment_warning_month: 12, nfc_check_in_active: false,
    });
    const bridge = jasmine.createSpyObj<MemberNfcCardService>('MemberNfcCardService', ['get']);
    const guestSearch = jasmine.createSpy('searchPlayersSuchAs').and.resolveTo({
      items: [{ license_number: '00000002', club: { label: 'Bridge Club' } }], totalPages: 1,
    });
    const sharedManualCheckIns = new Subject<number>();
    const modal = { open: jasmine.createSpy('open') };
    const feesService = {
      game$: new BehaviorSubject(game), sharedManualCheckIn$: sharedManualCheckIns.asObservable(),
      get_tournament: () => ({ id: 1, status: Game_status.RECOVERED }),
      get_view_preferences: () => ({ hideValidated, compactValidated }),
      set_hide_validated: (hidden: boolean, compact = false) => {
        compactValidated = hidden && compact;
        return hideValidated = hidden;
      },
      stamps_collected: () => 0,
      euros_collected: () => 0,
      paymentPreference: 'card',
      nfcCheckInEnabled: true,
      setGamerPayment: jasmine.createSpy().and.resolveTo(true),
      clear_tournament: jasmine.createSpy(),
      readSettlementStatus: jasmine.createSpy().and.resolveTo(null),
      collectGamerCash: jasmine.createSpy().and.callFake(async (player: Gamer) => {
        player.validated = true;
        player.in_euro = true;
        feesService.game$.next(game);
        return true;
      }),
      cancelGamerCheckIn: jasmine.createSpy().and.resolveTo(true),
      addPair: jasmine.createSpy().and.resolveTo(true),
      replacePlayer: jasmine.createSpy().and.resolveTo(true),
      removePair: jasmine.createSpy().and.resolveTo(true),
    };
    await TestBed.configureTestingModule({
      imports: [FeesCollectorComponent],
      providers: [
        { provide: FeesCollectorService, useValue: feesService },
        { provide: TournamentService, useValue: { list_next_tournaments: () => of([]) } },
        { provide: MembersService, useValue: {
          listMembers: () => of([]),
          getMemberbyLicense: () => ({ id: '1', firstname: 'Jean', lastname: 'DUPONT', license_number: '00000001' }),
        } },
        { provide: MemberNfcCardService, useValue: bridge },
        { provide: SystemDataService, useValue: { get_configuration: () => configuration$ } },
        { provide: ProductService, useValue: { listProducts: () => of([{ account: 'CAR', paired: false, price: 10 }]) } },
        { provide: BreakingNewsService, useValue: { activate: () => {}, deactivate: () => {} } },
        { provide: PdfService, useValue: {} },
        { provide: NgbModal, useValue: modal },
        { provide: ToastService, useValue: jasmine.createSpyObj('ToastService', ['showSuccess', 'showWarning']) },
        { provide: Router, useValue: {} },
        { provide: FFB_proxyService, useValue: { searchPlayersSuchAs: guestSearch } },
        { provide: BookService, useValue: {} },
        { provide: GameCardService, useValue: {} },
        { provide: BuyerContextService, useValue: { loadBalance: () => Promise.resolve({ debtAmount: 2, assetAmount: 0 }) } },
        { provide: ShopInitializationService, useValue: {
          tpeReaderConnected$: of(false), tpeReaderLabel$: of(''), tpeScanning$: of(false), initTPE: () => Promise.resolve(),
        } },
        { provide: CardPaymentOrchestratorService, useValue: { isRemoteMode: true } },
        { provide: CardSaleService, useValue: {} },
      ],
    }).overrideComponent(FeesCollectorComponent, {
      remove: { imports: [FeesNfcControlComponent, TournamentCashierConflictComponent], providers: [BuyerContextService, StripeCheckoutOrchestrator] },
      add: { imports: [NfcControlStub, CashierConflictStub] },
    }).compileComponents();
    localStorage.setItem('fees-collector.station-role', 'classic');
    const fixture = TestBed.createComponent(FeesCollectorComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    // Le scénario vérifie la bascule depuis l'état « caisse déportée » ; le défaut (caisse locale)
    // est couvert par fees-collector.restore.spec.ts.
    fixture.componentInstance.remoteCashier = true;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-fees-nfc-control')).toBeNull();
    expect(fixture.nativeElement.querySelector('#operationalMode-nfc')).toBeNull();
    const localCashier = fixture.nativeElement.querySelector('#localCashier') as HTMLButtonElement;
    expect(localCashier.disabled).toBeFalse();
    const conflictView = fixture.debugElement.query(By.directive(CashierConflictStub)).componentInstance as CashierConflictStub;
    expect(conflictView.claimsCashier).toBeFalse();
    expect(localCashier.getAttribute('aria-pressed')).toBe('false');
    expect(localCashier.querySelector('.bi-cash-coin')).not.toBeNull();
    expect(localCashier.querySelector('.fee-cash-icon--absent')).not.toBeNull();
    const operatorControls = fixture.nativeElement.querySelector('.fee-operator-controls') as HTMLElement;
    expect(operatorControls.textContent).toContain('Opérateur :');
    expect(operatorControls.contains(localCashier)).toBeTrue();
    expect(operatorControls.querySelector('.fee-progress')).toBeNull();
    const blockLabels: HTMLElement[] = Array.from(fixture.nativeElement.querySelectorAll('.fee-block-label'));
    expect(blockLabels.map(label => label.textContent!.trim())).toEqual(['Tarification :', 'Opérateur :', 'Affichage :']);
    const header = fixture.nativeElement.querySelector('.fee-selected-tournament') as HTMLElement;
    expect(blockLabels.every(label => header.contains(label))).toBeTrue();
    expect(getComputedStyle(localCashier).height).toBe('36px');
    expect(getComputedStyle(localCashier).width).toBe('36px');
    fixture.nativeElement.style.width = '1600px';
    const centers = Array.from(header.children).map(item => {
      const bounds = item.getBoundingClientRect();
      return bounds.top + bounds.height / 2;
    });
    expect(Math.max(...centers) - Math.min(...centers)).toBeLessThan(2);
    fixture.nativeElement.style.width = '';
    for (const label of blockLabels.slice(1)) {
      expect(getComputedStyle(label).fontSize).toBe(getComputedStyle(blockLabels[0]).fontSize);
      expect(getComputedStyle(label).fontWeight).toBe(getComputedStyle(blockLabels[0]).fontWeight);
    }
    expect(fixture.nativeElement.querySelector('.quick-sale-btn')).toBeNull();
    expect(fixture.nativeElement.querySelector('.fee-operator-presence')).toBeNull();
    expect(fixture.nativeElement.querySelector('.fees-cashier-guidance')).toBeNull();
    expect(fixture.nativeElement.querySelector('.fees-collector-header button.btn-outline-warning')).toBeNull();
    expect(fixture.nativeElement.querySelector('.fees-footer-actions > .fees-footer-secondary:last-child button')).not.toBeNull();
    for (const [id, label, tooltip] of [
      ['gamerFilterAll', 'Tous', 'Tous les joueurs'],
      ['gamerFilterPending', 'Manquants', 'les places sont conservées'],
      ['gamerFilterRemaining', 'Restants', 'automatiquement compactée'],
    ]) {
      expect(fixture.nativeElement.querySelector(`#${id}`).getAttribute('aria-label')).toBe(label);
      const filterDebug = fixture.debugElement.query(By.css(`label[for="${id}"]`));
      filterDebug.injector.get(NgbTooltip).animation = false;
      const filterLabel = filterDebug.nativeElement;
      filterLabel.dispatchEvent(new Event('mouseenter'));
      fixture.detectChanges();
      expect(document.body.querySelector('.tooltip-inner')?.textContent).toContain(tooltip);
      filterLabel.dispatchEvent(new Event('mouseleave'));
      fixture.detectChanges();
    }
    if (matchMedia('(orientation: landscape) and (min-width: 992px)').matches) {
      const originalGamers = game.gamers;
      fixture.nativeElement.style.width = '1280px';
      const widths: number[] = [];
      const fontSizes: number[] = [];
      for (const count of [16, 36, 54]) {
        game.gamers = Array.from({ length: count }, (_, index) => ({
          ...gamer, index, license: String(index),
        }));
        fixture.detectChanges();
        const grid = fixture.nativeElement.querySelector('.fees-gamers-grid') as HTMLElement;
        const card = grid.querySelector<HTMLElement>('.fee-player-card')!;
        expect(getComputedStyle(grid).gridTemplateColumns.split(' ').length % 2).toBe(0);
        expect(grid.scrollWidth).toBeLessThanOrEqual(grid.clientWidth);
        widths.push(card.getBoundingClientRect().width);
        fontSizes.push(parseFloat(getComputedStyle(card.querySelector('.fee-player-name')!).fontSize));
      }
      expect(widths[0]).toBeGreaterThanOrEqual(widths[1]);
      expect(widths[1]).toBeGreaterThanOrEqual(widths[2]);
      expect(widths[0]).toBeGreaterThan(widths[2]);
      expect(fontSizes[0]).toBeGreaterThanOrEqual(fontSizes[1]);
      expect(fontSizes[1]).toBeGreaterThanOrEqual(fontSizes[2]);
      expect(fontSizes[0]).toBeGreaterThan(fontSizes[2]);
      const rootEl = fixture.nativeElement.querySelector('.fees-collector-root') as HTMLElement;
      expect(rootEl.classList.contains('fees-collector-root--fill')).toBeTrue();
      expect(Math.abs(rootEl.getBoundingClientRect().bottom - window.innerHeight)).toBeLessThan(24);
      const receiptEl = fixture.nativeElement.querySelector('.fee-receipt') as HTMLElement;
      const footerEl = fixture.nativeElement.querySelector('.fees-collector-footer') as HTMLElement;
      expect(footerEl.getBoundingClientRect().top - receiptEl.getBoundingClientRect().bottom).toBeLessThan(16);
      expect(footerEl.getBoundingClientRect().bottom).toBeLessThanOrEqual(rootEl.getBoundingClientRect().bottom + 1);
      fixture.componentInstance.setValidatedFilter(true, true);
      game.gamers.slice(16).forEach(player => player.validated = true);
      fixture.detectChanges();
      const enlargedCard = fixture.nativeElement.querySelector('.fees-gamers-grid .fee-player-card') as HTMLElement;
      expect(enlargedCard.getBoundingClientRect().width).toBeGreaterThan(widths[2]);
      game.gamers = originalGamers;
      fixture.componentInstance.setValidatedFilter(false);
      fixture.nativeElement.style.width = '';
      fixture.detectChanges();
    }
    const initialCards: HTMLElement[] = Array.from(fixture.nativeElement.querySelectorAll('.fee-player-card'));
    gamer.credit = 1;
    fixture.detectChanges();
    expect(initialCards[0].querySelector('.fee-financial-info')).toBeNull();
    const optionsButton = initialCards[0].querySelector<HTMLButtonElement>('.fee-options-button')!;
    const optionsRow = optionsButton.parentElement!;
    expect(Math.abs(optionsButton.getBoundingClientRect().right - optionsRow.getBoundingClientRect().right)).toBeLessThan(1);
    optionsButton.click();
    fixture.detectChanges();
    expect(document.body.querySelector('.fee-options-menu')?.textContent).toContain('Offert');
    optionsButton.click();
    fixture.detectChanges();
    for (const preference of ['card', 'euro'] as const) {
      feesService.paymentPreference = preference;
      fixture.detectChanges();
      expect(initialCards[0].querySelector('.fee-checkin-button')).toBeNull();
      expect(initialCards[0].querySelector('.fee-options-button')).not.toBeNull();
      game.gamers[1].is_member = false;
      game.gamers[1].validated = false;
      fixture.detectChanges();
      expect(initialCards[1].querySelector('.fee-checkin-button')).toBeNull();
      if (preference === 'card') {
        const avatarDebug = fixture.debugElement.queryAll(By.css('.fee-avatar'))[1];
        avatarDebug.injector.get(NgbTooltip).animation = false;
        avatarDebug.nativeElement.dispatchEvent(new Event('mouseenter'));
        await fixture.whenStable();
        fixture.detectChanges();
        const tooltip = document.body.querySelector('.tooltip-inner')!;
        expect(tooltip.textContent).toBe('Joueur extérieurBridge Club');
        expect(tooltip.querySelector('br')).not.toBeNull();
        avatarDebug.nativeElement.dispatchEvent(new Event('mouseleave'));
        fixture.detectChanges();
      }
      game.gamers[1].validated = true;
      fixture.detectChanges();
      expect(initialCards[1].querySelector('.fee-checkin-button')).not.toBeNull();
      game.gamers[1].is_member = true;
    }
    feesService.paymentPreference = 'card';
    gamer.game_credits = 1;
    fixture.detectChanges();
    expect(initialCards[0].querySelector('.fee-checkin-button')).not.toBeNull();
    game.fees_doubled = true;
    fixture.detectChanges();
    expect(initialCards[0].querySelector('.fee-checkin-button')).toBeNull();
    game.fees_doubled = false;
    gamer.game_credits = 0;
    fixture.detectChanges();
    configuration$.next({ banks: [], membership_payment_warning_month: 12, nfc_check_in_active: true });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.fees-collector-header button.btn-outline-warning')).toBeNull();
    fixture.debugElement.query(By.css('#localCashier')).injector.get(NgbTooltip).animation = false;
    localCashier.dispatchEvent(new Event('mouseenter'));
    fixture.detectChanges();
    expect(document.body.querySelector('.tooltip-inner')?.textContent)
      .toContain('Sans caisse sur ce poste : cliquer pour prendre la caisse');
    localCashier.click();
    fixture.detectChanges();
    expect(document.body.querySelector('.tooltip-inner')?.textContent)
      .toContain('Caisse sur ce poste : cliquer pour ne pas gérer la caisse');
    expect(fixture.componentInstance.remoteCashier).toBeFalse();
    expect(conflictView.claimsCashier).toBeTrue();
    expect(localCashier.getAttribute('aria-pressed')).toBe('true');
    expect(localCashier.querySelector('.fee-cash-icon--absent')).toBeNull();
    expect(fixture.nativeElement.querySelector('.quick-sale-btn')).not.toBeNull();
    expect(initialCards[0].querySelector('.fee-checkin-button')).not.toBeNull();
    expect(initialCards[0].querySelector('.fee-financial-info')!.textContent).toContain('Dette');
    expect(initialCards[0].querySelector('.fee-financial-info')!.textContent).toContain('Avoir');
    expect(Math.abs(optionsButton.getBoundingClientRect().right - optionsRow.getBoundingClientRect().right)).toBeLessThan(1);
    expect(fixture.nativeElement.querySelector('.fee-operator-presence')).toBeNull();
    expect(fixture.nativeElement.querySelector('.fees-cashier-guidance')).toBeNull();
    localCashier.click();
    fixture.detectChanges();
    expect(document.body.querySelector('.tooltip-inner')?.textContent)
      .toContain('Sans caisse sur ce poste : cliquer pour prendre la caisse');
    localCashier.dispatchEvent(new Event('mouseleave'));
    fixture.detectChanges();
    expect(fixture.componentInstance.remoteCashier).toBeTrue();
    expect(conflictView.claimsCashier).toBeFalse();
    expect(fixture.nativeElement.querySelector('.quick-sale-btn')).toBeNull();
    expect(initialCards[0].querySelector('.fee-financial-info')).toBeNull();
    gamer.credit = 0;
    localCashier.click();
    fixture.detectChanges();
    const nfcSale = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('.quick-sale-btn')!;
    expect(nfcSale.disabled).toBeFalse();
    expect(nfcSale.querySelector('.bi-cart-fill')).not.toBeNull();
    sessionStorage.removeItem('fees-collector.operational-session');
    configuration$.next({ banks: [], membership_payment_warning_month: 12, nfc_check_in_active: false });
    fixture.detectChanges();
    configuration$.next({ banks: [], membership_payment_warning_month: 12, nfc_check_in_active: true });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-fees-nfc-control')).not.toBeNull();
    expect(operatorControls.querySelector('app-fees-nfc-control')).not.toBeNull();
    configuration$.next({ banks: [], membership_payment_warning_month: 12, nfc_check_in_active: false });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-fees-nfc-control')).toBeNull();
    expect(fixture.nativeElement.querySelector('#operationalMode-nfc')).toBeNull();
    expect(fixture.nativeElement.querySelector('.fees-collector-header button.btn-outline-warning')).toBeNull();
    fixture.componentInstance.operationalMode = 'classic';

    const cards: HTMLElement[] = Array.from(fixture.nativeElement.querySelectorAll('.fee-player-card'));
    expect(fixture.nativeElement.querySelector('.fee-progress').textContent).toContain('1 / 2 pointés');
    for (const [credits, label] of [[0, '0 crédit'], [1, '1 crédit'], [2, '2 crédits']] as const) {
      gamer.game_credits = credits;
      fixture.detectChanges();
      expect(cards[0].querySelector('.fee-credit-badge')!.textContent!.trim()).toBe(label);
    }
    gamer.game_credits = 3;
    gamer.validated = true;
    fixture.detectChanges();
    expect(cards[0].querySelector('.fee-credit-badge')!.textContent!.trim()).toBe('2 crédits');
    game.fees_doubled = true;
    fixture.detectChanges();
    expect(cards[0].querySelector('.fee-credit-badge')!.textContent!.trim()).toBe('1 crédit');
    fixture.componentInstance.selected_tournament!.status = Game_status.COMPLETED;
    fixture.detectChanges();
    expect(cards[0].querySelector('.fee-credit-badge')!.textContent!.trim()).toBe('3 crédits');
    fixture.componentInstance.selected_tournament!.status = Game_status.RECOVERED;
    gamer.in_euro = true;
    fixture.detectChanges();
    expect(cards[0].querySelector('.fee-credit-badge')!.textContent!.trim()).toBe('3 crédits');
    gamer.in_euro = false;
    gamer.enabled = false;
    fixture.detectChanges();
    expect(cards[0].querySelector('.fee-credit-badge')!.textContent!.trim()).toBe('3 crédits');
    gamer.validated = false;
    gamer.enabled = true;
    game.fees_doubled = false;
    gamer.game_credits = 0;
    fixture.detectChanges();
    expect(cards[0].textContent).toContain('Dette');
    expect(cards[0].querySelector('.quick-sale-btn')).not.toBeNull();
    expect(cards[1].classList.contains('is-checked-in')).toBeTrue();
    expect(cards[1].querySelector('.fee-checkin-button')!.textContent!.trim()).toBe('Offert');
    expect(cards[1].querySelector('.quick-sale-btn')).toBeNull();

    feesService.paymentPreference = 'euro';
    cards[0].querySelector<HTMLButtonElement>('.fee-checkin-button')!.click();
    await Promise.resolve();
    fixture.detectChanges();
    const confirmation = fixture.nativeElement.querySelector('.confirmation') as HTMLElement;
    expect(confirmation.textContent).toContain('Pointage confirmé');
    expect(confirmation.textContent).toContain('Jean DUPONT');
    expect(getComputedStyle(confirmation.parentElement!).position).toBe('fixed');
    expect(getComputedStyle(confirmation.parentElement!).pointerEvents).toBe('none');
    expect(confirmation.getBoundingClientRect().width).toBeGreaterThan(200);
    await fixture.componentInstance.cancelCheckIn(gamer);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.confirmation')).toBeNull();
    feesService.paymentPreference = 'card';

    const setPayment = spyOn(fixture.componentInstance, 'setGamerPayment');
    gamer.debt = 0;
    cards[0].querySelector<HTMLButtonElement>('.quick-sale-btn')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.quick-sale-panel')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.quick-sale-panel').textContent).toContain('Mode de paiement');
    const panel = fixture.nativeElement.querySelector('.quick-sale-panel') as HTMLElement;
    expect(panel.querySelector<HTMLInputElement>('input[name="quickSaleCardType"]:checked')).toBeNull();
    expect(panel.querySelectorAll('input[name="quickSalePayment"]').length).toBe(4);
    expect(panel.querySelector<HTMLInputElement>('input[name="quickSalePayment"]:checked')).toBeNull();
    panel.querySelector<HTMLInputElement>('#quickSaleCheque')!.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.quickSaleForm!.mode).toBe(PaymentMode.CHEQUE);
    expect(panel.querySelector('[aria-label="Banque du chèque"]')).not.toBeNull();
    panel.querySelector<HTMLInputElement>('#quickSaleCredit')!.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.quickSaleForm!.mode).toBe(PaymentMode.CREDIT);
    expect(panel.querySelector('[aria-label="Banque du chèque"]')).toBeNull();
    const validate = panel.querySelector<HTMLButtonElement>('.btn-primary')!;
    expect(validate.disabled).toBeTrue();
    panel.querySelector<HTMLInputElement>('#quickSaleShared')!.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.quickSaleForm!.cartePartagee).toBeTrue();
    expect(panel.querySelector('app-input-member')).not.toBeNull();
    expect(validate.disabled).toBeTrue();
    panel.querySelector<HTMLInputElement>('#quickSaleIndividual')!.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.quickSaleForm!.cartePartagee).toBeFalse();
    expect(panel.querySelector('app-input-member')).toBeNull();
    expect(validate.disabled).toBeFalse();
    fixture.componentInstance.quickSaleSaving = true;
    fixture.detectChanges();
    expect(panel.querySelector<HTMLInputElement>('#quickSaleCash')!.matches(':disabled')).toBeTrue();
    fixture.componentInstance.quickSaleSaving = false;
    fixture.componentInstance.tpePaymentActive = true;
    Object.defineProperty(fixture.componentInstance, 'quickSaleTpeEnabled', { value: true, configurable: true });
    fixture.detectChanges();
    const tpeImage = fixture.nativeElement.querySelector('app-tpe-reader-indicator img') as HTMLImageElement;
    expect(tpeImage.classList.contains('state-disconnected')).toBeTrue();
    expect(tpeImage.alt).toBe('TPE hors ligne');
    expect(panel.querySelector('.quick-sale-panel-header app-tpe-reader-indicator')).not.toBeNull();
    expect(panel.textContent).not.toContain('TPE indisponible');
    expect(panel.querySelectorAll('input[name="quickSalePayment"]').length).toBe(5);
    const tpeRadio = panel.querySelector<HTMLInputElement>('#quickSaleCard')!;
    expect(tpeRadio.disabled).toBeTrue();
    const paymentLabels = Array.from(panel.querySelectorAll<HTMLLabelElement>('.quick-sale-payment-option'));
    expect(paymentLabels.every(label => label.textContent!.trim() === '')).toBeTrue();
    expect(paymentLabels.every(label => label.getBoundingClientRect().top === paymentLabels[0].getBoundingClientRect().top)).toBeTrue();
    paymentLabels[0].dispatchEvent(new Event('mouseenter'));
    fixture.detectChanges();
    expect(document.body.querySelector('.tooltip-inner')?.textContent).toContain('Espèces');
    paymentLabels[0].dispatchEvent(new Event('mouseleave'));
    fixture.detectChanges();
    expect(panel.querySelector('#quickSaleCredit + label .bi-journal-bookmark')).not.toBeNull();
    tpeRadio.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.quickSaleForm!.mode).toBe(PaymentMode.CREDIT);
    fixture.componentInstance.tpeReaderConnected = true;
    fixture.componentInstance.stripeTerminal.sharedRequest$.next(null);
    fixture.detectChanges();
    expect(tpeImage.classList.contains('state-connected')).toBeTrue();
    expect(fixture.nativeElement.querySelector('app-shared-tpe-status').textContent).not.toContain('TPE disponible');
    expect(tpeRadio.disabled).toBeFalse();
    tpeRadio.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.quickSaleForm!.mode).toBe(PaymentMode.CARD);
    expect(validate.disabled).toBeFalse();
    fixture.componentInstance.stripeTerminal.sharedRequest$.next({
      id: 'shared-tpe-v1', reservationId: 'other', origin: 'shop', status: 'processing', paymentIntentId: 'pi_test',
    });
    fixture.detectChanges();
    expect(validate.disabled).toBeTrue();
    panel.querySelector<HTMLInputElement>('#quickSaleCash')!.click();
    fixture.detectChanges();
    expect(validate.disabled).toBeFalse();
    fixture.componentInstance.stripeTerminal.sharedRequest$.next(undefined);
    fixture.detectChanges();
    expect(tpeRadio.disabled).toBeTrue();
    fixture.componentInstance.quickSaleForm!.mode = PaymentMode.CARD;
    fixture.detectChanges();
    expect(validate.disabled).toBeTrue();
    fixture.componentInstance.stripeTerminal.sharedRequest$.next(null);
    fixture.detectChanges();
    expect(validate.disabled).toBeFalse();
    fixture.componentInstance.tpePaymentActive = false;
    Object.defineProperty(fixture.componentInstance, 'quickSaleTpeEnabled', { value: false, configurable: true });
    fixture.componentInstance.quickSaleForm!.mode = null;
    fixture.componentInstance.quickSaleUncertain = true;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.quick-sale-panel').textContent).not.toContain('J’ai vérifié');
    expect(fixture.nativeElement.querySelector('.quick-sale-panel .btn-primary').disabled).toBeTrue();
    fixture.componentInstance.quickSaleUncertain = false;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.fee-checkin-button')).not.toBeNull();
    expect(fixture.componentInstance.quickSaleGamer).toBe(gamer);
    feesService.paymentPreference = 'euro';
    fixture.detectChanges();
    cards[0].querySelector<HTMLButtonElement>('.fee-checkin-button')!.click();
    expect(setPayment).toHaveBeenCalledOnceWith(gamer, 'euro');
    feesService.paymentPreference = 'card';
    setPayment.calls.reset();
    const checkStatus = spyOn(fixture.componentInstance, 'check_status').and.callThrough();
    fixture.componentInstance.check_status();
    fixture.componentInstance.cancelQuickSale();
    expect(checkStatus).toHaveBeenCalledTimes(2);
    fixture.detectChanges();
    cards[0].querySelector<HTMLButtonElement>('.fee-checkin-button')!.click();
    fixture.detectChanges();
    expect(setPayment).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Offert');
    feesService.paymentPreference = 'euro';
    fixture.detectChanges();
    cards[0].querySelector<HTMLButtonElement>('.fee-checkin-button')!.click();
    expect(setPayment).toHaveBeenCalledOnceWith(gamer, 'euro');
    gamer.game_credits = 10;
    feesService.paymentPreference = 'card';
    fixture.detectChanges();
    setPayment.calls.reset();
    cards[0].querySelector<HTMLButtonElement>('.fee-checkin-button')!.click();
    expect(setPayment).toHaveBeenCalledOnceWith(gamer, 'card');
    feesService.paymentPreference = 'euro';
    fixture.detectChanges();
    setPayment.calls.reset();
    cards[0].querySelector<HTMLButtonElement>('.fee-checkin-button')!.click();
    expect(setPayment).toHaveBeenCalledOnceWith(gamer, 'euro');
    const cancelCheckIn = spyOn(fixture.componentInstance, 'cancelCheckIn');
    cards[1].querySelector<HTMLButtonElement>('.fee-checkin-button')!.click();
    expect(cancelCheckIn).toHaveBeenCalledOnceWith(game.gamers[1]);
    for (const alphabeticSort of [false, true]) {
      game.alphabetic_sort = alphabeticSort;
      fixture.nativeElement.querySelector('#gamerFilterPending').click();
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelectorAll('.fee-player-card').length).toBe(1);
      expect(fixture.nativeElement.querySelector('.fee-player-name').textContent).toContain('Jean');
      feesService.game$.next(game);
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelectorAll('.fee-player-card').length).toBe(1);
      game.gamers[1].validated = false;
      feesService.game$.next(game);
      fixture.detectChanges();
      const slots: HTMLElement[] = Array.from(fixture.nativeElement.querySelectorAll('.gamer-container'));
      const nextPlayerPosition = slots[1].getBoundingClientRect();
      expect(nextPlayerPosition.height).toBeGreaterThan(0);
      gamer.validated = true;
      feesService.game$.next(game);
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelectorAll('.gamer-container').length).toBe(2);
      expect(slots[0].classList.contains('gamer-placeholder')).toBeTrue();
      expect(getComputedStyle(slots[0]).visibility).toBe('hidden');
      expect(slots[0].hasAttribute('inert')).toBeTrue();
      expect(slots[0].getBoundingClientRect().height).toBeGreaterThan(0);
      expect(slots[1].getBoundingClientRect().x).toBe(nextPlayerPosition.x);
      expect(slots[1].getBoundingClientRect().y).toBe(nextPlayerPosition.y);
      gamer.validated = false;
      game.gamers[1].validated = true;
      feesService.game$.next(game);
      fixture.detectChanges();
      expect(slots[0].classList.contains('gamer-placeholder')).toBeFalse();
      expect(slots[0].hasAttribute('inert')).toBeFalse();
      fixture.nativeElement.querySelector('label[for="gamerFilterPending"]').click();
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelectorAll('.gamer-container').length).toBe(1);
      expect(fixture.nativeElement.querySelector('.fee-player-name').textContent).toContain('Jean');
      game.gamers[1].validated = false;
      feesService.game$.next(game);
      fixture.detectChanges();
      fixture.nativeElement.querySelector('#gamerFilterRemaining').click();
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelectorAll('.gamer-container').length).toBe(2);
      gamer.validated = true;
      feesService.game$.next(game);
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelectorAll('.gamer-container').length).toBe(1);
      expect(fixture.nativeElement.querySelector('.fee-player-name').textContent).toContain('Anne');
      expect(fixture.nativeElement.querySelector('#gamerFilterRemaining').checked).toBeTrue();
      gamer.validated = false;
      game.gamers[1].validated = true;
      feesService.game$.next(game);
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelectorAll('.gamer-container').length).toBe(1);
      expect(fixture.nativeElement.querySelector('.fee-player-name').textContent).toContain('Jean');
      fixture.nativeElement.querySelector('#gamerFilterAll').click();
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelectorAll('.fee-player-card').length).toBe(2);
    }
    const component = fixture.componentInstance;
    const footerActions = fixture.nativeElement.querySelector('.fees-footer-actions');
    expect(footerActions.querySelectorAll('button').length).toBe(3);
    const managementButton = footerActions.querySelector('button');
    expect(managementButton.textContent).toContain('Gérer les paires');
    expect(fixture.nativeElement.querySelector('.fees-collector-header').textContent).not.toContain('Ajouter une paire');
    const printButton = fixture.debugElement.query(By.css('.fee-receipt button'));
    const print = spyOn(component, 'downloadTournamentPdf');
    expect(printButton.nativeElement.getAttribute('aria-label')).toBe('Télécharger la feuille de pointage en PDF');
    expect(printButton.nativeElement.querySelector('.bi-printer-fill')).not.toBeNull();
    printButton.nativeElement.click();
    expect(print).toHaveBeenCalledTimes(1);
    const printTooltip = printButton.injector.get(NgbTooltip);
    expect(printTooltip.placement).toBe('top');
    printTooltip.animation = false;
    printButton.nativeElement.dispatchEvent(new Event('mouseenter'));
    fixture.detectChanges();
    expect(document.body.querySelector('.tooltip-inner')?.textContent).toContain('feuille de pointage en PDF');
    printButton.nativeElement.dispatchEvent(new Event('mouseleave'));
    fixture.detectChanges();

    component.cashierView = true;
    component.operationalMode = 'cashier';
    feesService.paymentPreference = 'euro';
    game.gamers[1].validated = false;
    fixture.nativeElement.style.width = '327px';
    fixture.detectChanges();
    const cashierCards: HTMLElement[] = Array.from(fixture.nativeElement.querySelectorAll('.fees-cashier-player'));
    expect(cashierCards.length).toBe(2);
    expect(fixture.nativeElement.querySelector('.fees-cashier-pending .card-header')).toBeNull();
    const firstBounds = cashierCards[0].getBoundingClientRect();
    const secondBounds = cashierCards[1].getBoundingClientRect();
    expect(secondBounds.top).toBeCloseTo(firstBounds.top, 0);
    expect(secondBounds.left).toBeGreaterThanOrEqual(firstBounds.right);
    expect(firstBounds.width).toBeGreaterThan(135);
    fixture.nativeElement.style.width = '200px';
    expect(cashierCards[1].getBoundingClientRect().top).toBeGreaterThan(cashierCards[0].getBoundingClientRect().top);
    fixture.nativeElement.style.width = '360px';
    fixture.detectChanges();
    const cashierButtons = fixture.debugElement.queryAll(By.css('.fees-footer-actions button'));
    expect(cashierButtons.map(button => button.nativeElement.textContent.trim()))
      .toEqual(['Paires', 'FFBclubnet']);
    fixture.nativeElement.querySelector('.fee-receipt button').click();
    expect(print).toHaveBeenCalledTimes(2);
    expect(footerActions.querySelectorAll('i').length).toBe(0);
    const buttonBounds = cashierButtons.map(button => button.nativeElement.getBoundingClientRect() as DOMRect);
    expect(Math.max(...buttonBounds.map(bounds => bounds.top)) - Math.min(...buttonBounds.map(bounds => bounds.top))).toBeLessThan(2);
    expect(buttonBounds.every(bounds => bounds.height < 40)).toBeTrue();
    for (const [index, text] of [
      [0, 'Ajouter, remplacer ou retirer'],
      [1, 'fichiers CSV pour FFBclubnet'],
    ] as const) {
      const tooltip = cashierButtons[index].injector.get(NgbTooltip);
      expect(tooltip.placement).toBe('top');
      tooltip.animation = false;
      cashierButtons[index].nativeElement.dispatchEvent(new Event('mouseenter'));
      fixture.detectChanges();
      expect(document.body.querySelector('.tooltip-inner')?.textContent).toContain(text);
      cashierButtons[index].nativeElement.dispatchEvent(new Event('mouseleave'));
      fixture.detectChanges();
    }
    const closeButton = fixture.nativeElement.querySelector('.fees-collector-header .fee-cashier-close') as HTMLButtonElement;
    expect(closeButton.getAttribute('aria-label')).toBe("Fermer l'encart tournoi");
    const clearSession = spyOn(component, 'clear_session');
    component.pairChangePending = true;
    fixture.detectChanges();
    expect(closeButton.disabled).toBeTrue();
    closeButton.click();
    expect(clearSession).not.toHaveBeenCalled();
    component.pairChangePending = false;
    fixture.detectChanges();
    closeButton.click();
    expect(clearSession).toHaveBeenCalledOnceWith();
    const selectedTournament = component.selected_tournament;
    component.selected_tournament = null;
    component.game = null!;
    const panelClosed = spyOn(component.cashierPanelClosed, 'emit');
    component.showAllTournaments = true;
    fixture.nativeElement.style.width = '260px';
    fixture.detectChanges();
    const pickerClose = fixture.nativeElement.querySelector('.fee-cashier-close') as HTMLButtonElement;
    expect(pickerClose).not.toBeNull();
    const closeBounds = pickerClose.getBoundingClientRect();
    const pickerButtons: HTMLElement[] = Array.from(fixture.nativeElement.querySelectorAll('.fees-tournament-picker button'));
    expect(pickerButtons.every(button => {
      const bounds = button.getBoundingClientRect();
      return bounds.right <= closeBounds.left || bounds.top >= closeBounds.bottom;
    })).toBeTrue();
    pickerClose.click();
    expect(panelClosed).toHaveBeenCalledTimes(1);
    component.selected_tournament = selectedTournament;
    component.game = game;
    component.cashierView = true;
    component.operationalMode = 'classic';
    feesService.paymentPreference = 'card';
    game.gamers[1].validated = true;
    fixture.nativeElement.style.width = '';
    fixture.detectChanges();
    fixture.nativeElement.querySelector('.fees-footer-actions button').click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.fees-collector-root').classList).toContain('fees-collector-pairs-open');
    expect(fixture.nativeElement.querySelector('[aria-labelledby="pairsModalTitle"]').classList).toContain('fees-pairs-modal');
    expect(fixture.nativeElement.querySelector('#pairsModalTitle').textContent).toContain('(1)');
    expect(fixture.nativeElement.querySelector('.fee-pairs-header-action button').textContent).toContain('Ajouter une paire');
    expect(fixture.nativeElement.textContent).not.toContain('Les inscriptions FFB restent inchangées');
    expect(fixture.nativeElement.querySelectorAll('.fee-pair-row').length).toBe(1);
    const pairRow = fixture.nativeElement.querySelector('.fee-pair-row') as HTMLElement;
    expect(pairRow.querySelector('.fee-pair-number')?.textContent?.trim()).toBe('1');
    expect(getComputedStyle(pairRow).borderTopWidth).toBe('0px');
    const pairControls = Array.from(pairRow.querySelectorAll('button'));
    expect(pairControls.length).toBe(3);
    expect(pairControls.every(button => button.getBoundingClientRect().height < 28)).toBeTrue();
    expect(pairControls[1].disabled).toBeFalse();
    expect(pairControls[2].getAttribute('aria-label')).toBe('Supprimer la paire 1');
    expect(pairControls[2].disabled).toBeFalse();
    const controlCenters = pairControls.map(button => {
      const bounds = button.getBoundingClientRect();
      return bounds.top + bounds.height / 2;
    });
    expect(Math.max(...controlCenters) - Math.min(...controlCenters)).toBeLessThan(2);
    const replacement: ClubMember = {
      id: 3, license_number: '00000003', firstName: 'Paul', lastName: 'MARTIN',
      gender: 'M', birthdate: '', licence: true, season: { id: 1, category: 'senior' },
      mainRegistration: { free: false },
      club: { id: 1, ffbCode: '', name: '', label: '', type: '',
        committee: { id: 1, label: '', zone: { id: 1, label: '' } } },
    };
    gamer.validated = true;
    gamer.in_euro = true;
    fixture.detectChanges();
    fixture.nativeElement.querySelector('[aria-label="Remplacer Jean DUPONT"]').click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain('Jean DUPONT');
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).not.toContain('Anne');
    component.showPairList();
    game.gamers[1].in_euro = true;
    game.gamers[1].enabled = true;
    fixture.detectChanges();
    fixture.nativeElement.querySelector('[aria-label="Supprimer la paire 1"]').click();
    fixture.detectChanges();
    const refundAlerts = Array.from(fixture.nativeElement.querySelectorAll('[role="alert"]')) as HTMLElement[];
    expect(refundAlerts.some(alert => alert.textContent?.includes('Jean DUPONT') && alert.textContent?.includes('Anne'))).toBeTrue();
    await component.confirmPairChange();
    const warning = TestBed.inject(ToastService).showWarning as jasmine.Spy;
    expect(warning).toHaveBeenCalledWith('Espèces à restituer', jasmine.stringMatching(/Jean DUPONT.*Anne/), true);
    feesService.removePair.calls.reset();
    gamer.validated = false;
    gamer.in_euro = false;
    game.gamers[1].in_euro = false;
    game.gamers[1].enabled = false;
    fixture.detectChanges();
    const replaceButton = fixture.nativeElement.querySelector('[aria-label="Remplacer Jean DUPONT"]') as HTMLButtonElement;
    replaceButton.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[aria-label="Remplacer Jean DUPONT"]')).toBe(replaceButton);
    replaceButton.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-input-player[listeId="replacement_player"]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('#player1')).toBeNull();
    component.replacementPlayer = replacement;
    await component.confirmPairChange();
    expect(feesService.replacePlayer).toHaveBeenCalledOnceWith(jasmine.objectContaining({ license: gamer.license }), replacement, rosterSignature(game.gamers));
    component.beginAddPair();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('app-input-player').length).toBe(2);
    await component.confirmPairChange();
    expect(feesService.addPair).not.toHaveBeenCalled();
    component.new_pair_player1 = replacement;
    component.new_pair_player2 = { ...replacement, id: 4, license_number: '00000004' };
    await component.confirmPairChange();
    expect(feesService.addPair).toHaveBeenCalledOnceWith(component.new_pair_player1 ?? replacement,
      jasmine.objectContaining({ id: 4 }), rosterSignature(game.gamers));
    game.gamers[1].validated = false;
    component.beginRemovePair(component.pairs[0]);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.alert-warning').textContent).toContain('Anne');
    await component.confirmPairChange();
    expect(feesService.removePair).toHaveBeenCalledOnceWith(jasmine.objectContaining({ id: 'legacy-0' }), rosterSignature(game.gamers));
    component.closePairsModal();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[aria-labelledby="pairsModalTitle"]')).toBeNull();
    component.cashierView = false;
    component.cancelQuickSale();
    gamer.game_credits = 0;
    gamer.validated = false;
    gamer.photo_url$ = of('data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"></svg>');
    component.operationalMode = 'cashier';
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-shop')).toBeNull();
    expect(fixture.nativeElement.querySelector('app-fees-nfc-control')).toBeNull();
    expect(fixture.nativeElement.querySelector('.fees-gamers-grid')).toBeNull();
    expect(fixture.nativeElement.querySelectorAll('.fees-cashier-player').length).toBe(2);
    expect(fixture.nativeElement.querySelector('.fee-operator-presence')).toBeNull();
    expect(fixture.nativeElement.querySelector('.fees-cashier-guidance')).toBeNull();
    expect(fixture.nativeElement.querySelector('.fees-cashier-workspace').firstElementChild.classList.contains('fees-cashier-pending')).toBeTrue();
    expect(fixture.nativeElement.querySelectorAll('.fees-cashier-player .fee-player-card').length).toBe(2);
    expect(fixture.nativeElement.querySelector('.fees-cashier-player .fee-avatar img')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.fees-cashier-player .quick-sale-btn')).toBeNull();
    expect(fixture.nativeElement.querySelector('.fees-cashier-player .fee-options-button')).toBeNull();
    expect(fixture.nativeElement.querySelector('.fees-cashier-player button').textContent.trim()).toBe('3€');
    const cashPanel = fixture.nativeElement.querySelector('.fees-cashier-pending') as HTMLElement;
    const cashCard = cashPanel.querySelector('.fee-player-card') as HTMLElement;
    cashPanel.style.width = '600px';
    const widePanelCardWidth = cashCard.getBoundingClientRect().width;
    cashPanel.style.width = '400px';
    expect(cashCard.getBoundingClientRect().width).toBeCloseTo(widePanelCardWidth, 0);
    expect(widePanelCardWidth).toBeGreaterThan(150);
    expect(widePanelCardWidth).toBeLessThan(180);
    cashPanel.style.width = '';
    expect(fixture.nativeElement.querySelector('.fees-cashier-pending input')).toBeNull();
    expect(fixture.nativeElement.querySelector('.fees-cashier-pending small')).toBeNull();
    modal.open.and.returnValue({ componentInstance: {}, result: Promise.resolve(true) });
    fixture.nativeElement.querySelectorAll('.fees-cashier-player')[1].querySelector('button').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(feesService.collectGamerCash).toHaveBeenCalledOnceWith(game.gamers[1]);
    expect(fixture.nativeElement.querySelectorAll('.fees-cashier-player').length).toBe(1);
    checkStatus.calls.reset();
    checkStatus.and.stub();
    sharedManualCheckIns.next(1);
    expect(checkStatus).not.toHaveBeenCalled();
    component.operationalMode = 'classic';
    sharedManualCheckIns.next(1);
    expect(checkStatus).not.toHaveBeenCalled();
    sharedManualCheckIns.next(2);
    expect(checkStatus).not.toHaveBeenCalled();
    fixture.destroy();
    localStorage.removeItem('fees-collector.station-role');
  });

  it('only lists unpointed guests and members below the required card-credit threshold in cashier mode', () => {
    const member: Gamer = {
      license: '00000001', firstname: 'Jean', lastname: 'DUPONT', is_member: true,
      game_credits: 0, debt: 0, credit: 0, index: 0, in_euro: false, price: 3,
      validated: false, enabled: true, photo_url$: null, member_id: '1', my_birthday: null,
    };
    const oneCredit = { ...member, license: '00000002', game_credits: 1 };
    const twoCredits = { ...member, license: '00000003', game_credits: 2 };
    const guest = { ...member, license: '00000004', is_member: false, firstname: 'Paul', game_credits: 5 };
    const pointed = { ...member, license: '00000005', validated: true };
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    Object.assign(component, {
      game: { gamers: [member, oneCredit, twoCredits, guest, pointed], fees_doubled: false },
      feesCollectorService: { paymentPreference: 'card' },
    });
    expect(component.cashierRemainingGamers).toEqual([member, guest]);
    component.game.fees_doubled = true;
    expect(component.cashierRemainingGamers).toEqual([member, oneCredit, guest]);
    member.game_credits = 2;
    expect(component.cashierRemainingGamers).toEqual([oneCredit, guest]);
    guest.validated = true;
    expect(component.cashierRemainingGamers).toEqual([oneCredit]);
    oneCredit.validated = true;
    expect(component.cashierRemainingGamers).toEqual([]);
  });

  it('lists every unpointed player for euro priority and allows only the funded card exception', async () => {
    const member = { license: '1', is_member: true, game_credits: 1, validated: false } as Gamer;
    const guest = { license: '2', is_member: false, game_credits: 0, validated: false } as Gamer;
    const fees = {
      paymentPreference: 'euro', playersLoading: false, rosterLocked: false,
      setGamerPayment: jasmine.createSpy().and.resolveTo(false),
    };
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    Object.assign(component, {
      cashierView: true, game: { gamers: [member, guest], fees_doubled: false },
      feesCollectorService: fees, pendingCheckIns: new Set<string>(),
    });
    expect(component.cashierRemainingGamers).toEqual([member, guest]);
    await component.setGamerPayment(guest, 'card');
    expect(fees.setGamerPayment).not.toHaveBeenCalled();
    await component.setGamerPayment(member, 'card');
    expect(fees.setGamerPayment).toHaveBeenCalledOnceWith(member, 'card', 'manual');
    fees.setGamerPayment.calls.reset();
    fees.paymentPreference = 'card';
    await component.setGamerPayment(member, 'card');
    expect(fees.setGamerPayment).not.toHaveBeenCalled();
    component.cashierView = false;
    await component.setGamerPayment(member, 'euro');
    expect(fees.setGamerPayment).not.toHaveBeenCalled();
    fees.paymentPreference = 'euro';
    component.remoteCashier = true;
    await component.setGamerPayment(guest, 'euro');
    expect(fees.setGamerPayment).not.toHaveBeenCalled();
  });

  it('only confirms successful manual payments and replaces the previous confirmation for 2.5 seconds', fakeAsync(() => {
    const gamer = { license: '1', firstname: 'Jean', lastname: 'TEST' } as Gamer;
    const other = { ...gamer, license: '2', firstname: 'Anne' };
    const fees = jasmine.createSpyObj('FeesCollectorService', ['setGamerPayment', 'cancelGamerCheckIn']);
    fees.setGamerPayment.and.resolveTo(true);
    fees.cancelGamerCheckIn.and.resolveTo(true);
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    Object.assign(component, {
      feesCollectorService: fees, pendingCheckIns: new Set<string>(), operationalMode: 'classic',
      selected_tournament: { id: 1 }, game: { tournament: { id: 1 } }, manualConfirmationGeneration: 0,
    });
    spyOn(component, 'check_status');
    for (const mode of ['card', 'euro', 'none'] as const) {
      void component.setGamerPayment(gamer, mode);
      flushMicrotasks();
      expect(fees.setGamerPayment).toHaveBeenCalledWith(gamer, mode, 'manual');
      expect(component.manualCheckInConfirmation?.gamer).toBe(gamer);
    }
    tick(2000);
    void component.setGamerPayment(other, 'euro');
    flushMicrotasks();
    expect(component.manualCheckInConfirmation?.gamer).toBe(other);
    tick(1000);
    expect(component.manualCheckInConfirmation?.gamer).toBe(other);
    tick(1500);
    expect(component.manualCheckInConfirmation).toBeNull();
    fees.setGamerPayment.and.resolveTo(true);
    void component.setGamerPayment(gamer, 'card');
    flushMicrotasks();
    let resolveOther!: (saved: boolean) => void;
    fees.setGamerPayment.and.returnValue(new Promise<boolean>(resolve => { resolveOther = resolve; }));
    void component.setGamerPayment(other, 'euro');
    void component.cancelCheckIn(gamer);
    flushMicrotasks();
    expect(component.manualCheckInConfirmation).toBeNull();
    resolveOther(true);
    flushMicrotasks();
    expect(component.manualCheckInConfirmation?.gamer).toBe(other);
    tick(2500);
    fees.setGamerPayment.and.resolveTo(false);
    void component.setGamerPayment(gamer, 'card');
    flushMicrotasks();
    expect(component.manualCheckInConfirmation).toBeNull();
    void component.cancelCheckIn(gamer);
    flushMicrotasks();
    expect(component.manualCheckInConfirmation).toBeNull();
    component.operationalMode = 'classic';
    fees.setGamerPayment.and.resolveTo(true);
    void component.setGamerPayment(gamer, 'card');
    flushMicrotasks();
    expect(component.manualCheckInConfirmation?.gamer).toBe(gamer);
    tick(2499);
    expect(component.manualCheckInConfirmation?.gamer).toBe(gamer);
    tick(1);
    expect(component.manualCheckInConfirmation).toBeNull();
  }));

  it('does not show a late manual confirmation after the session changes, even for the same tournament', fakeAsync(() => {
    const gamer = { license: '1' } as Gamer;
    let resolvePayment!: (saved: boolean) => void;
    const fees = {
      setGamerPayment: () => new Promise<boolean>(resolve => { resolvePayment = resolve; }),
      clear_tournament: () => {},
    };
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    Object.assign(component, {
      feesCollectorService: fees, pendingCheckIns: new Set<string>(), operationalMode: 'classic',
      selected_tournament: { id: 1 }, game: { tournament: { id: 1 } }, manualConfirmationGeneration: 0,
      quickSaleSaving: false,
    });
    spyOn(component, 'cancelQuickSale');
    spyOn(component, 'check_status');
    void component.setGamerPayment(gamer, 'card');
    component.clear_session();
    Object.assign(component, { selected_tournament: { id: 1 }, game: { tournament: { id: 1 } } });
    resolvePayment(true);
    flushMicrotasks();
    expect(component.manualCheckInConfirmation).toBeNull();
    expect(component.check_status).not.toHaveBeenCalled();
  }));

  it('blocks further advances and warns after an unconfirmed outcome', async () => {
    const member = { id: 'advance-test', firstname: 'Jean', lastname: 'TEST', license_number: '00000001' } as Member;
    const gamer = { license: member.license_number, debt: 0, credit: 0 } as Gamer;
    const key = `fees-card-advance:${member.id}`;
    localStorage.removeItem(key);
    let rejectAdvance!: (error: Error) => void;
    const fees = jasmine.createSpyObj('FeesCollectorService', ['create_game_card_cart_sale']);
    const toast = jasmine.createSpyObj('ToastService', ['showError', 'showWarning']);
    fees.create_game_card_cart_sale.and.returnValue(new Promise<void>((_resolve, reject) => rejectAdvance = reject));
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    Object.assign(component, {
      membersService: { getMemberbyLicense: () => member },
      feesCollectorService: fees,
      toastService: toast,
      quickSaleModalOpen: false, quickSaleSaving: false, quickSaleUncertain: false, quickSaleSuccess: false,
      operationalMode: 'classic',
      CARD_PRICE: 30,
      ...quickSaleDependencies(),
    });
    try {
      component.quickSale(gamer);
      await Promise.resolve();
      expect(component.quickSaleForm?.titulaire).toBe(member);
      expect(component.quickSaleForm?.cartePartagee).toBeNull();
      component.quickSaleForm!.mode = PaymentMode.CREDIT;
      await component.confirmQuickSale();
      expect(fees.create_game_card_cart_sale).not.toHaveBeenCalled();
      expect(localStorage.getItem(key)).toBeNull();
      component.quickSaleForm!.cartePartagee = false;
      component.quickSaleForm!.mode = null;
      await component.confirmQuickSale();
      expect(fees.create_game_card_cart_sale).not.toHaveBeenCalled();
      component.quickSaleForm!.mode = PaymentMode.CREDIT;
      const pending = component.confirmQuickSale();
      await Promise.resolve();
      expect(localStorage.getItem(key)).toBe('pending');
      await component.confirmQuickSale();
      expect(fees.create_game_card_cart_sale).toHaveBeenCalledOnceWith([member], jasmine.any(CartService));
      component.cancelQuickSale();
      expect(component.quickSaleModalOpen).toBeTrue();
      rejectAdvance(new Error('Écriture enregistrée, carte non confirmée'));
      await pending;
      expect(component.quickSaleUncertain).toBeTrue();
      component.cancelQuickSale();
      component.quickSale(gamer);
      expect(component.quickSaleUncertain).toBeTrue();
      await component.confirmQuickSale();
      expect(fees.create_game_card_cart_sale).toHaveBeenCalledTimes(1);
      expect(localStorage.getItem(key)).toBe('pending');
      expect(toast.showWarning).toHaveBeenCalled();
    } finally {
      localStorage.removeItem(key);
    }
  });

  it('closes the quick sale after the card is created and its safety marker is cleared', async () => {
    const member = { id: 'advance-success', firstname: 'Jean', lastname: 'TEST', license_number: '00000001' } as Member;
    const key = `fees-card-advance:${member.id}`;
    localStorage.removeItem(key);
    const fees = jasmine.createSpyObj('FeesCollectorService', ['create_game_card_cart_sale']);
    const toast = jasmine.createSpyObj('ToastService', ['showError', 'showSuccess']);
    fees.create_game_card_cart_sale.and.resolveTo();
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    Object.assign(component, {
      membersService: { getMemberbyLicense: () => member },
      feesCollectorService: fees,
      toastService: toast,
      quickSaleModalOpen: false, quickSaleSaving: false, quickSaleUncertain: false, quickSaleSuccess: false,
      operationalMode: 'classic',
      CARD_PRICE: 30,
      ...quickSaleDependencies(),
    });
    try {
      component.quickSale({ license: member.license_number, debt: 0, credit: 0 } as Gamer);
      await Promise.resolve();
      component.quickSaleForm!.cartePartagee = false;
      component.quickSaleForm!.mode = PaymentMode.CASH;
      component.quickSaleForm!.accepted = true;
      await component.confirmQuickSale();
      expect(component.quickSaleModalOpen).toBeFalse();
      expect(component.quickSaleForm).toBeNull();
      expect(toast.showSuccess).toHaveBeenCalled();
      expect(localStorage.getItem(key)).toBeNull();
      expect(fees.create_game_card_cart_sale).toHaveBeenCalledOnceWith([member], jasmine.any(CartService));
    } finally {
      localStorage.removeItem(key);
    }
  });

  it('uses the same quick sale in NFC mode while leaving pointage active', async () => {
    const member = { id: 'nfc-sale', firstname: 'Jean', lastname: 'TEST', license_number: '00000001' } as Member;
    const key = `fees-card-advance:${member.id}`;
    localStorage.removeItem(key);
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    const toast = jasmine.createSpyObj('ToastService', ['showError', 'showSuccess']);
    const fees = jasmine.createSpyObj('FeesCollectorService', ['create_game_card_cart_sale']);
    fees.create_game_card_cart_sale.and.resolveTo();
    Object.assign(component, {
      operationalMode: 'nfc', quickSaleSaving: false, quickSaleModalOpen: false,
      toastService: toast, feesCollectorService: fees, members: [member],
      membersService: { getMemberbyLicense: () => member }, CARD_PRICE: 30,
      ...quickSaleDependencies(),
    });
    try {
      component.quickSale({ license: member.license_number } as Gamer);
      await Promise.resolve();
      component.quickSaleForm!.cartePartagee = false;
      component.quickSaleForm!.mode = PaymentMode.CREDIT;
      await component.confirmQuickSale();
      expect(fees.create_game_card_cart_sale).toHaveBeenCalledOnceWith([member], jasmine.any(CartService));
      expect(localStorage.getItem(key)).toBeNull();
      expect(component.quickSaleModalOpen).toBeFalse();
    } finally {
      localStorage.removeItem(key);
    }
  });

  it('keeps a paid sale pending until the PlayBook is visible', async () => {
      const member = { id: 'tpe-sale', firstname: 'Jean', lastname: 'TEST', license_number: '00000001' } as Member;
      const key = `fees-card-advance:${member.id}`;
      localStorage.removeItem(key);
      const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
      const fees = jasmine.createSpyObj('FeesCollectorService', ['refreshCardSale']);
      fees.refreshCardSale.and.resolveTo(false);
      const cardSale = jasmine.createSpyObj('CardSaleService', ['start']);
      let callbacks!: { onSuccess: (entryId: string) => void };
      cardSale.start.and.callFake(async (_cart: unknown, _buyer: unknown, _session: unknown, handlers: typeof callbacks) => {
        callbacks = handlers;
      });
      Object.assign(component, {
        operationalMode: 'nfc', quickSaleSaving: false, quickSaleModalOpen: false,
        quickSaleTpeInProgress: false, quickSalePaidEntryId: null, quickSaleTpeEnabled: true,
        tpePaymentActive: true, tpeReaderConnected: true, minimumCbAmount: 0,
        stripeTerminal: { sharedRequest$: new BehaviorSubject(null) },
        toastService: jasmine.createSpyObj('ToastService', ['showError', 'showWarning', 'showSuccess']),
        feesCollectorService: fees, cardSale, systemDataService: { get_season: () => '2026/2027' },
        membersService: { getMemberbyLicense: () => member }, CARD_PRICE: 30,
        ...quickSaleDependencies(),
      });
      try {
        component.quickSale({ license: member.license_number } as Gamer);
        await Promise.resolve();
        component.quickSaleForm!.cartePartagee = false;
        component.quickSaleForm!.mode = PaymentMode.CARD;
        await component.confirmQuickSale();
        expect(component.quickSaleTpeInProgress).toBeTrue();
        expect(component.quickSaleSaving).toBeTrue();
        callbacks.onSuccess('entry');
        await Promise.resolve();
        await Promise.resolve();
        expect(component.quickSalePaidEntryId).toBe('entry');
        expect(component.quickSaleError).toContain('en cours de création');
        expect(localStorage.getItem(key)).toBe('pending');
        fees.refreshCardSale.and.resolveTo(true);
        await component.refreshPaidQuickSale();
        expect(component.quickSaleSuccess).toBeTrue();
        expect(localStorage.getItem(key)).toBeNull();
      } finally {
        localStorage.removeItem(key);
      }
  });

  it('recovers a confirmed TPE sale after reopening the pointage', async () => {
    const member = { id: 'recover-tpe', firstname: 'Jean', lastname: 'TEST', license_number: '00000001' } as Member;
    const key = `fees-card-advance:${member.id}`;
    localStorage.setItem(key, JSON.stringify({ reservationId: 'reservation' }));
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    const refreshCardSale = jasmine.createSpy().and.resolveTo(true);
    Object.assign(component, {
      changingOperationalMode: false, quickSaleSaving: false, quickSaleModalOpen: false,
      quickSalePaidEntryId: null,
      membersService: { getMemberbyLicense: () => member },
      toastService: jasmine.createSpyObj('ToastService', ['showWarning', 'showSuccess', 'showError']),
      feesCollectorService: { refreshCardSale },
      stripeTerminal: { getSharedTpeResult: jasmine.createSpy().and.resolveTo({
        reservationId: 'reservation', status: 'success', paymentIntentId: 'pi_1', bookEntryId: 'entry', buyerMemberId: member.id,
      }) },
    });
    try {
      component.quickSale({ license: member.license_number } as Gamer);
      expect(component.quickSaleUncertain).toBeTrue();
      expect(component.quickSaleReservationId).toBe('reservation');
      await component.recoverQuickSale();
      expect(refreshCardSale).toHaveBeenCalledOnceWith('entry');
      expect(component.quickSaleSuccess).toBeTrue();
      expect(localStorage.getItem(key)).toBeNull();
    } finally {
      localStorage.removeItem(key);
    }
  });

  it('keeps the sale panel open when the safety marker cannot be cleared', async () => {
    const member = { id: 'sale-marker-test', license_number: '00000001' } as Member;
    const key = `fees-card-advance:${member.id}`;
    localStorage.removeItem(key);
    const fees = jasmine.createSpyObj('FeesCollectorService', ['create_game_card_cart_sale']);
    fees.create_game_card_cart_sale.and.resolveTo();
    const toast = jasmine.createSpyObj('ToastService', ['showWarning', 'showSuccess']);
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    Object.assign(component, {
      operationalMode: 'classic', quickSaleModalOpen: true, quickSaleSaving: false,
      quickSaleUncertain: false, quickSaleSuccess: false, quickSaleGamer: { license: member.license_number },
      CARD_PRICE: 30, quickSaleForm: { titulaire: member, cartePartagee: false, coTitulaire: null,
        accepted: false, mode: PaymentMode.CASH, bank: '', chequeNo: '', takeDebt: true, takeAsset: true },
      feesCollectorService: fees, toastService: toast,
      quickSaleBalanceReady: true, quickSaleDebt: 0, quickSaleAsset: 0, ...quickSaleDependencies(),
    });
    const remove = spyOn(localStorage, 'removeItem').and.throwError('Storage unavailable');
    try {
      await component.confirmQuickSale();
      expect(component.quickSaleModalOpen).toBeTrue();
      expect(component.quickSaleUncertain).toBeTrue();
      expect(component.quickSaleError).toContain('Vente confirmée');
      expect(toast.showWarning).toHaveBeenCalled();
      expect(toast.showSuccess).not.toHaveBeenCalled();
    } finally {
      remove.and.callThrough();
      localStorage.removeItem(key);
    }
  });

  it('requires cheque details and forwards them for a classic sale', async () => {
    const member = { id: 'cheque-test', firstname: 'Jean', lastname: 'TEST', license_number: '00000001' } as Member;
    const fees = jasmine.createSpyObj('FeesCollectorService', ['create_game_card_cart_sale']);
    fees.create_game_card_cart_sale.and.resolveTo();
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    Object.assign(component, {
      operationalMode: 'classic', quickSaleSaving: false, quickSaleUncertain: false, quickSaleSuccess: false,
      quickSaleGamer: { license: member.license_number }, CARD_PRICE: 30,
      quickSaleForm: { titulaire: member, cartePartagee: false, coTitulaire: null, accepted: false,
        mode: PaymentMode.CHEQUE, bank: '', chequeNo: '', takeDebt: true, takeAsset: true },
      feesCollectorService: fees,
      toastService: jasmine.createSpyObj('ToastService', ['showSuccess']),
      quickSaleBalanceReady: true, quickSaleDebt: 0, quickSaleAsset: 0, ...quickSaleDependencies(),
    });
    const key = `fees-card-advance:${member.id}`;
    localStorage.removeItem(key);
    try {
      await component.confirmQuickSale();
      expect(fees.create_game_card_cart_sale).not.toHaveBeenCalled();
      component.quickSaleForm!.bank = 'BANK';
      component.quickSaleForm!.chequeNo = ' 123 ';
      await component.confirmQuickSale();
      expect(fees.create_game_card_cart_sale).toHaveBeenCalledOnceWith([member], jasmine.any(CartService));
      expect((component as any).quickSaleCart.payment.cheque_no).toBe('123');
      expect((component as any).quickSaleCart.payment.bank).toBe('BANK');
    } finally {
      localStorage.removeItem(key);
    }
  });

  it('updates the displayed balance and requires confirmation again when it changes', async () => {
    const member = { id: 'balance-test', firstname: 'Jean', lastname: 'TEST', license_number: '00000001' } as Member;
    const dependencies = quickSaleDependencies(20, 10);
    dependencies.buyerContext.loadBalance.and.resolveTo({ debtAmount: 25, assetAmount: 10 });
    const fees = jasmine.createSpyObj('FeesCollectorService', ['create_game_card_cart_sale']);
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    Object.assign(component, {
      operationalMode: 'classic', quickSaleSaving: false, quickSaleUncertain: false, quickSaleSuccess: false,
      quickSaleGamer: { license: member.license_number }, CARD_PRICE: 30,
      quickSaleForm: { titulaire: member, cartePartagee: false, coTitulaire: null, accepted: false,
        mode: PaymentMode.CASH, bank: '', chequeNo: '', takeDebt: true, takeAsset: true },
      quickSaleBalanceReady: true, quickSaleDebt: 20, quickSaleAsset: 10,
      feesCollectorService: fees, toastService: jasmine.createSpyObj('ToastService', ['showError']),
      ...dependencies,
    });
    expect(component.updateQuickSaleTotal()).toBe(40);
    await component.confirmQuickSale();
    expect(fees.create_game_card_cart_sale).not.toHaveBeenCalled();
    expect(component.quickSaleTotalAmount).toBe(45);
    expect(component.quickSaleError).toContain('solde a changé');
    component.quickSaleForm!.takeDebt = false;
    component.quickSaleForm!.takeAsset = false;
    expect(component.updateQuickSaleTotal()).toBe(30);
  });

  it('accepts a fully covered sale without requesting a payment mode', async () => {
    const member = { id: 'covered-test', firstname: 'Jean', lastname: 'TEST', license_number: '00000001' } as Member;
    const dependencies = quickSaleDependencies(0, 40);
    const fees = jasmine.createSpyObj('FeesCollectorService', ['create_game_card_cart_sale']);
    fees.create_game_card_cart_sale.and.resolveTo();
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    Object.assign(component, {
      operationalMode: 'classic', quickSaleSaving: false, quickSaleUncertain: false, quickSaleSuccess: false,
      quickSaleGamer: { license: member.license_number }, CARD_PRICE: 30,
      quickSaleForm: { titulaire: member, cartePartagee: false, coTitulaire: null, accepted: false,
        mode: null, bank: '', chequeNo: '', takeDebt: false, takeAsset: true },
      quickSaleBalanceReady: true, quickSaleDebt: 0, quickSaleAsset: 40,
      feesCollectorService: fees, toastService: jasmine.createSpyObj('ToastService', ['showSuccess']),
      ...dependencies,
    });
    const key = `fees-card-advance:${member.id}`;
    localStorage.removeItem(key);
    try {
      await component.confirmQuickSale();
      expect(fees.create_game_card_cart_sale).toHaveBeenCalledOnceWith([member], dependencies.quickSaleCart);
      expect(dependencies.quickSaleCart.payment.mode).toBe(PaymentMode.CASH);
      expect(dependencies.quickSaleCart.payment.amount).toBe(0);
    } finally {
      localStorage.removeItem(key);
    }
  });

  it('does not start a sale when the balance cannot be rechecked', async () => {
    const member = { id: 'balance-error', firstname: 'Jean', lastname: 'TEST', license_number: '00000001' } as Member;
    const dependencies = quickSaleDependencies();
    dependencies.buyerContext.loadBalance.and.rejectWith(new Error('offline'));
    const fees = jasmine.createSpyObj('FeesCollectorService', ['create_game_card_cart_sale']);
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    Object.assign(component, {
      operationalMode: 'classic', quickSaleSaving: false, quickSaleUncertain: false, quickSaleSuccess: false,
      quickSaleGamer: { license: member.license_number }, CARD_PRICE: 30,
      quickSaleForm: { titulaire: member, cartePartagee: false, coTitulaire: null, accepted: false,
        mode: PaymentMode.CASH, bank: '', chequeNo: '', takeDebt: true, takeAsset: true },
      quickSaleBalanceReady: true, quickSaleDebt: 0, quickSaleAsset: 0,
      feesCollectorService: fees, toastService: jasmine.createSpyObj('ToastService', ['showError']),
      ...dependencies,
    });
    const key = `fees-card-advance:${member.id}`;
    localStorage.removeItem(key);
    await component.confirmQuickSale();
    expect(fees.create_game_card_cart_sale).not.toHaveBeenCalled();
    expect(localStorage.getItem(key)).toBeNull();
    expect(component.quickSaleUncertain).toBeFalse();
    expect(component.quickSaleError).toContain('Aucun enregistrement');
  });

  it('persists the remote cashier switch without stopping NFC', () => {
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    Object.assign(component, {
      operationalMode: 'classic', remoteCashier: false,
      quickSaleModalOpen: false, quickSaleSaving: false, pendingCheckIns: new Set<string>(),
      selected_tournament: { id: 987, status: Game_status.RECOVERED },
    });
    const key = 'fees-collector.operational-session';
    const previous = sessionStorage.getItem(key);
    try {
      component.setRemoteCashier(true);
      expect(component.remoteCashier).toBeTrue();
      expect(JSON.parse(sessionStorage.getItem(key)!).remoteCashier).toBeTrue();
      component.quickSaleSaving = true;
      component.setRemoteCashier(false);
      expect(component.remoteCashier).toBeTrue();
    } finally {
      if (previous === null) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, previous);
    }
  });

  it('returns to manual mode and explains when another activity owns NFC', () => {
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    const toast = jasmine.createSpyObj('ToastService', ['showWarning']);
    Object.assign(component, {
      operationalMode: 'classic', selected_tournament: { id: 987 }, toastService: toast,
    });
    const previous = sessionStorage.getItem('fees-collector.operational-session');
    try {
      component.onNfcLockBusy('Lecteur NFC occupé : Tournoi.');
      expect(component.operationalMode).toBe('classic');
      expect(toast.showWarning).toHaveBeenCalledOnceWith(
        'Pointage NFC', 'Lecteur NFC occupé : Tournoi. Le pointage manuel reste disponible.', true,
      );
    } finally {
      if (previous === null) sessionStorage.removeItem('fees-collector.operational-session');
      else sessionStorage.setItem('fees-collector.operational-session', previous);
    }
  });

  it('allows leaving an open manual tournament but blocks operations in progress', () => {
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    const toast = jasmine.createSpyObj('ToastService', ['showWarning']);
    Object.assign(component, {
      operationalMode: 'classic', selected_tournament: { status: Game_status.RECOVERED },
      quickSaleSaving: false, changingOperationalMode: false, toastService: toast, pendingCheckIns: new Set<string>(),
    });
    const unload = jasmine.createSpyObj<BeforeUnloadEvent>('BeforeUnloadEvent', ['preventDefault']);
    expect(component.canLeave()).toBeTrue();
    component.warnBeforeUnload(unload);
    expect(unload.preventDefault).not.toHaveBeenCalled();
    component.quickSaleSaving = true;
    expect(component.canLeave()).toBeFalse();
    component.warnBeforeUnload(unload);
    expect(unload.preventDefault).toHaveBeenCalled();
    component.quickSaleSaving = false;
    component.quickSalePaidEntryId = 'paid-entry';
    expect(component.canLeave()).toBeFalse();
    component.quickSalePaidEntryId = null;
    component['autoSettlementInProgress'] = true;
    expect(component.canLeave()).toBeFalse();
  });

  it('confirms and stops an active NFC session before leaving', async () => {
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    const nfc = { sessionPending: true, recovering: false, busy: false, checkInState: 'ready',
      stopForModeChange: jasmine.createSpy().and.resolveTo(true) };
    const modal = { componentInstance: {}, result: Promise.resolve(false) };
    Object.assign(component, {
      pendingCheckIns: new Set<string>(), nfcControl: nfc,
      modalService: { open: jasmine.createSpy().and.returnValue(modal) },
      toastService: jasmine.createSpyObj('ToastService', ['showWarning']),
    });
    const unload = jasmine.createSpyObj<BeforeUnloadEvent>('BeforeUnloadEvent', ['preventDefault']);
    component.warnBeforeUnload(unload);
    expect(unload.preventDefault).toHaveBeenCalled();
    expect(await component.canLeave()).toBeFalse();
    expect(nfc.stopForModeChange).not.toHaveBeenCalled();
    modal.result = Promise.resolve(true);
    expect(await component.canLeave()).toBeTrue();
    expect(nfc.stopForModeChange).toHaveBeenCalledTimes(1);
    expect(modal.componentInstance).toEqual(jasmine.objectContaining({
      message: jasmine.stringMatching(/NFC sera interrompu/),
    }));
  });

  it('does not interrupt a pointage that starts while the exit confirmation is open', async () => {
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    let confirm!: (answer: boolean) => void;
    const nfc = { sessionPending: true, busy: false, checkInState: 'ready',
      stopForModeChange: jasmine.createSpy().and.resolveTo(true) };
    Object.assign(component, {
      pendingCheckIns: new Set<string>(), nfcControl: nfc,
      modalService: { open: () => ({ componentInstance: {}, result: new Promise<boolean>(resolve => confirm = resolve) }) },
      toastService: jasmine.createSpyObj('ToastService', ['showWarning']),
    });
    const leaving = component.canLeave();
    nfc.checkInState = 'checking';
    confirm(true);
    expect(await leaving).toBeFalse();
    expect(nfc.stopForModeChange).not.toHaveBeenCalled();
  });

  it('closes the pointer view, proposing resume only when check-ins exist', async () => {
    const component = Object.create(FeesCollectorComponent.prototype) as FeesCollectorComponent;
    const clearTournament = jasmine.createSpy();
    Object.assign(component, {
      operationalMode: 'classic', nfcCheckInEnabled: false,
      selected_tournament: { id: 987, status: Game_status.RECOVERED },
      game: { gamers: [{ validated: true }] }, quickSaleSaving: false, quickSalePaidEntryId: 'paid-entry',
      pendingCheckIns: new Set<string>(), toastService: jasmine.createSpyObj('ToastService', ['showWarning']),
      feesCollectorService: { clear_tournament: clearTournament },
    });
    spyOn(component, 'cancelQuickSale');
    await component.closePointerTournament();
    expect(clearTournament).not.toHaveBeenCalled();
    component.quickSalePaidEntryId = null;
    const tournament = component.selected_tournament;
    await component.closePointerTournament();
    expect(clearTournament).toHaveBeenCalledTimes(1);
    expect(component.selected_tournament).toBeNull();
    expect(component.resumeTournament).toBe(tournament);
    Object.assign(component, {
      selected_tournament: { id: 988, status: Game_status.RECOVERED },
      game: { gamers: [{ validated: false }, { validated: false }] },
    });
    await component.closePointerTournament();
    expect(clearTournament).toHaveBeenCalledTimes(2);
    expect(component.resumeTournament).toBeNull();
  });

});
