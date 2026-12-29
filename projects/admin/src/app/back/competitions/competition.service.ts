import { Injectable } from '@angular/core';
import { toCompetitionListFromSearchResponseLegacy } from '../../common/ffb/adapters/ffb-api.adapter';
import { Competition, COMPETITION_DIVISION_LABELS, COMPETITION_LEVELS, CompetitionOrganization, CompetitionResultStade_V2, CompetitionTeam, Competition_V2, Entity_V2, Player, CompetitionPhases, SessionRankingEntry } from './competitions.interface';
import { FFB_Season } from '../../common/ffb/interface/ffb-season.interface';

import { CompetitionResultsMap } from './competitions.interface';
import { FFB_proxyService } from '../../common/ffb/services/ffb.service';
import { MembersService, MemberStatus } from '../../common/services/members.service';
import { SystemDataService } from '../../common/services/system-data.service';
import { from, map, Observable, catchError, of, switchMap, tap, lastValueFrom, firstValueFrom, concatMap, reduce, forkJoin, BehaviorSubject } from 'rxjs';
import { Member } from '../../common/interfaces/member.interface';
import { FileService } from '../../common/services/files.service';

@Injectable({
  providedIn: 'root'
})
export class CompetitionService {
  private _members: Member[] = [];
  private _preferredEntities: Entity_V2[] = [];
  private _team_results: CompetitionResultsMap = {};
  private _organizations: CompetitionOrganization[] = [];
  private _preferred_organizations: CompetitionOrganization[] = [];
  ffbScanDone: boolean = false;
  traceCompetitionIds: number[] = [];
  readonly scanProgress$ = new BehaviorSubject<{ current: number; total: number }>({ current: 0, total: 0 });

  COMPETITION_LEVELS = COMPETITION_LEVELS;

  private traceFfb(message: string, context?: unknown): void {
    if (typeof context === 'undefined') {
      console.log(`[FFB TRACE][CompetitionService] ${message}`);
      return;
    }
    console.debug(`[FFB TRACE][CompetitionService] ${message}`, context);
  }

  constructor(
    private ffbService: FFB_proxyService,
    private memberService: MembersService,
    private systemService: SystemDataService,
    private fileService: FileService,
  ) {}

  /**
   * Ensure members are loaded before processing
   */
  private async ensureMembersLoaded(): Promise<void> {
    const members = await firstValueFrom(this.memberService.listMembers(true));
    if (!Array.isArray(members) || !members.length) {
      throw new Error('Impossible de filtrer les résultats : le répertoire des membres est vide ou indisponible.');
    }
    this._members = members;
  }
  // getCompetitionOrganizations(
  //   organizationLabels: { comite: string; ligue: string; national: string } = {
  //     comite: 'Comité des Pyrénées',
  //     ligue: 'Ligue 06 LR-PY',
  //     national: 'FFB',
  //   }
  // ): Observable<CompetitionOrganization[]> {
  //   const labels = [
  //     organizationLabels[this.COMPETITION_LEVELS.National],
  //     organizationLabels[this.COMPETITION_LEVELS.Ligue],
  //     organizationLabels[this.COMPETITION_LEVELS.Comite],
  //   ];

  //   if (labels.some(l => l === undefined)) {
  //     console.warn('Attention: une des valeurs preferred_organizations est undefined', labels);
  //   } else {
  //     // console.log('Labels utilisés pour organisations:', labels);
  //   }
  //   this._organizations = labels.map((label, index) => ({
  //     id: index + 1,
  //     label,
  //     type: '',
  //     subordinate_id: 0,
  //     organization_code: '',
  //     has_realbridge_tournament: false,
  //     has_funbridge_tournament: false,
  //     is_club_digital: false,
  //     can_renew_member: false,
  //     can_renew_external_member: false,
  //     email_renew_member: null,
  //   }));
  //   return of(this._organizations);
  // }
 
  /**
 * Calcule  pour une compétition sla catégorie en se basant sur :
 * - la famille de la compétition (ex: Interclubs)
 * - la division de la compétition (ex: Division de Ligue, Expert, Performance, Challenge, Espérance)
 * - le label de la compétition (en dernier recours si division = "Aucune Division")
 */
  getDivisionCategoryToLabel(competition: Competition): string {
    // Si la compétition est de la famille Interclubs, on retourne explicitement 'Interclubs'
    if (competition.family && competition.family.label === 'Interclubs') {
      return 'Interclubs';
    }
    let labelToUse = competition.division.label;
    if (labelToUse === 'Aucune Division' && competition.label) {
      labelToUse = competition.label;
    }
    const division_labels = COMPETITION_DIVISION_LABELS;
    const norm = (s: string | undefined) => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    // normalize labelToUse once
    const nLabel = norm(labelToUse);
    const key = Object.keys(division_labels).find(k => {
      const val = division_labels[k];
      // match if labelToUse starts with the key (abbrev), or equals the mapped value,
      // or starts with the mapped value (e.g. "Division de Ligue")
      return nLabel.startsWith(norm(k)) || norm(val) === nLabel || nLabel.startsWith(norm(val));
    });
    if (!key) return 'Autres';
    return division_labels[key] || 'Autres';
  }
  getCompetionsResults(
    season: string,
    organization_labels: { comite: string; ligue: string; national: string },
    full_regeneration: boolean,
    preferredEntities?: Entity_V2[]  // Load by organizations instead of FFB search
  ): Observable<CompetitionResultsMap> {
    this._preferredEntities = preferredEntities ?? [];
    let labels: string[];
    if (organization_labels && typeof organization_labels === 'object') {
      labels = [organization_labels[COMPETITION_LEVELS.National], organization_labels[COMPETITION_LEVELS.Ligue], organization_labels[COMPETITION_LEVELS.Comite]];
    } else {
      labels = ['FFB', 'Ligue 06 LR-PY', 'Comité des Pyrénées'];
    }
    if (labels.some(l => l === undefined)) {
      console.warn('Attention: une des valeurs preferred_organizations est undefined', labels);
    }

    this._preferred_organizations = labels.map((label, index) => ({
      id: index + 1,
      label,
      type: '',
      subordinate_id: 0,
      organization_code: '',
      has_realbridge_tournament: false,
      has_funbridge_tournament: false,
      is_club_digital: false,
      can_renew_member: false,
      can_renew_external_member: false,
      email_renew_member: null,
    }));

    this.traceFfb('Start getCompetionsResults', {
      season,
      full_regeneration,
      preferredOrganizations: labels,
    });

    // Fetch both current and previous seasons to ensure we find the requested season
    return from(Promise.all([
      this.ffbService.getCurrentSeason(),
      this.ffbService.getPreviousSeasons()
    ])).pipe(
      switchMap(([currentSeason, previousSeasons]: [FFB_Season | null, FFB_Season[]]) => {
        // Combine all available seasons
        const allSeasons: FFB_Season[] = [];
        if (currentSeason) allSeasons.push(currentSeason);
        allSeasons.push(...(previousSeasons || []));
        
        // Remove duplicates by label
        const uniqueSeasons = Array.from(
          new Map(allSeasons.map(s => [s.label, s])).values()
        );
        
        // Find the season matching the requested label
        const seasonObj = uniqueSeasons.find(s => s.label === season);
        
        this.traceFfb('Response getAllSeasons', {
          requestedSeason: season,
          availableSeasons: uniqueSeasons.map(s => s.label),
          matchedSeasonId: seasonObj?.id ?? null,
          matchedSeasonLabel: seasonObj?.label ?? null,
        });

        if (!seasonObj) {
          console.warn(`[CompetitionService] getCompetionsResults: season not found (${season}). Available seasons: ${uniqueSeasons.map(s => s.label).join(', ')}`);
          return of([] as Competition[]);
        }

        this.traceFfb('Request getCompetitionsForResults', { seasonId: String(seasonObj.id) });

        // Sequential org searches then national — avoids FFB rate-limit under parallel load
        const allOrgs: Array<{ org: Entity_V2 | null }> = [
          ...(preferredEntities ?? []).map(org => ({ org })),
          { org: null }, // null = national search
        ];
        console.log(`[CompetitionService] org search IDs:`, allOrgs.map(o => o.org ? `${o.org.label}=${o.org.id}` : 'national'));
        const orgMapSource$ = from(allOrgs).pipe(
          concatMap(({ org }) => {
            const search$ = org
              ? from(this.ffbService.getCompetitionsSearchRaw(String(seasonObj.id), String(org.id))).pipe(
                  map((raw: unknown) => toCompetitionListFromSearchResponseLegacy(raw).map(c => ({ ...c, organization_id: org.id }))),
                  catchError(() => of([] as Competition[]))
                )
              : from(this.ffbService.getCompetitionsSearchRaw(String(seasonObj.id))).pipe(
                  map((raw: unknown) => toCompetitionListFromSearchResponseLegacy(raw).map(c => ({ ...c, organization_id: 0 }))),
                  catchError(() => of([] as Competition[]))
                );
            return search$.pipe(map(comps => ({ org, comps })));
          }),
          reduce((acc: { orgComps: Competition[]; nationalComps: Competition[] }, { org, comps }) => {
            if (org) acc.orgComps.push(...comps);
            else acc.nationalComps.push(...comps);
            return acc;
          }, { orgComps: [] as Competition[], nationalComps: [] as Competition[] }),
          map(({ orgComps, nationalComps }) => {
            const coveredFamilyIds = new Set(orgComps.map(c => c.family.id));
            const nationalOnly = nationalComps.filter(c => !coveredFamilyIds.has(c.family.id));
            return [...orgComps, ...nationalOnly];
          })
        );

        return orgMapSource$.pipe(
          switchMap((competitions: Competition[]) => {
            return of({ seasonObj, competitions });
          }),
          switchMap((payload: { seasonObj: FFB_Season; competitions: Competition[] }) => {
            if (full_regeneration === true) {
              this._team_results = {};
              return of({ ...payload, baseResults: {} as CompetitionResultsMap });
            }

            const safeSeason = season.replace(/\//g, '_');
            return from(this.fileService.download_json_file('any/resultats' + safeSeason + '.txt', true, false)).pipe(
              tap((data: any) => {
                this._team_results = data;
              }),
              catchError(() => {
                this._team_results = {};
                return of(null);
              }),
              map(() => ({ ...payload, baseResults: { ...this._team_results } as CompetitionResultsMap }))
            );
          }),

          switchMap((payload: { seasonObj: FFB_Season; competitions: Competition[]; baseResults: CompetitionResultsMap }) => {
            return from(this.ensureMembersLoaded()).pipe(
              map(() => {
                const baseResults = this.refreshCachedMembership(payload.baseResults);
                this._team_results = baseResults;
                return { ...payload, baseResults };
              })
            );
          }),
          map((payload: { seasonObj: FFB_Season; competitions: Competition[]; baseResults: CompetitionResultsMap }) => {
            let current = payload.competitions
              .filter(c => !c.label.startsWith('E '))
              .filter(c => !c.label.startsWith('Funtour'))
              .filter(c => c.type.label === 'Fédérale');
            const isCurrentSeason = this.systemService.get_today_season() === season;
            if (isCurrentSeason && !full_regeneration) {
              current = current.filter(c => c.allGroupsProbated !== false);
            }
            current = current.filter(c => full_regeneration || !this.is_logged_in_S3(c));
            console.log(`[CompetitionService] Filters: ${payload.competitions.length} → ${current.length} to process`);
            if (current.length > 0) {
              this.scanProgress$.next({ current: 0, total: current.length });
            }
            return { ...payload, competitions: current };
          }),
          switchMap((payload: { seasonObj: FFB_Season; competitions: Competition[]; baseResults: CompetitionResultsMap }) => {
            return from(this.runSerial(payload.competitions, String(payload.seasonObj.id), payload.baseResults) as Promise<CompetitionResultsMap>).pipe(
              map((results: CompetitionResultsMap) => {
                // Per-org merge: fresh entries replace cached entries for the same org only
                const merged: CompetitionResultsMap = { ...payload.baseResults };
                for (const [compIdStr, freshEntries] of Object.entries(results)) {
                  const compId = Number(compIdStr);
                  if (!merged[compId]?.length) {
                    merged[compId] = freshEntries;
                  } else {
                    const freshOrgIds = new Set(freshEntries.map((e: { competition: Competition; teams: CompetitionTeam[] }) => e.competition.organization_id));
                    const keptCached = merged[compId].filter(e => !freshOrgIds.has(e.competition.organization_id));
                    merged[compId] = [...keptCached, ...freshEntries];
                  }
                }
                return merged;
              }),
              switchMap((merged) => from(this.saveResults(season, merged)).pipe(
                map(() => merged)
              )),
            );
          })
        );
      })
    ) as Observable<CompetitionResultsMap>;
  }

  private refreshCachedMembership(results: CompetitionResultsMap): CompetitionResultsMap {
    const refreshed: CompetitionResultsMap = {};
    for (const competitionId of Object.keys(results)) {
      const entries = results[Number(competitionId)];
      const keptEntries = entries.map(entry => ({
        ...entry,
        teams: entry.teams.map(team => ({
          ...team,
          players: team.players.map(player => ({ ...player, is_member: this.isMember(player) })),
        })).filter(team => team.players.some(player => player.is_member)),
      })).filter(entry => entry.teams.length > 0);
      if (keptEntries.length) refreshed[Number(competitionId)] = keptEntries;
    }
    return refreshed;
  }

  // Exécution séquentielle des requêtes pour chaque compétition
  private async runSerial(
    competitions: Competition[],
    seasonId: string,
    baseResults: CompetitionResultsMap = {},
  ): Promise<CompetitionResultsMap> {
    const results: CompetitionResultsMap = {};
    const total = competitions.length;
    console.log(`[CompetitionService] runSerial() starting with ${total} competitions`);
    this.scanProgress$.next({ current: 0, total });
    const BATCH = 3;
    for (let i = 0; i < competitions.length; i += BATCH) {
      const batch = competitions.slice(i, i + BATCH);
      const batchResults = await Promise.all(batch.map(c => {
        const coveredOrgIds = new Set<number>(
          (baseResults[c.id] ?? [])
            .filter(e => typeof e.competition.group_label !== 'undefined')
            .map(e => e.competition.organization_id)
        );
        return this._processComp(c, seasonId, coveredOrgIds);
      }));
      for (const entries of batchResults) {
        for (const r of entries) {
          if (!results[r.compId]) results[r.compId] = [];
          if (!results[r.compId].some(e =>
            e.competition.organization_id === r.entry.competition.organization_id
            && e.competition.group_label === r.entry.competition.group_label
          )) {
            results[r.compId].unshift(r.entry);
          }
        }
      }
      this.scanProgress$.next({ current: Math.min(i + BATCH, total), total });
    }
    console.log(`[CompetitionService] runSerial() completed: ${Object.keys(results).length} competitions with results`);
    return results;
  }

  private async _processComp(
    comp: Competition,
    seasonId: string,
    coveredOrgIds: Set<number> = new Set(),
  ): Promise<Array<{ compId: number; entry: { competition: Competition; teams: CompetitionTeam[] } }>> {
    if (this.traceCompetitionIds.length > 0 && !this.traceCompetitionIds.includes(comp.id)) return [];
    if (comp.organization_id == null) return [];
    console.log(`[_processComp] ENTER comp ${comp.id} org=${comp.organization_id} (${comp.label})`);
    try {
      comp.assigned_division = this.getDivisionCategoryToLabel(comp);
      comp.assigned_label = comp.assigned_division === 'Interclubs' ? comp.label : comp.family.label;

      let stades = await this.ffbService.getCompetitionDivisionResults(String(comp.id), seasonId);
      if (!stades.length && comp.family?.id && comp.family.id !== comp.id) {
        stades = await this.ffbService.getCompetitionDivisionResults(String(comp.family.id), seasonId);
      }
      if (!stades.length) return [];

      // Match stades by type:id — avoids confusing e.g. Bretagne (committee:6) with Ligue 06 (league:6)
      const preferredKeys = new Map(this._preferredEntities.map(e => [`${e.type}:${e.id}`, e]));
      const primaryEntity = this._preferredEntities.find(e => e.id === comp.organization_id);
      const primaryOrgId = comp.organization_id;

      const matchesPrimary = (s: CompetitionResultStade_V2): boolean =>
        s.phases?.length > 0 && s.groupement?.id === primaryOrgId
        && (!primaryEntity || s.groupement?.type === primaryEntity.type);

      const matchesPreferred = (s: CompetitionResultStade_V2): boolean => {
        if (!s.phases?.length || matchesPrimary(s)) return false;
        return preferredKeys.has(`${s.groupement?.type ?? ''}:${s.groupement?.id ?? -1}`);
      };

      const orderedStades = [
        ...stades.filter(matchesPrimary),
        ...stades.filter(matchesPreferred),
      ];
      const results: Array<{ compId: number; entry: { competition: Competition; teams: CompetitionTeam[] } }> = [];
      const processedKeys = new Set<string>(); // type:id to avoid duplicate org processing

      for (const stade of orderedStades) {
        const orgId: number | undefined = stade.groupement?.id;
        if (!orgId) continue;
        const stadeKey = `${stade.groupement?.type ?? ''}:${orgId}`;
        if (processedKeys.has(stadeKey)) continue;
        processedKeys.add(stadeKey);
        if (coveredOrgIds.has(orgId)) continue; // already in cache

        const stadeResults = await this._processStadePhases(stade, orgId, comp, seasonId);
        results.push(...stadeResults);
      }

      return results;
    } catch (error: any) {
      if ((error?.status || error?.statusCode) !== 404) {
        console.error(`[CompetitionService] Error comp ${comp.id}:`, error?.message || error);
      }
      return [];
    }
  }

  // Tries phases from last to first — returns the first phase where club members are found
  private async _processStadePhases(
    stade: any,
    orgId: number,
    comp: Competition,
    seasonId: string,
  ): Promise<Array<{ compId: number; entry: { competition: Competition; teams: CompetitionTeam[] } }>> {
    for (let phaseIdx = stade.phases.length - 1; phaseIdx >= 0; phaseIdx--) {
      const phase = stade.phases[phaseIdx];
      const groupsWithResults = phase.groups.filter((g: any) => g.resultCount > 0);
      let groupsToFetch = groupsWithResults;
      if (!phase.simultaneous && phase.groups.length > 1) {
        const preferredOrgIds = new Set<number>(this._preferredEntities.map(e => e.id));
        preferredOrgIds.add(orgId);
        const groupsWithOrganization = groupsWithResults.filter((g: any) => g.organizationId);
        if (groupsWithOrganization.length > 0) {
          groupsToFetch = groupsWithOrganization.filter(
            (g: any) => preferredOrgIds.has(g.organizationId)
          );
        }
        const groupedResults: Array<{ compId: number; entry: { competition: Competition; teams: CompetitionTeam[] } }> = [];
        for (const group of groupsToFetch) {
          const session = await this.ffbService.getSessionWithDateFromGroup(group.id);
          if (!session) continue;
          const teams = await this.ffbService.getSessionRankingAsTeams([session]);
          const filteredTeams = teams.filter(t => this.has_a_member(t.players));
          if (!filteredTeams.length) continue;
          const compCopy: Competition = {
            ...comp,
            organization_id: orgId,
            organization_type: stade.groupement?.type,
            group_label: group.label,
            calculation_date: session.date,
            session_id: session.id,
          };
          this.calculatePePercentageBeforeFilter(compCopy, teams);
          filteredTeams.forEach(team => {
            team.players.forEach(p => { p.is_member = this.isMember(p); });
            team.players.sort((p1, p2) => (p1.is_member ? 0 : 1) - (p2.is_member ? 0 : 1));
          });
          filteredTeams.sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
          groupedResults.push({ compId: comp.id, entry: { competition: compCopy, teams: filteredTeams } });
        }
        if (groupedResults.length > 0) return groupedResults;
        continue;
      }
      if (phase.simultaneous) groupsToFetch = groupsWithResults.slice(0, 1);
      if (!groupsToFetch.length) continue;

      const sessionResults = (await Promise.all(
        groupsToFetch.map((g: any) => this.ffbService.getSessionWithDateFromGroup(g.id))
      )).filter((r): r is { id: number; date: string | null; simultaneousId: number | null } => r !== null);
      if (!sessionResults.length) continue;

      const compTeam = await this.ffbService.getSessionRankingAsTeams(sessionResults);
      const filteredTeams = compTeam.filter(t => this.has_a_member(t.players));
      if (!filteredTeams.length) continue;

      const sessionIds = sessionResults.map(s => s.id).join(',');
      console.log(`[_processComp] comp ${comp.id} org=${orgId}: phase=${phaseIdx}, sessions=[${sessionIds}], ${compTeam.length} teams, sim=${phase.simultaneous}`);

      const compCopy: Competition = {
        ...comp,
        organization_id: orgId,
        organization_type: stade.groupement?.type,
        group_label: '',
      };
      this.calculatePePercentageBeforeFilter(compCopy, compTeam);

      filteredTeams.forEach(team => {
        team.players.forEach(p => { p.is_member = this.isMember(p); });
      });
      filteredTeams.sort((a, b) => (this.has_a_member(a.players) ? 0 : 1) - (this.has_a_member(b.players) ? 0 : 1));
      filteredTeams.forEach(t => t.players.sort((p1, p2) => (p1.is_member ? 0 : 1) - (p2.is_member ? 0 : 1)));

      const latestDate = sessionResults.map(r => r.date).filter((d): d is string => !!d).sort().at(-1) ?? null;
      compCopy.calculation_date = latestDate;
      compCopy.session_id = sessionResults[0]?.id;

      return [{ compId: comp.id, entry: { competition: compCopy, teams: filteredTeams } }];
    }
    return [];
  }

  // weighted_rank = inverted totalScore so existing filter (weighted_rank <= threshold) maps to totalScore >= (100-threshold)
  private calculatePePercentageBeforeFilter(comp: Competition, teams: CompetitionTeam[]): void {
    const n = teams.length;
    comp.cumulated_pe_percentage = n;
    const scores = teams.map(t => t.totalScore ?? 0);
    teams.forEach((team) => {
      const score = team.totalScore ?? 0;
      const betterCount = scores.filter(s => s > score).length;
      // 0 = meilleure équipe (personne n'a fait mieux), 100 = dernière
      team.weighted_rank = n > 1 ? (betterCount / (n - 1)) * 100 : 0;
      // affichage: % d'équipes battues (plus élevé = mieux)
      team.pe_pourcentage = Math.round(100 - team.weighted_rank);
    });
  }

  async saveResults(season: string, results: CompetitionResultsMap): Promise<void> {
    const safeSeason = season.replace(/\//g, '_');
    const isEmpty = !results || Object.keys(results).length === 0;
    if (isEmpty) {
      await this.fileService.upload_to_S3({}, 'any/', 'resultats' + safeSeason + '.txt');
      return;
    }
    const problemComps = Object.entries(results).filter(([, arr]) => !arr[0]?.teams?.length).map(([id]) => id);
    if (problemComps.length > 0) {
      console.error(`[CompetitionService] saving ${problemComps.length} competitions with ZERO teams:`, problemComps.join(', '));
    }
    await this.fileService.upload_to_S3(results, 'any/', 'resultats' + safeSeason + '.txt');
    console.log(`[CompetitionService] saved ${Object.keys(results).length} competitions (season ${season})`);
  }

  getSeasons(): Observable<FFB_Season | null> {
    return from(this.ffbService.getCurrentSeason());
  }

  getCurrentCompetitionSeason(): Observable<FFB_Season | null> {
    const current_season = this.systemService.get_today_season();
    return from(this.ffbService.getCurrentSeason()).pipe(
      map(season => (season && season.label === current_season) ? season : null)
    );
  }

  getPreviousSeasons(): Observable<FFB_Season[]> {
    return from(this.ffbService.getPreviousSeasons());
  }

  getCompetitions(seasonId: string): Observable<Competition_V2[]> {
    return from(this.ffbService.getCompetitions(seasonId));
  }

  getCompetitionsByOrganization(seasonId: string, organizationId: string): Observable<Competition_V2[]> {
    return from(this.ffbService.getCompetitionsByOrganization(seasonId, organizationId));
  }

  getEntity(label: string): Observable<Entity_V2[]> {
    return from(this.ffbService.getEntity(label));
  }

  getCompetitionResultsBySeason(competitionId: string, seasonId: string): Observable<CompetitionResultStade_V2[]> {
    return from(this.ffbService.getCompetitionDivisionResults(competitionId, seasonId)).pipe(
      catchError((err) => {
        console.error(`Erreur lors du chargement des stades pour la compétition ${competitionId} (saison ${seasonId}):`, err);
        return of([] as CompetitionResultStade_V2[]);
      })
    );
  }

  loadPreferredOrganizationCompetitionsWithStades(
    seasonId: string,
    preferredOrganizations: Entity_V2[],
    preferredOrganizationLabels?: { comite: string; ligue: string; national: string }
  ): Observable<{ seasonId: string; competitions: Competition_V2[] }> {
    if (!seasonId || preferredOrganizations.length === 0) {
      return of({
        seasonId,
        competitions: [],
      });
    }

    const allowedStadeNames = this.getAllowedStadeNames(preferredOrganizationLabels);

    this.traceFfb('Start loadPreferredOrganizationCompetitionsWithStades', {
      seasonId,
      organizationIds: preferredOrganizations.map((org) => org.id),
      allowedStadeNames,
    });

    return from(preferredOrganizations).pipe(
      concatMap((organization) =>
        (this.traceFfb('Request getCompetitionsByOrganization', {
          seasonId,
          organizationId: organization.id,
        }),
        this.getCompetitionsByOrganization(seasonId, String(organization.id)).pipe(
          map((competitions) => ({ organizationId: organization.id, competitions })),
          catchError(() => of({ organizationId: organization.id, competitions: [] as Competition_V2[] }))
        ))
      ),
      reduce((allCompetitions, entry) => {
        const filteredCompetitions = this.filterCompetitionsForDisplay(entry.competitions);
        allCompetitions.push(...filteredCompetitions);
        return allCompetitions;
      }, [] as Competition_V2[]),
      map((competitions) => this.uniqueCompetitionsById(competitions)),
      switchMap((competitions) => {
        if (competitions.length === 0) {
          return of({ seasonId, competitions });
        }

        return from(competitions).pipe(
          concatMap((competition) =>
            (this.traceFfb('Request getCompetitionDivisionResults', {
              competitionId: competition.id,
              seasonId,
            }),
            this.getCompetitionResultsBySeason(String(competition.id), seasonId).pipe(
              map((stades) => ({ competitionId: competition.id, stades })),
              catchError(() => of({ competitionId: competition.id, stades: [] as CompetitionResultStade_V2[] }))
            ))
          ),
          reduce((stadesById, entry) => {
            const filteredStades = this.filterStadesByPreferredLabels(entry.stades, allowedStadeNames);
            stadesById[entry.competitionId] = filteredStades;
            return stadesById;
          }, {} as { [competitionId: number]: CompetitionResultStade_V2[] }),
          map((stadesById) =>
            competitions.map((competition) => ({
              ...competition,
              stades: stadesById[competition.id] || [],
            }))
          ),
          map((competitionsWithStades) => ({ seasonId, competitions: competitionsWithStades }))
        );
      })
    );
  }

  /**
   * Version simplifiee: getCompetitionResults(id)
   * Retourne les stades reduits pour la saison courante.
   */
  getCompetitionResults(competitionId: string): Observable<CompetitionResultStade_V2[]>;

  /**
   * Récupère à la fois les résultats (teams) et les phases pour une compétition.
   * Retourne un objet { teams, phases } où phases peut être null.
   */
  getCompetitionResults(competitionId: string, organization_id: string): Observable<{ teams: CompetitionTeam[]; phases: CompetitionPhases | null }>;

  getCompetitionResults(
    competitionId: string,
    organization_id?: string
  ): Observable<CompetitionResultStade_V2[] | { teams: CompetitionTeam[]; phases: CompetitionPhases | null }> {
    if (!organization_id) {
      return from(this.ffbService.getCurrentSeason()).pipe(
        switchMap((season) => {
          if (!season) {
            return of([] as CompetitionResultStade_V2[]);
          }
          this.traceFfb('Request getCompetitionDivisionResults (current season)', {
            competitionId,
            seasonId: String(season.id),
          });
          return from(this.ffbService.getCompetitionDivisionResults(competitionId, String(season.id)));
        }),
        catchError((err) => {
          console.error(`Erreur lors du chargement des stades pour la compétition ${competitionId}:`, err);
          return of([] as CompetitionResultStade_V2[]);
        })
      );
    }

    // Cas 3: avec org_id → utilise Promise.all des deux endpoints en parallèle

    return from(Promise.all([
      this.ffbService.getCompetitionResults(competitionId, organization_id),
      this.ffbService.getCompetitionPhases(competitionId, organization_id)
    ])).pipe(
      map(([teams, phases]) => {
        const normalizedTeams = (teams || []) as CompetitionTeam[];
        const normalizedPhases = phases as CompetitionPhases | null;

        this.traceFfb('Response parallel competition endpoints', {
          competitionId,
          organization_id,
          teamsCount: normalizedTeams.length,
          hasPhases: !!normalizedPhases,
        });

        return { teams: normalizedTeams, phases: normalizedPhases };
      }),
      catchError((err) => {
        console.error(`Erreur lors du chargement des résultats/phases pour la compétition ${competitionId}:`, err);
        return of({ teams: [], phases: null });
      })
    );
  }

  /**
   * Détecte si les données sauvegardées d'une compétition sont "stale" (incomplètes ou invalides)
   * Retourne true si la compétition doit être retraitée
   */
  private isCompetitionStale(savedData: any): boolean {
    if (!savedData) return true;

    const competition = savedData.competition;
    const teams = savedData.teams;

    if (!competition || !competition.calculation_date) return true;
    if (!teams || !Array.isArray(teams) || teams.length === 0) return true;
    const hasTeamWithMembers = teams.some(team =>
      team.players && Array.isArray(team.players) && team.players.length > 0
    );
    if (!hasTeamWithMembers) return true;

    return false;
  }

  private filterCompetitionsForDisplay(competitions: Competition_V2[]): Competition_V2[] {
    const divisionKeys = Object.keys(COMPETITION_DIVISION_LABELS);
    const normalize = (value: string) =>
      (value || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();

    return competitions.filter((competition) => {
      const normalizedLabel = normalize(competition.label || '');
      if (normalizedLabel.startsWith('e ') || normalizedLabel.startsWith('funtour')) {
        return false;
      }

      const divisionLabel = competition.division || '';
      return divisionKeys.some((key) => normalize(divisionLabel).startsWith(normalize(key)));
    });
  }

  private uniqueCompetitionsById(competitions: Competition_V2[]): Competition_V2[] {
    const uniqueById = new Map<number, Competition_V2>();
    competitions.forEach((competition) => {
      if (!uniqueById.has(competition.id)) {
        uniqueById.set(competition.id, competition);
      }
    });
    return Array.from(uniqueById.values());
  }

  private getAllowedStadeNames(preferredOrganizationLabels?: { comite: string; ligue: string; national: string }): string[] {
    if (!preferredOrganizationLabels) {
      return [];
    }

    return [
      preferredOrganizationLabels.national,
      preferredOrganizationLabels.ligue,
      preferredOrganizationLabels.comite,
    ].filter((name): name is string => !!name && name.trim().length > 0);
  }

  private filterStadesByPreferredLabels(stades: CompetitionResultStade_V2[], allowedNames: string[]): CompetitionResultStade_V2[] {
    if (!allowedNames.length) {
      return stades;
    }

    const normalize = (value: string) =>
      (value || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();

    const normalizedAllowedNames = allowedNames.map(normalize);

    return stades.filter((stade) => {
      const normalizedStadeName = normalize(stade.name || '');
      return normalizedAllowedNames.some((allowedName) =>
        normalizedStadeName === allowedName ||
        normalizedStadeName.includes(allowedName) ||
        allowedName.includes(normalizedStadeName)
      );
    });
  }

  /**
   * Valide que les données sauvegardées d'une compétition sont complètes et correctes
   */
  private validateSavedCompetition(comp: Competition, savedData: any): boolean {
    // Une donnée sauvegardée ne doit pas être stale pour être considérée comme valide
    if (this.isCompetitionStale(savedData)) {
      console.warn(`CompetitionService: saved competition ${comp.id} failed validation - data is stale`);
      return false;
    }

    // Vérifier que la compétition sauvegardée correspond bien à celle qu'on cherche
    if (savedData.competition?.organization_id !== comp.organization_id) {
      console.warn(`CompetitionService: saved competition ${comp.id} failed validation - org_id mismatch`);
      return false;
    }

    return true;
  }

  is_logged_in_S3(comp: Competition): boolean {
    const c_id = Number(comp.id);
    const resultsArr = this._team_results[c_id];
    if (!resultsArr || !Array.isArray(resultsArr)) return false;
    const savedEntry = resultsArr.find(r => r.competition && r.competition.organization_id === comp.organization_id);
    if (!savedEntry) return false;
    if (typeof savedEntry.competition.group_label === 'undefined') {
      return false;
    }
    return this.validateSavedCompetition(comp, savedEntry);
  }

  /**
   * Normalise un numéro de licence pour comparaison robuste
   * Gère: whitespace, leading zeros, casse
   */
  private licensesMatch(playerLicense: string | undefined, memberLicense: string | undefined): boolean {
    if (!playerLicense || !memberLicense) return false;

    // Convert both to numbers and compare
    // This automatically handles leading zeros: Number("00035271") === Number("35271")
    const playerNum = Number(playerLicense);
    const memberNum = Number(memberLicense);

    // Both must be valid numbers and equal
    return !isNaN(playerNum) && !isNaN(memberNum) && playerNum === memberNum;
  }

  has_a_member(players: Player[]): boolean {
    return players.some(player => this.isMember(player));
  }

  isMember(player: Player): boolean {
    return this._members.some(member =>
      this.licensesMatch(player.license_number, member.license_number)
      && this.memberService.isActive(member)
      && this.memberService.resolveMemberStatus(member) !== MemberStatus.NON_ADHERENT
    );
  }

  // ── Debug step-by-step helpers ────────────────────────────

  debugGetPhases(competitionId: string, organizationId: string): Observable<CompetitionPhases | null> {
    return from(this.ffbService.getCompetitionPhases(competitionId, organizationId));
  }

  debugGetGroupSessions(groupId: number): Observable<any[]> {
    return from(this.ffbService.getGroupSessions(groupId));
  }

  debugGetSessionRanking(sessionId: number): Observable<SessionRankingEntry[]> {
    return from(this.ffbService.getSessionRanking(sessionId));
  }

}
