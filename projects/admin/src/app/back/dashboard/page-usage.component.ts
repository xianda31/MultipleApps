import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { MemberUsageService } from '../../common/services/member-usage.service';
import { PageUsageDay, memberUsageDate, rankPageUsage } from '../../../../../common/member-usage';

@Component({
  selector: 'app-page-usage',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './page-usage.component.html',
  styles: ['.page-usage-table { max-height: 360px; overflow: auto; }'],
})
export class PageUsageComponent implements OnInit {
  readonly today = memberUsageDate();
  selectedDay = this.today;
  selectedMonth = this.today.slice(0, 7);
  rows: PageUsageDay[] = [];
  loading = false;
  error = '';

  constructor(readonly usage: MemberUsageService) {}

  get days(): string[] {
    return Array.from(new Set([this.today, ...this.rows.map(row => row.date)])).sort().reverse();
  }

  get months(): string[] {
    return Array.from(new Set(this.days.map(day => day.slice(0, 7))));
  }

  get dailyPages() {
    return rankPageUsage(this.rows, this.selectedDay);
  }

  get monthlyPages() {
    return rankPageUsage(this.rows, this.selectedMonth);
  }

  ngOnInit(): void {
    void this.refresh();
  }

  async refresh(): Promise<void> {
    this.loading = true;
    this.error = '';
    try {
      this.rows = await this.usage.getPageStats();
    } catch (error) {
      this.rows = [];
      this.error = error instanceof Error ? error.message : 'Impossible de charger le classement des pages.';
      console.warn('[PageUsage] Statistics loading failed:', error);
    } finally {
      this.loading = false;
    }
  }
}
