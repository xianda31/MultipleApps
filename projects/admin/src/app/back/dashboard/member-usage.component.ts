import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { BarElement, type ChartData, type ChartOptions } from 'chart.js';
import type { Context } from 'chartjs-plugin-datalabels';
import { BaseChartDirective } from 'ng2-charts';
import { firstValueFrom } from 'rxjs';
import { MemberUsageService, UsagePeriod } from '../../common/services/member-usage.service';
import { MembersService } from '../../common/services/members.service';
import { GroupService } from '../../common/authentification/group.service';
import { Group_names } from '../../common/authentification/group.interface';

export function formatMonthlyAverage(value: number): string {
  return value.toLocaleString('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

export function showMonthlyLabel(context: Context): 'auto' | false {
  const value = context.dataset.data[context.dataIndex];
  if (typeof value !== 'number' || value <= 0) return false;
  const bar = context.chart.getDatasetMeta(context.datasetIndex).data[context.dataIndex];
  if (!(bar instanceof BarElement)) return false;
  const { width, height } = bar.getProps(['width', 'height'], true);
  const canvas = context.chart.ctx;
  canvas.save();
  canvas.font = 'bold 10px sans-serif';
  const labelWidth = canvas.measureText(formatMonthlyAverage(value)).width;
  canvas.restore();
  return width >= labelWidth + 4 && height >= 14 ? 'auto' : false;
}

@Component({
  selector: 'app-member-usage',
  standalone: true,
  imports: [CommonModule, BaseChartDirective],
  templateUrl: './member-usage.component.html',
  styles: [`
    .usage-chart { position: relative; height: 300px; }
    .usage-header {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
      grid-template-areas: 'title references refresh';
      align-items: center;
      gap: .75rem 1rem;
    }
    .usage-title { grid-area: title; }
    .usage-references {
      grid-area: references;
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      align-items: center;
      gap: .5rem 1.5rem;
    }
    .usage-reference { text-align: center; font-size: 1rem; }
    .usage-reference strong { font-size: 1.2rem; }
    .usage-refresh { grid-area: refresh; justify-self: end; }
    @media (max-width: 1000px) {
      .usage-header {
        grid-template-columns: minmax(0, 1fr) auto;
        grid-template-areas: 'title refresh' 'references references';
      }
    }
  `],
})
export class MemberUsageComponent implements OnInit {
  stats: Awaited<ReturnType<MemberUsageService['getStats']>> | null = null;
  loading = false;
  error = '';
  accountsCount: number | null = null;
  membersCount: number | null = null;
  accountsError = '';
  membersError = '';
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
      datalabels: {
        display: showMonthlyLabel,
        formatter: (value: number | null) => value === null ? '' : formatMonthlyAverage(value),
        anchor: 'center',
        align: 'center',
        clamp: true,
        clip: true,
        backgroundColor: 'rgba(255, 255, 255, 0.94)',
        borderRadius: 2,
        color: '#212529',
        font: { size: 10, weight: 'bold' },
        padding: 1,
      },
      tooltip: {
        mode: 'index',
        intersect: false,
        callbacks: {
          label: context => context.parsed.y === null ? '' :
            `${context.dataset.label} : ${formatMonthlyAverage(context.parsed.y)}`,
        },
      },
    },
  };

  constructor(
    readonly usage: MemberUsageService,
    private groups: GroupService,
    private members: MembersService,
  ) {}

  ngOnInit(): void {
    void this.refresh();
  }

  async refresh(): Promise<void> {
    this.loading = true;
    this.error = '';
    const referenceCounts = Promise.all([this.loadAccountsCount(), this.loadMembersCount()]);
    try {
      this.stats = await this.usage.getStats();
      this.dailyChartData = this.chartData(this.stats.byDay);
      this.monthlyChartData = this.chartData(this.stats.chartAveragesByMonth, true);
    } catch (error) {
      this.stats = null;
      this.error = error instanceof Error ? error.message : 'Impossible de charger la fréquentation des adhérents.';
      console.warn('[MemberUsage] Statistics loading failed:', error);
    } finally {
      await referenceCounts;
      this.loading = false;
    }
  }

  private async loadAccountsCount(): Promise<void> {
    this.accountsCount = null;
    this.accountsError = '';
    try {
      const groups = await this.groups.getCurrentUserGroups();
      if (!groups.some(group => group === Group_names.Admin || group === Group_names.System)) {
        this.accountsError = 'Réservé aux administrateurs';
        return;
      }
      const users = await this.groups.listUsers();
      if (users.some(user => typeof user.Enabled !== 'boolean' || typeof user.UserStatus !== 'string')) {
        throw new Error('Statut de compte incomplet.');
      }
      this.accountsCount = users.filter(user => user.Enabled === true && user.UserStatus === 'CONFIRMED').length;
    } catch (error) {
      this.accountsError = 'Indisponible';
      console.warn('[MemberUsage] Account count loading failed:', error);
    }
  }

  private async loadMembersCount(): Promise<void> {
    this.membersCount = null;
    this.membersError = '';
    try {
      const members = await firstValueFrom(this.members.listMembers(true));
      for (const member of members) this.members.getLifecycleStatus(member);
      this.membersCount = members.filter(member => this.members.isActive(member)).length;
    } catch (error) {
      this.membersError = 'Indisponible';
      console.warn('[MemberUsage] Active member count loading failed:', error);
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
