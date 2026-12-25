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
      x: { stacked: true, grid: { display: false }, ticks: { maxRotation: 45, maxTicksLimit: 12 } },
      y: {
        stacked: true,
        beginAtZero: true, ticks: { precision: 0 },
        title: { display: true, text: 'Nombre' },
      },
    },
    datasets: { bar: { maxBarThickness: 28 } },
    plugins: {
      legend: { position: 'bottom' },
      tooltip: { mode: 'index', intersect: false },
    },
  };
  readonly dailyChartOptions: ChartOptions<'bar'> = {
    ...this.chartOptions,
    scales: {
      ...this.chartOptions.scales,
      x: {
        ...this.chartOptions.scales?.['x'],
        grid: { display: true, offset: false },
        ticks: {
          autoSkip: false,
          maxTicksLimit: 30,
          maxRotation: 45,
          callback(value, index, ticks) {
            return index % 3 === 0 || index === ticks.length - 1 ? this.getLabelForValue(Number(value)) : '';
          },
        },
      },
    },
  };
  readonly monthlyChartOptions: ChartOptions<'bar'> = {
    ...this.chartOptions,
    scales: {
      ...this.chartOptions.scales,
      y: {
        type: 'linear',
        stacked: true,
        beginAtZero: true,
        ticks: { precision: 1 },
        title: { display: true, text: 'Moyenne par jour' },
      },
    },
    plugins: {
      ...this.chartOptions.plugins,
      tooltip: {
        mode: 'index',
        intersect: false,
        callbacks: {
          label: context => context.parsed.y === null ? '' :
            `${context.dataset.label} : ${context.parsed.y.toLocaleString('fr-FR', { maximumFractionDigits: 2 })}`,
        },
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
      this.monthlyChartData = this.chartData(this.stats.chartAveragesByMonth, true);
    } catch (error) {
      this.stats = null;
      this.error = error instanceof Error ? error.message : 'Impossible de charger la fréquentation des adhérents.';
      console.warn('[MemberUsage] Statistics loading failed:', error);
    } finally {
      this.loading = false;
    }
  }

  private chartData(periods: UsagePeriod[], average = false): ChartData<'bar'> {
    const chronological = [...periods].reverse();
    const monthFormat = new Intl.DateTimeFormat('fr-FR', { month: 'short', year: '2-digit', timeZone: 'UTC' });
    return {
      labels: chronological.map(({ period }) => period.length === 7
        ? monthFormat.format(new Date(`${period}-01T12:00:00Z`))
        : `${period.slice(8, 10)}/${period.slice(5, 7)}`),
      datasets: [
        {
          label: average ? 'Utilisateurs connectés distincts / jour' : 'Utilisateurs connectés distincts',
          data: chronological.map(period => period.members),
          stack: 'users',
          backgroundColor: 'rgba(13, 110, 253, 0.8)',
        },
        {
          label: average ? 'Consultations connectées / jour' : 'Consultations connectées',
          data: chronological.map(period => period.consultations),
          stack: 'consultations',
          backgroundColor: 'rgba(25, 135, 84, 0.8)',
        },
        {
          label: average ? 'Consultations anonymes / jour' : 'Consultations anonymes',
          data: chronological.map(period => period.anonymousConsultations),
          stack: 'consultations',
          backgroundColor: 'rgba(108, 117, 125, 0.8)',
        },
      ],
    };
  }
}
