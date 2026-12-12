import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import type { ChartData, ChartOptions } from 'chart.js';
import { BaseChartDirective } from 'ng2-charts';
import { MemberUsageService, MonthlyUsagePeriod, UsagePeriod } from '../../common/services/member-usage.service';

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
  dailyChartData: ChartData<'line'> = { datasets: [] };
  monthlyChartData: ChartData<'line'> = { datasets: [] };
  readonly chartOptions: ChartOptions<'line'> = {
    responsive: true,
    maintainAspectRatio: false,
    scales: {
      x: { grid: { display: false }, ticks: { maxRotation: 45, maxTicksLimit: 12 } },
      y: {
        beginAtZero: true, ticks: { precision: 0 },
        title: { display: true, text: 'Utilisateurs' },
      },
      sessions: {
        position: 'right',
        beginAtZero: true,
        ticks: { precision: 0 },
        grid: { drawOnChartArea: false },
        title: { display: true, text: 'Sessions (consultations)' },
      },
    },
    plugins: {
      legend: { position: 'bottom' },
      tooltip: { mode: 'index', intersect: false },
    },
  };
  readonly monthlyChartOptions: ChartOptions<'line'> = {
    ...this.chartOptions,
    scales: {
      x: this.chartOptions.scales?.['x'],
      y: {
        beginAtZero: true,
        title: { display: true, text: 'Utilisateurs' },
      },
      sessions: {
        position: 'right',
        beginAtZero: true,
        grid: { drawOnChartArea: false },
        title: { display: true, text: 'Sessions / utilisateur / jour de présence' },
      },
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
      this.dailyChartData = this.chartData(this.stats.byDay);
      this.monthlyChartData = this.monthlyData(this.stats.byMonth);
    } catch (error) {
      this.stats = null;
      this.error = error instanceof Error ? error.message : 'Impossible de charger la fréquentation des adhérents.';
      console.warn('[MemberUsage] Statistics loading failed:', error);
    } finally {
      this.loading = false;
    }
  }

  private chartData(periods: UsagePeriod[]): ChartData<'line'> {
    const chronological = [...periods].reverse();
    return {
      labels: chronological.map(({ period }) => `${period.slice(8, 10)}/${period.slice(5, 7)}`),
      datasets: [
        {
          label: 'Utilisateurs connectés distincts',
          data: chronological.map(period => period.members),
          ...line('13, 110, 253'),
        },
        {
          label: 'Consultations connectées',
          data: chronological.map(period => period.consultations),
          yAxisID: 'sessions',
          ...line('25, 135, 84'),
        },
        {
          label: 'Consultations anonymes',
          data: chronological.map(period => period.anonymousConsultations),
          yAxisID: 'sessions',
          ...line('108, 117, 125'),
        },
      ],
    };
  }

  private monthlyData(periods: MonthlyUsagePeriod[]): ChartData<'line'> {
    const chronological = [...periods].reverse();
    const monthFormat = new Intl.DateTimeFormat('fr-FR', { month: 'short', year: '2-digit', timeZone: 'UTC' });
    return {
      labels: chronological.map(({ period }) => monthFormat.format(new Date(`${period}-01T12:00:00Z`))),
      datasets: [
        {
          label: 'Utilisateurs connectés distincts du mois',
          data: chronological.map(period => period.members),
          ...line('13, 110, 253'),
        },
        {
          label: 'Utilisateurs connectés distincts / jour (moyenne)',
          data: chronological.map(period => period.averageDailyMembers),
          ...line('25, 135, 84'),
        },
        {
          label: 'Sessions / utilisateur / jour de présence (moyenne)',
          data: chronological.map(period => period.averageDailySessionsPerMember),
          yAxisID: 'sessions',
          ...line('255, 193, 7'),
        },
      ],
    };
  }
}

function line(rgb: string) {
  return {
    borderColor: `rgb(${rgb})`,
    backgroundColor: `rgba(${rgb}, 0.15)`,
    pointBackgroundColor: `rgb(${rgb})`,
    pointRadius: 2,
    pointHoverRadius: 5,
    borderWidth: 2,
    tension: 0.3,
  };
}
