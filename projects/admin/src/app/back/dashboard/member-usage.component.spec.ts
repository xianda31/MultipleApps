import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { BarElement, CategoryScale, type Scale } from 'chart.js';
import { BaseChartDirective, provideCharts, withDefaultRegisterables } from 'ng2-charts';
import { MemberUsageComponent } from './member-usage.component';
import { MemberUsageService, summarizeMemberUsage } from '../../common/services/member-usage.service';

describe('Member usage charts', () => {
  it('shows daily totals and monthly daily averages in two bars on one scale', async () => {
    const usage = jasmine.createSpyObj<MemberUsageService>('MemberUsageService', ['getStats']);
    usage.getStats.and.resolveTo(summarizeMemberUsage([
      { memberId: 'one', date: '2026-12-03', consultations: 2 },
      { memberId: 'one', date: '2026-12-04', consultations: 1 },
      { memberId: 'two', date: '2026-12-04', consultations: 3 },
    ], new Date('2026-12-04T10:00:00Z'), [
      { date: '2026-12-03', consultations: 1 },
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
    fixture.componentInstance.chartOptions.animation = false;
    fixture.componentInstance.dailyChartOptions.animation = false;
    fixture.componentInstance.monthlyChartOptions.animation = false;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const component = fixture.componentInstance;
    expect(component.dailyChartData.labels?.slice(-2)).toEqual(['03/12', '04/12']);
    expect(component.dailyChartData.datasets[0].data.slice(-3)).toEqual([null, 1, 2]);
    expect(component.dailyChartData.datasets[1].data.slice(-2)).toEqual([2, 4]);
    expect(component.monthlyChartData.datasets[0].data.slice(-2)).toEqual([null, 1.5]);
    expect(component.monthlyChartData.datasets[1].data.slice(-2)).toEqual([null, 3]);
    expect(component.dailyChartData.datasets[2].data.slice(-2)).toEqual([1, 5]);
    expect(component.monthlyChartData.datasets[2].data.slice(-2)).toEqual([null, 3]);
    expect(component.monthlyChartData.datasets[1].label).toContain('/ jour');
    const charts = fixture.debugElement.queryAll(By.directive(BaseChartDirective))
      .map(element => element.injector.get(BaseChartDirective).chart!);
    const dailyScale = charts[0].scales['x'];
    const monthlyScale = charts[1].scales['x'];
    const isCategoryScale = (scale: Scale): scale is CategoryScale => scale instanceof CategoryScale;
    if (!isCategoryScale(dailyScale) || !isCategoryScale(monthlyScale)) {
      throw new Error('Expected category scales for daily and monthly periods.');
    }
    expect(dailyScale.ticks.length).toBe(30);
    expect(dailyScale.options.grid.display).toBeTrue();
    expect(dailyScale.options.ticks.maxTicksLimit).toBe(30);
    expect(monthlyScale.options.grid.display).toBeFalse();
    for (const chartElement of fixture.debugElement.queryAll(By.directive(BaseChartDirective))) {
      const directive = chartElement.injector.get(BaseChartDirective);
      const chart = directive.chart!;
      expect(directive.type).toBe('bar');
      expect(Object.keys(chart.scales).sort()).toEqual(['x', 'y']);
      const last = chart.data.labels!.length - 1;
      const users = chart.getDatasetMeta(0).data[last];
      const connected = chart.getDatasetMeta(1).data[last];
      const anonymous = chart.getDatasetMeta(2).data[last];
      if (!(users instanceof BarElement) || !(connected instanceof BarElement) || !(anonymous instanceof BarElement)) {
        throw new Error('Expected rendered bars for users and consultations.');
      }
      expect(users.x).not.toBe(connected.x);
      expect(connected.x).toBe(anonymous.x);
      expect(anonymous.getProps(['base'], true).base).toBeCloseTo(connected.y);
    }
    const element: HTMLElement = fixture.nativeElement;
    expect(element.querySelectorAll('canvas').length).toBe(2);
    expect(element.querySelectorAll('canvas')[1].getAttribute('aria-label')).toContain('Moyennes par jour');
    expect(element.textContent).toContain('utilisateurs distincts / jour en moyenne');
    expect(element.textContent).toContain('sessions / utilisateur / jour de présence');
    expect(element.textContent).toContain("Sur 2 jours observés, aujourd'hui inclus.");
    expect(element.textContent).toContain('La correction du comptage anonyme nécessite le déploiement du backend');
    expect(element.querySelector('table, details')).toBeNull();
    fixture.destroy();
  });
});
