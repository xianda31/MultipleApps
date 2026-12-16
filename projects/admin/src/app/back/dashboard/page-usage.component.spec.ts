import { TestBed } from '@angular/core/testing';
import { PageUsageComponent } from './page-usage.component';
import { MemberUsageService } from '../../common/services/member-usage.service';

describe('Page usage ranking', () => {
  it('ranks daily and monthly totals separately and updates the day selected in the view', async () => {
    const usage = jasmine.createSpyObj<MemberUsageService>('MemberUsageService', ['getPageStats']);
    usage.getPageStats.and.resolveTo([
      { page: '/front/accueil', date: '2026-12-03', views: 10 },
      { page: '/front/accueil', date: '2026-12-04', views: 2 },
      { page: '/front/actualites', date: '2026-12-04', views: 4 },
      { page: '/back/dashboard', date: '2026-12-04', views: 4 },
      { page: '/front/accueil', date: '2026-11-30', views: 100 },
    ]);
    await TestBed.configureTestingModule({
      imports: [PageUsageComponent], providers: [{ provide: MemberUsageService, useValue: usage }],
    }).compileComponents();
    const fixture = TestBed.createComponent(PageUsageComponent);
    const component = fixture.componentInstance;
    Object.defineProperty(component, 'today', { value: '2026-12-04' });
    component.selectedDay = '2026-12-04';
    component.selectedMonth = '2026-12';
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.dailyPages).toEqual([
      { page: '/back/dashboard', views: 4 }, { page: '/front/actualites', views: 4 }, { page: '/front/accueil', views: 2 },
    ]);
    expect(component.monthlyPages[0]).toEqual({ page: '/front/accueil', views: 12 });
    const element: HTMLElement = fixture.nativeElement;
    expect(element.querySelectorAll('table').length).toBe(2);
    const select = element.querySelector<HTMLSelectElement>('#page-usage-day')!;
    select.value = '2026-12-03';
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(component.dailyPages).toEqual([{ page: '/front/accueil', views: 10 }]);
    component.selectedMonth = '2026-11';
    fixture.detectChanges();
    expect(component.monthlyPages).toEqual([{ page: '/front/accueil', views: 100 }]);
    expect(element.textContent).toContain('Toutes visites confondues');
    fixture.destroy();
  });

  it('shows missing backend support instead of presenting it as an empty period, then recovers', async () => {
    const usage = jasmine.createSpyObj<MemberUsageService>('MemberUsageService', ['getPageStats']);
    usage.getPageStats.and.rejectWith(new Error('Le classement nécessite le déploiement du backend.'));
    spyOn(console, 'warn');
    await TestBed.configureTestingModule({
      imports: [PageUsageComponent], providers: [{ provide: MemberUsageService, useValue: usage }],
    }).compileComponents();
    const fixture = TestBed.createComponent(PageUsageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    expect(element.querySelector('[role="alert"]')?.textContent).toContain('déploiement du backend');
    expect(element.textContent).not.toContain('Aucune page mesurée');
    usage.getPageStats.and.resolveTo([]);
    await fixture.componentInstance.refresh();
    fixture.detectChanges();
    expect(element.querySelector('[role="alert"]')).toBeNull();
    expect(element.textContent).toContain('Aucune page mesurée pour ce jour');
    fixture.destroy();
  });
});
