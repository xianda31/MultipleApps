import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import type { ChartData, ChartOptions } from 'chart.js';
import { BaseChartDirective } from 'ng2-charts';
import { MemberUsageService, UsagePeriod } from '../../common/services/member-usage.service';

@Component({
  selector: 'app-member-usage',
  standalone: true,
  imports: [CommonModule, BaseChartDirective],
  templateUrl: './member-usage.component.html',
  styles: ['.usage-chart { position: relative; height: 300px; }'],
})
export class MemberUsageComponent implements OnInit {
  stats: Awaited<ReturnType<MemberUsageService['getStats']>> | null = null;
  loading = false;
  error = '';
  dailyChartData: ChartData<'bar'> = { datasets: [] };
  monthlyChartData: ChartData<'bar'> = { datasets: [] };
  readonly chartOptions: ChartOptions<'bar'> = {
    responsive: true,
    maintainAspectRatio: false,
    scales: {
      x: { grid: { display: false }, ticks: { maxRotation: 45, maxTicksLimit: 12 } },
      y: { beginAtZero: true, ticks: { precision: 0 } },
    },
    plugins: {
      legend: { position: 'bottom' },
      tooltip: { mode: 'index', intersect: false },
    },
  };

  constructor(readonly usage: MemberUsageService) {}

  ngOnInit(): void {
    void this.refresh();
  }

  async refresh(): Promise<void> {
    this.loading = true;
    this.error = '';
    try {
      this.stats = await this.usage.getStats();
      this.dailyChartData = this.chartData(this.stats.byDay, false);
      this.monthlyChartData = this.chartData(this.stats.byMonth, true);
    } catch (error) {
      this.stats = null;
      this.error = error instanceof Error ? error.message : 'Impossible de charger la fréquentation des adhérents.';
      console.warn('[MemberUsage] Statistics loading failed:', error);
    } finally {
      this.loading = false;
    }
  }

  private chartData(periods: UsagePeriod[], monthly: boolean): ChartData<'bar'> {
    const chronological = [...periods].reverse();
    const monthFormat = new Intl.DateTimeFormat('fr-FR', { month: 'short', year: '2-digit', timeZone: 'UTC' });
    return {
      labels: chronological.map(({ period }) => monthly
        ? monthFormat.format(new Date(`${period}-01T12:00:00Z`))
        : `${period.slice(8, 10)}/${period.slice(5, 7)}`),
      datasets: [
        {
          label: 'Utilisateurs connectés distincts',
          data: chronological.map(period => period.members),
          backgroundColor: 'rgba(13, 110, 253, 0.65)',
          borderRadius: 3,
        },
        {
          label: 'Consultations connectées',
          data: chronological.map(period => period.consultations),
          backgroundColor: 'rgba(25, 135, 84, 0.65)',
          borderRadius: 3,
        },
        {
          label: 'Consultations anonymes',
          data: chronological.map(period => period.anonymousConsultations),
          backgroundColor: 'rgba(108, 117, 125, 0.65)',
          borderRadius: 3,
        },
      ],
    };
  }
}
