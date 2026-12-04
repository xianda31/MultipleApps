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
