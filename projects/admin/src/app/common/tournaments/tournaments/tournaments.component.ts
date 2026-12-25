import { CommonModule } from '@angular/common';
import { Component, Input } from '@angular/core';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { TournamentService } from '../../services/tournament.service';
import { TournamentTeams, Tournament } from '../../ffb/interface/tournament.interface';
import { AuthentificationService } from '../../authentification/authentification.service';
import { TitleService } from '../../../front/title/title.service';
import { SystemDataService } from '../../services/system-data.service';
import { catchError, combineLatest, filter, forkJoin, map, merge, of, scan, startWith, switchMap, take } from 'rxjs';
import { Member } from '../../interfaces/member.interface';
import { isFemaleGender } from '../../utils/gender.util';
import { findTournamentImageUrl } from '../../utils/tournament-thumbnail.util';

const CALENDAR_WEEKDAYS = [
  { weekday: 1 as const, label: 'Lundi' },
  { weekday: 3 as const, label: 'Mercredi' },
  { weekday: 5 as const, label: 'Vendredi' },
];

export interface TournamentCalendarDay {
  weekday: 1 | 3 | 5;
  label: string;
  tournaments: TournamentTeams[];
}

export interface TournamentCalendarWeek {
  monday: Date;
  days: TournamentCalendarDay[];
}

export interface TournamentCalendarMonth {
  key: string;
  monthStart: Date;
  weeks: TournamentCalendarWeek[];
}

export interface TournamentCalendarRange {
  start: Date;
  end: Date;
}

export function tournamentCalendarRange(today: Date, monthOffset: number, seasonEnd: Date): TournamentCalendarRange {
  const firstMonth = new Date(today.getFullYear(), today.getMonth() + monthOffset, 1);
  const start = monthOffset === 0
    ? new Date(today.getFullYear(), today.getMonth(), today.getDate())
    : firstMonth;
  const requestedEnd = new Date(firstMonth.getFullYear(), firstMonth.getMonth() + 2, 0, 23, 59, 59, 999);

  return {
    start,
    end: requestedEnd.getTime() > seasonEnd.getTime() ? new Date(seasonEnd) : requestedEnd,
  };
}

export function compactTournamentName(name: string): string {
  const compactName = name.replace(/^\s*(?:lundi|mercredi|vendredi)\b[\s:–—-]*/iu, '').trim();
  return compactName || name;
}

export function buildTournamentCalendar(tournaments: TournamentTeams[]): TournamentCalendarMonth[] {
  const months = new Map<string, {
    monthStart: Date;
    weeks: Map<string, TournamentCalendarWeek>;
  }>();

  for (const tournament of [...tournaments].sort(
    (left, right) => new Date(left.tournament.date).getTime() - new Date(right.tournament.date).getTime()
  )) {
    const date = new Date(tournament.tournament.date);
    const weekday = date.getDay();
    if (Number.isNaN(date.getTime()) || (weekday !== 1 && weekday !== 3 && weekday !== 5)) continue;

    const monthKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
    let month = months.get(monthKey);
    if (!month) {
      month = {
        monthStart: new Date(date.getFullYear(), date.getMonth(), 1),
        weeks: new Map<string, TournamentCalendarWeek>(),
      };
      months.set(monthKey, month);
    }

    const monday = new Date(date);
    monday.setHours(0, 0, 0, 0);
    monday.setDate(date.getDate() - ((weekday + 6) % 7));
    const weekKey = [
      monday.getFullYear(),
      String(monday.getMonth() + 1).padStart(2, '0'),
      String(monday.getDate()).padStart(2, '0'),
    ].join('-');
    let week = month.weeks.get(weekKey);
    if (!week) {
      week = {
        monday,
        days: CALENDAR_WEEKDAYS.map((day) => ({ ...day, tournaments: [] })),
      };
      month.weeks.set(weekKey, week);
    }

    week.days.find((day) => day.weekday === weekday)?.tournaments.push(tournament);
  }

  return [...months.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, month]) => ({
      key,
      monthStart: month.monthStart,
      weeks: [...month.weeks.values()].sort((left, right) => left.monday.getTime() - right.monday.getTime()),
    }));
}

@Component({
  selector: 'app-tournaments',
  standalone: true,
  imports: [RouterModule, CommonModule],
  templateUrl: './tournaments.component.html',
  styleUrls: ['./tournaments.component.scss']
})
export class TournamentsComponent {
  @Input() displayTitle: boolean = true;
  @Input() detailRoutePrefix = '';
  private _showWeekNumbers = true;

  @Input()
  set showWeekNumbers(value: boolean | string | null | undefined) {
    this._showWeekNumbers = value !== false && value !== 'false';
  }

  get showWeekNumbers(): boolean {
    return this._showWeekNumbers;
  }

  next_tournament_teams: TournamentTeams[] = [];
  calendarMonths: TournamentCalendarMonth[] = [];
  calendarMonthOffset = 0;

  person_id: number | null | undefined; // Person ID of the logged member
  // logged: boolean = false;
  loading: boolean = true;
  in_error: boolean = false;
  logged: Member | null = null;
  private tournamentTypeUrls: { [key: string]: string | null } = {};
  private isolatedTournamentIds = new Set<number>();



  constructor(
    private tournamentService: TournamentService,
    private auth: AuthentificationService,
    private router: Router,
    private route: ActivatedRoute,
    private titleService: TitleService,
    private systemDataService: SystemDataService,

  ) { }



  ngOnInit(): void {


    if (this.displayTitle !== false) this.titleService.setTitle('Les prochains tournois de régularité');
    this.loadTournamentImages();
    this.loadTournamentTeams();
  }

  get isCalendarPage(): boolean {
    return this.displayTitle !== false;
  }

  get visibleCalendarRange(): TournamentCalendarRange {
    return tournamentCalendarRange(new Date(), this.calendarMonthOffset, this.getCurrentSeasonEnd());
  }

  get canNavigateBackward(): boolean {
    return this.calendarMonthOffset > 0;
  }

  get canNavigateForward(): boolean {
    const nextRange = tournamentCalendarRange(
      new Date(),
      this.calendarMonthOffset + 2,
      this.getCurrentSeasonEnd()
    );
    return nextRange.start.getTime() <= this.getCurrentSeasonEnd().getTime();
  }

  navigateCalendarMonths(direction: -1 | 1): void {
    if (this.loading || (direction < 0 && !this.canNavigateBackward) || (direction > 0 && !this.canNavigateForward)) {
      return;
    }

    this.calendarMonthOffset = Math.max(0, this.calendarMonthOffset + direction * 2);
    this.loadTournamentTeams();
  }

  private getCurrentSeasonEnd(): Date {
    const lastDate = this.systemDataService.last_date(this.systemDataService.get_today_season());
    return new Date(`${lastDate}T23:59:59.999`);
  }

  private loadTournamentImages(): void {
    this.systemDataService.tournamentsTypeWithUrl$().pipe(take(1)).subscribe({
      next: (typesMap) => {
        this.tournamentTypeUrls = typesMap || {};
        this.next_tournament_teams = this.enrichWithImages(this.next_tournament_teams);
      },
      error: (error) => console.warn('[TournamentsComponent] Tournament images unavailable', error)
    });
  }

  loadTournamentTeams() {
    this.loading = true;
    this.in_error = false;
    const tournaments$ = this.isCalendarPage
      ? this.tournamentService.list_tournaments(
        this.visibleCalendarRange.start,
        this.visibleCalendarRange.end
      )
      : this.tournamentService.list_next_tournaments(0);

    combineLatest([
      tournaments$,
      combineLatest([
        this.auth.isRestoringSession$,
        this.auth.logged_member$
      ]).pipe(
        filter(([isRestoring]) => !isRestoring),
        map(([, member]) => member)
      )
    ]).pipe(
      switchMap(([tournaments, member]) => {
        this.person_id = member?.person_id;
        this.logged = member;

        const nextTournaments = [...tournaments]
          .sort((left, right) => new Date(left.date).getTime() - new Date(right.date).getTime());
        const initialTeams = nextTournaments.map(tournament => this.deserializeTournament(tournament));
        if (!member || initialTeams.length === 0) {
          return of({ teams: initialTeams, completed: initialTeams.length, total: initialTeams.length });
        }

        return merge(...nextTournaments.map((tournament, index) =>
          this.tournamentService.getTournamentTeams(tournament.id.toString()).pipe(
            map(team => ({ index, team })),
            catchError(error => {
              console.warn(`[TournamentsComponent] Teams unavailable for tournament ${tournament.id}`, error);
              return of({ index, team: initialTeams[index] });
            })
          )
        )).pipe(
          scan((state, update) => {
            const teams = [...state.teams];
            teams[update.index] = update.team;
            return { teams, completed: state.completed + 1, total: initialTeams.length };
          }, { teams: initialTeams, completed: 0, total: initialTeams.length }),
          startWith({ teams: initialTeams, completed: 0, total: initialTeams.length })
        );
      })
    ).subscribe({
      next: ({ teams, completed, total }) => {
        this.next_tournament_teams = this.enrichWithImages(teams);
        this.calendarMonths = this.buildVisibleCalendar(this.next_tournament_teams);
        this.loading = false;
        if (completed === total) {
          this.loadIsolatedRegistrations(this.next_tournament_teams);
        }
      },
      error: (err) => {
        this.loading = false;
        this.in_error = true;
        console.error('Erreur lors du chargement des tournois :', err);
      }
    });
  }

  private buildVisibleCalendar(tournaments: TournamentTeams[]): TournamentCalendarMonth[] {
    const calendar = buildTournamentCalendar(tournaments);
    if (!this.isCalendarPage) {
      return calendar;
    }

    const byMonth = new Map(calendar.map((month) => [month.key, month]));
    const { start, end } = this.visibleCalendarRange;
    const visibleMonths: TournamentCalendarMonth[] = [];
    const month = new Date(start.getFullYear(), start.getMonth(), 1);
    const lastMonth = new Date(end.getFullYear(), end.getMonth(), 1);

    while (month.getTime() <= lastMonth.getTime()) {
      const key = `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}`;
      visibleMonths.push(byMonth.get(key) ?? {
        key,
        monthStart: new Date(month),
        weeks: [],
      });
      month.setMonth(month.getMonth() + 1);
    }

    return visibleMonths;
  }

  private loadIsolatedRegistrations(tournaments: TournamentTeams[]): void {
    this.isolatedTournamentIds.clear();
    if (this.person_id === undefined || this.person_id === null) {
      return;
    }

    const candidates = tournaments.filter((tournament) => this.getIsolatedPlayerCount(tournament) > 0);
    if (candidates.length === 0) {
      return;
    }

    forkJoin(candidates.map((tournament) =>
      this.tournamentService.getIsolatedPlayers(tournament.tournament.id.toString()).pipe(
        map((response) => ({
          tournamentId: tournament.tournament.id,
          registered: response.items.some((entry) => entry.person.id === this.person_id)
        })),
        catchError(() => of({ tournamentId: tournament.tournament.id, registered: false }))
      )
    )).subscribe((registrations) => {
      this.isolatedTournamentIds = new Set(
        registrations.filter((registration) => registration.registered).map((registration) => registration.tournamentId)
      );
    });
  }

  private enrichWithImages(tournamentTeams: TournamentTeams[]): TournamentTeams[] {
    return tournamentTeams.map((team) => {
      const imageUrl = findTournamentImageUrl(team.tournament.title || '', this.tournamentTypeUrls);
      return Object.assign(team as any, { image_url: imageUrl });
    });
  }

  private deserializeTournament(tournament: Tournament): TournamentTeams {
    return {
      tournament,
      items: []
    };
  }

  date_of(tTeams: TournamentTeams): string {
    return tTeams.tournament.date;
  }
  time_of(tTeams: TournamentTeams): string {
    const date = new Date(tTeams.tournament.date);
    return Number.isNaN(date.getTime())
      ? ''
      : `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  }
  name_of(tTeams: TournamentTeams): string {
    return tTeams.tournament.title;
  }
  compactNameOf(tTeams: TournamentTeams): string {
    return compactTournamentName(this.name_of(tTeams));
  }
  ivPlayerMax_of(tTeams: TournamentTeams): number | undefined {
    return tTeams.tournament.ivPlayerMax;
  }


  getImageUrl(tTeams: TournamentTeams): string | null {
    return (tTeams as any).image_url ?? null;
  }



  registrated_in(tTeams: TournamentTeams): boolean {

    if (this.person_id === undefined || this.person_id === null) {
      return false; // If not logged or person_id not set, return false
    }
    for (let team of tTeams.items) {
      const playerId1 = team.players[0]?.id;
      const playerId2 = team.players[1]?.id;
      if ((playerId1 === this.person_id) || (playerId2 === this.person_id)) {
        return true;
      }
    }
    return false;
  }

  isolated_in(tTeams: TournamentTeams): boolean {
    return !this.registrated_in(tTeams) && this.isolatedTournamentIds.has(tTeams.tournament.id);
  }

  isLoggedFemale(): boolean {
    return isFemaleGender(this.logged?.gender);
  }

  getIsolatedPlayerCount(tournament: TournamentTeams): number {
    const count = tournament.tournament.isolatedPlayerCount;
    if (count !== undefined) {
      return count;
    }
    return 0;
  }

  getPairedTeamCount(tournament: TournamentTeams): number {
    return tournament.tournament.entryCount;
  }

  selectTournament(tournamentId: number) {
    const path = this.detailRoutePrefix
      ? ['.', this.detailRoutePrefix, tournamentId]
      : ['.', tournamentId];
    this.router.navigate(path, { relativeTo: this.route });
  }
}
