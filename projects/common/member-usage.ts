export const MEMBER_USAGE_TIMEOUT_MS = 30 * 60 * 1000;

const clubDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function memberUsageDate(date = new Date()): string {
  return clubDateFormatter.format(date);
}

export interface MemberUsageDay {
  memberId: string;
  date: string;
  consultations: number;
}

export interface AnonymousUsageDay {
  date: string;
  consultations: number;
}

export interface PageUsageDay {
  page: string;
  date: string;
  views: number;
}

export function rankPageUsage(rows: PageUsageDay[], period: string): { page: string; views: number }[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (row.date.startsWith(period)) counts.set(row.page, (counts.get(row.page) ?? 0) + row.views);
  }
  return Array.from(counts, ([page, views]) => ({ page, views }))
    .sort((left, right) => right.views - left.views || left.page.localeCompare(right.page));
}
