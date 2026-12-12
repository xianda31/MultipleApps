import { TestBed } from '@angular/core/testing';
import { provideCharts, withDefaultRegisterables } from 'ng2-charts';
import { MemberUsageComponent } from './member-usage.component';
import { MemberUsageService, summarizeMemberUsage } from '../../common/services/member-usage.service';

describe('Member usage charts', () => {
  it('shows daily and monthly charts, preserving unmeasured gaps and monthly distinct counts', async () => {
    const usage = jasmine.createSpyObj<MemberUsageService>('MemberUsageService', ['getStats']);
    usage.getStats.and.resolveTo(summarizeMemberUsage([
      { memberId: 'one', date: '2026-12-03', consultations: 2 },
      { memberId: 'one', date: '2026-12-04', consultations: 1 },
      { memberId: 'two', date: '2026-12-04', consultations: 3 },
    ], new Date('2026-12-04T10:00:00Z'), [
      { date: '2026-12-04', consultations: 5 },
    ]));
    await TestBed.configureTestingModule({
      imports: [MemberUsageComponent],
      providers: [
        { provide: MemberUsageService, useValue: usage },
        provideCharts(withDefaultRegisterables()),
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(MemberUsageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const component = fixture.componentInstance;
    expect(component.dailyChartData.labels?.slice(-2)).toEqual(['03/12', '04/12']);
    expect(component.dailyChartData.datasets[0].data.slice(-3)).toEqual([null, 1, 2]);
    expect(component.dailyChartData.datasets[1].data.slice(-2)).toEqual([2, 4]);
    expect(component.monthlyChartData.datasets[0].data.slice(-2)).toEqual([null, 2]);
    expect(component.monthlyChartData.datasets[1].data.slice(-2)).toEqual([null, 1.5]);
    expect(component.dailyChartData.datasets[2].data.slice(-2)).toEqual([null, 5]);
    expect(component.dailyChartData.datasets[1].yAxisID).toBe('sessions');
    expect(component.dailyChartData.datasets[2].yAxisID).toBe('sessions');
    expect(component.monthlyChartData.datasets[2].data.slice(-2)).toEqual([null, 2]);
    expect(component.monthlyChartData.datasets[2].yAxisID).toBe('sessions');
    const element: HTMLElement = fixture.nativeElement;
    expect(element.querySelectorAll('canvas').length).toBe(2);
    expect(element.querySelectorAll('canvas')[1].getAttribute('aria-label')).toContain('moyenne des sessions');
    expect(element.textContent).toContain('utilisateurs distincts / jour en moyenne');
    expect(element.textContent).toContain('sessions / utilisateur / jour de présence');
    expect(element.textContent).toContain("Sur 2 jours observés, aujourd'hui inclus.");
    expect(element.textContent).toContain('La correction du comptage anonyme nécessite le déploiement du backend');
    expect(element.querySelector('table, details')).toBeNull();
    fixture.destroy();
  });
});
