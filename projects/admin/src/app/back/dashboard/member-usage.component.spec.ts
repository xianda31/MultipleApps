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
    expect(component.monthlyChartData.datasets[1].data.at(-1)).toBe(6);
    expect(component.dailyChartData.datasets[2].data.slice(-2)).toEqual([null, 5]);
    expect(component.monthlyChartData.datasets[2].data.slice(-2)).toEqual([null, 5]);
    const element: HTMLElement = fixture.nativeElement;
    expect(element.querySelectorAll('canvas').length).toBe(2);
    expect(element.querySelector('table, details')).toBeNull();
    fixture.destroy();
  });
});
