import { AsyncPipe, NgIf } from '@angular/common';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, RouterLink, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { BACK_ROUTE_PATHS } from '../../routes/back-route-paths';
import { CashAndChequesComponent } from './cash-and-cheques.component';

@Component({ selector: 'app-cash-box-status', standalone: true, template: '<input aria-label="cash draft">' })
class CashStubComponent {}

@Component({ selector: 'app-cheque-explorer', standalone: true, template: '<input aria-label="cheque draft">' })
class ChequeStubComponent {}

describe('CashAndChequesComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [CashAndChequesComponent],
      providers: [provideRouter([
        { path: BACK_ROUTE_PATHS.CashBoxStatus, component: CashAndChequesComponent, data: { initialTab: 'especes' } },
        { path: BACK_ROUTE_PATHS.Cheques, component: CashAndChequesComponent, data: { initialTab: 'cheques' } },
      ])],
    }).overrideComponent(CashAndChequesComponent, {
      set: { imports: [AsyncPipe, NgIf, RouterLink, CashStubComponent, ChequeStubComponent] },
    });
  });

  it('switches tabs through the URL and keeps the inactive tab state', async () => {
    const harness = await RouterTestingHarness.create(`/${BACK_ROUTE_PATHS.CashBoxStatus}`);
    const page = harness.routeNativeElement as HTMLElement;
    expect(page.querySelector('app-cash-box-status')).not.toBeNull();
    expect(page.querySelector('app-cheque-explorer')).toBeNull();

    const cashInput = page.querySelector<HTMLInputElement>('input[aria-label="cash draft"]')!;
    cashInput.value = 'draft';
    const links = page.querySelectorAll<HTMLAnchorElement>('.nav-link');
    links[1].click();
    await harness.fixture.whenStable();
    harness.detectChanges();

    expect(TestBed.inject(Router).url).toContain('tab=cheques');
    expect(links[1].getAttribute('aria-current')).toBe('page');
    expect(cashInput.closest('div')!.hidden).toBeTrue();
    expect(page.querySelector('app-cheque-explorer')).not.toBeNull();

    links[0].click();
    await harness.fixture.whenStable();
    harness.detectChanges();
    expect(cashInput.closest('div')!.hidden).toBeFalse();
    expect(cashInput.value).toBe('draft');
    expect(page.querySelector('app-cheque-explorer')!.parentElement!.hidden).toBeTrue();
  });

  it('opens the cheque tab for the existing cheque URL and honors an explicit tab', async () => {
    const harness = await RouterTestingHarness.create(`/${BACK_ROUTE_PATHS.Cheques}`);
    const page = harness.routeNativeElement as HTMLElement;
    expect(page.querySelector('app-cheque-explorer')).not.toBeNull();
    expect(page.querySelector('app-cash-box-status')).toBeNull();

    await harness.navigateByUrl(`/${BACK_ROUTE_PATHS.Cheques}?tab=especes`);
    expect(page.querySelector('app-cash-box-status')).not.toBeNull();
    expect(page.querySelector('app-cheque-explorer')!.parentElement!.hidden).toBeTrue();
  });
});
