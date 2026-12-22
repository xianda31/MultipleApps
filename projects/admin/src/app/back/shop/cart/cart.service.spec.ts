import { Member } from '../../../common/interfaces/member.interface';
import { BookEntry, CUSTOMER_ACCOUNT, FINANCIAL_ACCOUNT, TRANSACTION_ID } from '../../../common/interfaces/accounting.interface';
import { CartService } from './cart.service';
import { PaymentMode } from './cart.interface';
import { FulfillmentError } from '../../services/book.service';

describe('CartService', () => {
  for (const fulfillmentMode of ['backend', 'deferred'] as const) {
    it(`records product codes for both beneficiaries of a grouped sale (${fulfillmentMode})`, async () => {
      const books = jasmine.createSpyObj('BookService', ['create_book_entry', 'process_book_entry_actions']);
      books.create_book_entry.and.callFake(async (entry: BookEntry) => ({ ...entry, id: 'grouped-sale' }));
      books.process_book_entry_actions.and.resolveTo({ failed: 0 });
      const products = jasmine.createSpyObj('ProductService', ['getProduct']);
      products.getProduct.and.returnValue({ productCode: 'Noel26' });
      const cards = jasmine.createSpyObj('GameCardService', ['refreshCards']);
      cards.refreshCards.and.resolveTo();
      const service = new CartService(books, products, cards);
      service.setSeller(fulfillmentMode === 'backend' ? 'accueil' : 'en ligne');
      service.payment = {
        mode: fulfillmentMode === 'backend' ? PaymentMode.CASH : PaymentMode.CARD,
        amount: 30, payer_id: 'member-1', bank: '', cheque_no: '',
      };
      for (const [id, firstname] of [['member-1', 'Jean'], ['member-2', 'Anne']]) {
        const member = { id, firstname, lastname: 'TEST' } as Member;
        service.addToCart({
          product_id: 'event-product', product_account: 'PAF',
          payee: member, payee_name: `TEST ${firstname}`, paied: 15,
        });
      }

      const sale = await service.save_sale({ season: '2026/2027', date: '2026-11-26' }, undefined, fulfillmentMode);

      expect(sale.operations).toEqual([
        jasmine.objectContaining({ member: 'TEST Jean', productCodes: '#Noel26', values: { PAF: 15 } }),
        jasmine.objectContaining({ member: 'TEST Anne', productCodes: '#Noel26', values: { PAF: 15 } }),
      ]);
    });
  }

  it('does not retain an asset debit after a refreshed balance removes the available asset', () => {
    const service = new CartService(
      jasmine.createSpyObj('BookService', ['create_book_entry']),
      jasmine.createSpyObj('ProductService', ['getProduct']),
      jasmine.createSpyObj('GameCardService', ['createCard']),
    );
    service.payment = { mode: PaymentMode.CARD, amount: 30, payer_id: 'buyer', bank: '', cheque_no: '' };
    service.setDebt('TEST Jean', 30);
    service.setAsset('TEST Jean', 10);
    expect(service.getCartAmount()).toBe(20);
    expect(service.cart2Operations()[0].values[CUSTOMER_ACCOUNT.ASSET_debit]).toBe(10);

    service.setAsset('TEST Jean', 0);
    expect(service.getCartAmount()).toBe(30);
    expect(service.cart2Operations()[0].values[CUSTOMER_ACCOUNT.ASSET_debit]).toBeUndefined();
    expect(service.cart2Operations()[0].values[CUSTOMER_ACCOUNT.DEBT_credit]).toBe(30);
  });
  it('waits for both game cards before completing a two-card sale', async () => {
    const sale = {
      id: '0382e17b-70af-47a0-b380-8aa09002f313',
      season: '2026/2027',
      date: '2026-08-31',
    };
    const member = {
      id: 'member-1',
      firstname: 'Jean',
      lastname: 'ABÉLANET',
      license_number: '00000001',
    } as Member;
    const bookService = jasmine.createSpyObj('BookService', ['create_book_entry', 'process_book_entry_actions']);
    bookService.create_book_entry.and.resolveTo(sale);
    const productService = jasmine.createSpyObj('ProductService', ['getProduct']);
    productService.getProduct.and.returnValue({ productCode: '' });
    const gameCardService = jasmine.createSpyObj('GameCardService', ['createCard', 'refreshCards']);
    gameCardService.refreshCards.and.resolveTo();
    let resolveFirstCard!: () => void;
    let resolveSecondCard!: () => void;
    gameCardService.createCard.and.returnValues(
      new Promise<void>((resolve) => { resolveFirstCard = resolve; }),
      new Promise<void>((resolve) => { resolveSecondCard = resolve; }),
    );
    const service = new CartService(bookService, productService, gameCardService);
    service.setSeller('en ligne');
    service.payment = {
      mode: PaymentMode.CARD,
      amount: 60,
      payer_id: member.id,
      bank: '',
      cheque_no: '',
    };
    service.addToCart({
      product_id: 'card-product',
      product_account: 'CAR',
      payee: member,
      payee_name: 'ABÉLANET Jean',
      paied: 30,
    });
    service.addToCart({
      product_id: 'card-product',
      product_account: 'CAR',
      payee: member,
      payee_name: 'ABÉLANET Jean',
      paied: 30,
    });

    let saleCompleted = false;
    const savePromise = service.save_sale({ season: sale.season, date: sale.date }, undefined, 'frontend')
      .then(() => { saleCompleted = true; });
    await Promise.resolve();
    await Promise.resolve();

    expect(gameCardService.createCard).toHaveBeenCalledTimes(1);
    expect(saleCompleted).toBeFalse();

    resolveFirstCard();
    await Promise.resolve();
    await Promise.resolve();

    expect(gameCardService.createCard).toHaveBeenCalledTimes(2);
    expect(gameCardService.createCard.calls.allArgs()).toEqual([
      [[member], undefined, undefined, false, sale.id],
      [[member], undefined, undefined, false, sale.id],
    ]);
    expect(saleCompleted).toBeFalse();

    resolveSecondCard();
    await savePromise;

    expect(saleCompleted).toBeTrue();
  });

  it('processes a confirmed present sale through the backend', async () => {
    const sale = { id: 'book-entry-1', season: '2026/2027', date: '2026-09-16' };
    const member = {
      id: 'member-1',
      firstname: 'Jean',
      lastname: 'TEST',
      license_number: '00000001',
    } as Member;
    const bookService = jasmine.createSpyObj('BookService', ['create_book_entry', 'process_book_entry_actions']);
    bookService.create_book_entry.and.resolveTo(sale);
    bookService.process_book_entry_actions.and.resolveTo({ completed: 1, failed: 0 });
    const productService = jasmine.createSpyObj('ProductService', ['getProduct']);
    productService.getProduct.and.returnValue({ productCode: 'CAR12', fulfillmentAction: 'CREATE_PLAYBOOK' });
    const gameCardService = jasmine.createSpyObj('GameCardService', ['createCard', 'refreshCards']);
    gameCardService.refreshCards.and.resolveTo();
    const service = new CartService(bookService, productService, gameCardService);
    service.payment = { mode: PaymentMode.CASH, amount: 30, payer_id: member.id, bank: '', cheque_no: '' };
    service.addToCart({
      product_id: 'card-product',
      product_account: 'CAR',
      payee: member,
      payee_name: 'TEST Jean',
      paied: 30,
    });

    await service.save_sale({ season: sale.season, date: sale.date });

    expect(bookService.create_book_entry).toHaveBeenCalledWith(jasmine.objectContaining({
      status: 'confirmed',
      purchasedItems: [{ productId: 'card-product', beneficiaryMemberIds: ['member-1'], quantity: 1 }],
    }));
    expect(bookService.process_book_entry_actions).toHaveBeenCalledOnceWith(sale.id);
    expect(gameCardService.refreshCards).toHaveBeenCalledTimes(1);
    expect(gameCardService.createCard).not.toHaveBeenCalled();
  });

  it('records a zero-total online purchase as cash and processes its fulfillment', async () => {
    const sale = { id: 'zero-total-sale', season: '2026/2027', date: '2026-10-14' };
    const member = {
      id: 'member-1',
      firstname: 'Jean',
      lastname: 'TEST',
      license_number: '00000001',
    } as Member;
    const bookService = jasmine.createSpyObj('BookService', ['create_book_entry', 'process_book_entry_actions']);
    bookService.create_book_entry.and.resolveTo(sale);
    bookService.process_book_entry_actions.and.resolveTo({ completed: 1, failed: 0 });
    const productService = jasmine.createSpyObj('ProductService', ['getProduct']);
    productService.getProduct.and.returnValue({
      productCode: 'CAR12',
      fulfillmentAction: 'CREATE_PLAYBOOK',
    });
    const gameCardService = jasmine.createSpyObj('GameCardService', ['refreshCards']);
    gameCardService.refreshCards.and.resolveTo();
    const service = new CartService(bookService, productService, gameCardService);
    service.setSeller('en ligne');
    service.setStripeTag('stripe:obsolete');
    service.clearStripeTag();
    service.setAsset('TEST Jean', 30);
    service.payment = {
      mode: PaymentMode.CASH,
      amount: 0,
      payer_id: member.id,
      bank: '',
      cheque_no: '',
    };
    service.addToCart({
      product_id: 'card-product',
      product_account: 'CAR',
      payee: member,
      payee_name: 'TEST Jean',
      paied: 30,
    });

    expect(service.getCartAmount()).toBe(0);
    await service.save_sale({ season: sale.season, date: sale.date }, member, 'backend');

    const createdEntry = bookService.create_book_entry.calls.mostRecent().args[0];
    expect(createdEntry).toEqual(jasmine.objectContaining({
      status: 'confirmed',
      transaction_id: TRANSACTION_ID.achat_adhérent_en_espèces,
      stripeTag: undefined,
      purchasedItems: [{
        productId: 'card-product',
        beneficiaryMemberIds: ['member-1'],
        quantity: 1,
      }],
    }));
    expect(createdEntry.amounts[FINANCIAL_ACCOUNT.CASHBOX_debit]).toBe(0);
    expect(createdEntry.operations[0].values['CAR']).toBe(30);
    expect(createdEntry.operations[0].values[CUSTOMER_ACCOUNT.ASSET_debit]).toBe(30);
    expect(bookService.process_book_entry_actions).toHaveBeenCalledOnceWith(sale.id);
    expect(gameCardService.refreshCards).toHaveBeenCalledTimes(1);
  });

  it('records an announced bank transfer as a member debt until reconciliation', async () => {
    const sale = { id: 'transfer-promise', season: '2026/2027', date: '2026-09-16' };
    const member = {
      id: 'member-1', firstname: 'Jean', lastname: 'TEST', license_number: '00000001',
    } as Member;
    const beneficiary = {
      id: 'member-2', firstname: 'Marie', lastname: 'AUTRE', license_number: '00000002',
    } as Member;
    const bookService = jasmine.createSpyObj('BookService', ['create_book_entry', 'process_book_entry_actions']);
    bookService.create_book_entry.and.resolveTo(sale);
    bookService.process_book_entry_actions.and.resolveTo({ completed: 0, failed: 0 });
    const productService = jasmine.createSpyObj('ProductService', ['getProduct']);
    productService.getProduct.and.returnValue({ productCode: '' });
    const gameCardService = jasmine.createSpyObj('GameCardService', ['refreshCards']);
    gameCardService.refreshCards.and.resolveTo();
    const service = new CartService(bookService, productService, gameCardService);
    service.setBuyer('TEST Jean');
    service.payment = { mode: PaymentMode.TRANSFER, amount: 60, payer_id: member.id, bank: '', cheque_no: '' };
    service.addToCart({
      product_id: 'other-membership', product_account: 'ADH', payee: beneficiary, payee_name: 'AUTRE Marie', paied: 30,
    });
    service.addToCart({
      product_id: 'membership', product_account: 'ADH', payee: member, payee_name: 'TEST Jean', paied: 30,
    });

    await service.save_sale({ season: sale.season, date: sale.date });

    const createdEntry = bookService.create_book_entry.calls.mostRecent().args[0];
    expect(createdEntry.amounts[FINANCIAL_ACCOUNT.BANK_debit]).toBeUndefined();
    expect(createdEntry.amounts[CUSTOMER_ACCOUNT.DEBT_debit]).toBe(60);
    expect(createdEntry.operations[0].member).toBe('TEST Jean');
    expect(createdEntry.operations[1].member).toBe('AUTRE Marie');
    expect(createdEntry.operations[0].values[CUSTOMER_ACCOUNT.DEBT_debit]).toBeUndefined();
    expect(createdEntry.operations[0].values['ADH']).toBe(30);
  });

  it('empties the cart when the sale is recorded but an after-sale action fails', async () => {
    const sale = { id: 'double-payment-sale', season: '2026/2027', date: '2026-12-05' };
    const member = { id: 'member-1', firstname: 'Christian', lastname: 'RENOUX', license_number: '00000001' } as Member;
    const failure = new FulfillmentError(sale.id, ['RENOUX Christian avait déjà réglé ce repas (billetterie) : double paiement']);
    const bookService = jasmine.createSpyObj('BookService', ['create_book_entry', 'process_book_entry_actions']);
    bookService.create_book_entry.and.resolveTo(sale);
    bookService.process_book_entry_actions.and.rejectWith(failure);
    const productService = jasmine.createSpyObj('ProductService', ['getProduct']);
    productService.getProduct.and.returnValue({ fulfillmentAction: 'SETTLE_TICKETING_RESERVATION' });
    const gameCardService = jasmine.createSpyObj('GameCardService', ['refreshCards']);
    const service = new CartService(bookService, productService, gameCardService);
    service.payment = { mode: PaymentMode.CASH, amount: 15, payer_id: member.id, bank: '', cheque_no: '' };
    service.addToCart({
      product_id: 'product-noel', product_account: 'PAF', payee: member, payee_name: 'RENOUX Christian', paied: 15,
    });

    await expectAsync(service.save_sale({ season: sale.season, date: sale.date })).toBeRejectedWith(failure);

    expect(bookService.create_book_entry).toHaveBeenCalledTimes(1);
    expect(service.getCartItems().length).toBe(0);
    expect(failure.message).toContain('double paiement');
  });

  it('keeps the cart while preparing a deferred terminal sale', async () => {
    const sale = { id: 'pending-book-entry', season: '2026/2027', date: '2026-09-17' };
    const member = {
      id: 'member-1', firstname: 'Jean', lastname: 'TEST', license_number: '00000001',
    } as Member;
    const bookService = jasmine.createSpyObj('BookService', ['create_book_entry', 'process_book_entry_actions']);
    bookService.create_book_entry.and.resolveTo(sale);
    const productService = jasmine.createSpyObj('ProductService', ['getProduct']);
    productService.getProduct.and.returnValue({ fulfillmentAction: 'CREATE_PLAYBOOK' });
    const gameCardService = jasmine.createSpyObj('GameCardService', ['createCard', 'refreshCards']);
    const service = new CartService(bookService, productService, gameCardService);
    service.payment = { mode: PaymentMode.CARD, amount: 30, payer_id: member.id, bank: '', cheque_no: '' };
    service.addToCart({
      product_id: 'card-product', product_account: 'CAR', payee: member, payee_name: 'TEST Jean', paied: 30,
    });

    await service.save_sale({ season: sale.season, date: sale.date }, member, 'deferred', false);

    expect(bookService.create_book_entry).toHaveBeenCalledWith(jasmine.objectContaining({ status: 'pending' }));
    expect(service.getCartItems().length).toBe(1);
    expect(bookService.process_book_entry_actions).not.toHaveBeenCalled();
  });

  it('rejects a PlayBook sale before creating the BookEntry when a beneficiary has no license', async () => {
    const member = {
      id: 'member-1',
      firstname: 'Débutant',
      lastname: 'TEST',
      license_number: '',
    } as Member;
    const bookService = jasmine.createSpyObj('BookService', ['create_book_entry', 'process_book_entry_actions']);
    const productService = jasmine.createSpyObj('ProductService', ['getProduct']);
    productService.getProduct.and.returnValue({ productCode: 'CAR12', fulfillmentAction: 'CREATE_PLAYBOOK' });
    const gameCardService = jasmine.createSpyObj('GameCardService', ['createCard', 'refreshCards']);
    const service = new CartService(bookService, productService, gameCardService);
    service.payment = { mode: PaymentMode.CASH, amount: 30, payer_id: member.id, bank: '', cheque_no: '' };
    service.addToCart({
      product_id: 'card-product',
      product_account: 'CAR',
      payee: member,
      payee_name: 'TEST Débutant',
      paied: 30,
    });

    await expectAsync(service.save_sale({ season: '2026/2027', date: '2026-09-16' }))
      .toBeRejectedWithError(/licence manquante/);
    expect(bookService.create_book_entry).not.toHaveBeenCalled();
  });
});