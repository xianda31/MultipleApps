import { ComponentFixture, TestBed } from '@angular/core/testing';
import { environment } from '../../../../environments/environment';
import { StripeService } from '../../../front/services/stripe.service';
import { BookService } from '../../services/book.service';
import { ToastService } from '../../../common/services/toast.service';
import { SystemDataService } from '../../../common/services/system-data.service';
import { BookEntry, TRANSACTION_ID } from '../../../common/interfaces/accounting.interface';
import { StripeRefundsComponent } from './stripe-refunds.component';

describe('Stripe refunds environment', () => {
  let fixture: ComponentFixture<StripeRefundsComponent>;
  let stripeService: jasmine.SpyObj<StripeService>;
  const originalTraining = environment.portable_training;
  const originalProduction = environment.production;
  const entry: BookEntry = {
    id: 'purchase', season: '2026/2027', date: '2026-10-03',
    transaction_id: TRANSACTION_ID.achat_adhérent_par_carte, stripeTag: 'stripe:test',
    amounts: {}, operations: [],
  };

  beforeEach(async () => {
    stripeService = jasmine.createSpyObj('StripeService', ['getRefundableCharges', 'createRefund']);
    stripeService.getRefundableCharges.and.resolveTo([{
      chargeId: 'ch_test', stripeTag: entry.stripeTag, amountCents: 3000, feeCents: 100,
      netCents: 2900, createdAt: 1791014400000, chargeStatus: 'succeeded',
      payoutStatus: 'pending', refundStatus: 'not_refunded',
    }]);
    stripeService.createRefund.and.resolveTo({ refundId: 're_test' });
    const bookService = jasmine.createSpyObj<BookService>('BookService', [
      'get_book_entries', 'find_book_entry_by_stripe_tag', 'create_refund_book_entry',
    ]);
    bookService.get_book_entries.and.returnValue([entry]);
    bookService.find_book_entry_by_stripe_tag.and.returnValue(entry);
    bookService.create_refund_book_entry.and.resolveTo(entry);
    await TestBed.configureTestingModule({
      imports: [StripeRefundsComponent],
      providers: [
        { provide: StripeService, useValue: stripeService },
        { provide: BookService, useValue: bookService },
        { provide: ToastService, useValue: jasmine.createSpyObj('ToastService', ['showSuccess', 'showWarning', 'showError']) },
        { provide: SystemDataService, useValue: { get_local_season: () => '2026/2027' } },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    environment.portable_training = originalTraining;
    environment.production = originalProduction;
  });

  for (const training of [true, false]) {
    it(`uses ${training ? 'test for training' : 'live for production'} for both listing and confirmed refunds`, async () => {
      environment.portable_training = training;
      environment.production = true;
      fixture = TestBed.createComponent(StripeRefundsComponent);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(stripeService.getRefundableCharges).toHaveBeenCalledWith(jasmine.any(Object), training ? 'test' : 'live');
      expect(fixture.nativeElement.querySelector('[role="status"]') !== null).toBe(training);
      const chargeButton: HTMLButtonElement = fixture.nativeElement.querySelector('.list-group-item');
      chargeButton.click();
      fixture.detectChanges();
      const confirmButton: HTMLButtonElement = fixture.nativeElement.querySelector('.btn-success');
      confirmButton.click();
      await fixture.whenStable();
      expect(stripeService.createRefund).toHaveBeenCalledWith(jasmine.objectContaining({
        chargeId: 'ch_test', amountCents: 3000,
      }), training ? 'test' : 'live');
    });
  }
});
