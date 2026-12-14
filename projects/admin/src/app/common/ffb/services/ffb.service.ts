import { Injectable } from '@angular/core';
import { del, get, post } from 'aws-amplify/api';
import { TournamentTeams, Tournament } from '../interface/tournament.interface';
import { FFB_Season } from '../interface/ffb-season.interface';
import { PersonV2 } from '../interface/person-v2.interface';
import { ClubMember } from '../interface/club-member.interface';
import { IsolatedPlayersResponse } from '../interface/isolated-players.interface';
import { catchError, firstValueFrom, from, Observable, of, take } from 'rxjs';
import { Competition, CompetitionOrganization, CompetitionPhases, CompetitionResultStade_V2, CompetitionTeam, Competition_V2, Entity_V2, SessionRankingEntry } from '../../../back/competitions/competitions.interface';
import { environment } from '../../../../environments/environment';
import { SystemDataService } from '../../services/system-data.service';
import { resolveFfbClubIdentity } from '../../../../../../../amplify/functions/shared/ffb-club-identity';
import { resolveFfbRegularityGroup } from '../../../../../../../amplify/functions/shared/ffb-regularity-group';
import {
  toCompetitionList,
  toCompetitionListFromSearchResponse,
  toCompetitionListFromSearchResponseLegacy,
  toCompetitionResultStades,
  toCompetitionOrganizationList,
  toCompetitionPhases,
  toFfbSeason,
  toFfbSeasonList,
  toCompetitionTeamList,
  toSessionRankingList,
  sessionRankingToCompetitionTeams,
  toEntityV2List,
  toClubMemberList,
  toTournamentV2List,
  toTournamentTeamsFromV2,
  toPersonV2,
} from '../adapters/ffb-api.adapter';

const FFB_ENDPOINTS = {
  alive: '/api/ffb/v2/alive',
  person: '/api/ffb/v2/person',
  personSearch: '/api/ffb/v2/persons/search',
  currentSeason: '/api/ffb/v2/seasons/current',
  previousSeasonsSearch: '/api/ffb/v2/seasons/search',
  organizations: '/api/ffb/v2/organizations',
  finalRanking: '/api/ffb/v2/competition-results',
  sessionRanking: '/api/ffb/v2/session-ranking',
  roundRanking: '/api/ffb/v2/round-ranking',
  groupSessions: '/api/ffb/v2/group-sessions',
  phases: '/api/ffb/v2/competition-phases',
  competitionSearch: '/api/ffb/v2/results/search',
  clubResults: '/api/ffb/v2/club-results',
  clubIdentityValidate: '/api/ffb/v2/club-identity-validate',
  clubSearch: '/api/ffb/v2/clubs/search',
  competitionDivisionResults: '/api/ffb/v2/results/competitionDivisions',
  entitySearch: '/api/ffb/v2/entities/search',
  clubTournaments: '/api/ffb/v2/club-sessions',
  clubMembers: '/api/ffb/v2/club-members',
  tournamentTeam: '/api/ffb/v2/club-team',
  teamCreate: '/api/ffb/v2/entries/groupSessions',
  isolatedPlayerCreate: '/api/ffb/v2/entries/pro/groupSessions',
  teamEntries: '/api/ffb/v2/entries/pro/team-entries',
  isolatedPlayers: '/api/ffb/v2/entries/isolatedPlayers',
} as const;

export interface PlayerSearchOptions {
  groupSessionId?: number;
  currentPage?: number;
  maxPerPage?: number;
}

export interface PlayerSearchResult {
  items: ClubMember[];
  totalItems: number;
  totalPages: number;
  currentPage: number;
}

export interface FfbClubSearchItem {
  name: string;
  code: string;
  organizationId: string;
}

export interface FfbClubSearchPage {
  clubs: FfbClubSearchItem[];
  hasNextPage: boolean;
}

@Injectable({
  providedIn: 'root'
})
export class FFB_proxyService {

  private readonly API_NAME = 'ffbProxyApi';
  private readonly ffbPathOverrides = ((environment as any).ffbProxyPathOverrides || {}) as Record<string, string>;
  private traceModeEnabled = false;
  private configReadyPromise: Promise<void>;

  constructor(private systemDataService: SystemDataService) {
    this.configReadyPromise = firstValueFrom(
      this.systemDataService.get_configuration().pipe(
        take(1),
        catchError(() => of(undefined as any))
      )
    ).then((conf) => {
      this.traceModeEnabled = !!conf?.trace_mode;
    });

    this.systemDataService.get_configuration().subscribe((conf) => {
      this.traceModeEnabled = !!conf?.trace_mode;
    });
  }

  private async ensureConfigReady(): Promise<void> {
    await this.configReadyPromise;
  }

  private getTraceHeaders(): Record<string, string> {
    return { 'x-trace-mode': this.traceModeEnabled ? 'true' : 'false' };
  }

  private withTraceHeaders<T extends Record<string, any>>(options?: T): T & { headers: Record<string, string> } {
    const mergedHeaders = {
      ...(options?.['headers'] || {}),
      ...this.getTraceHeaders(),
    };

    return {
      ...(options || {}),
      ['headers']: mergedHeaders,
    } as T & { headers: Record<string, string> };
  }

  private buildPath(endpoint: string): string {
    const overridden = this.ffbPathOverrides[endpoint];
    if (overridden) {
      return overridden.startsWith('/') ? overridden : `/${overridden}`;
    }
    // Endpoint already contains full path with namespace prefix
    return endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  }

  private async getCompetitionSearchPayload(seasonId: string, organizationId?: string): Promise<unknown> {
    await this.ensureConfigReady();
    const PER_PAGE = 80;
    let allItems: any[] = [];
    let page = 1;
    let hasNext = true;

    while (hasNext) {
      const queryParams: Record<string, string> = {
        competitionType: 'federal',
        season: seasonId,
        currentPage: String(page),
        maxPerPage: String(PER_PAGE),
      };
      if (organizationId) queryParams['organizationId'] = organizationId;

      const restOperation = get({
        apiName: this.API_NAME,
        path: this.buildPath(FFB_ENDPOINTS.competitionSearch),
        options: this.withTraceHeaders({ queryParams }),
      });
      const { body } = await restOperation.response;
      const data = await body.json() as any;

      const items = Array.isArray(data?.items) ? data.items : [];
      allItems = [...allItems, ...items];
      hasNext = data?.pagination?.has_next_page === true;
      page++;
    }

    return { items: allItems };
  }

  async getCompetitionsSearchRaw(seasonId: string, organizationId?: string): Promise<unknown> {
    return this.getCompetitionSearchPayload(seasonId, organizationId);
  }

  async checkAlive(): Promise<{ alive: boolean; maintenance: boolean; upstreamStatus?: number }> {
    try {
      await this.ensureConfigReady();
      const restOperation = get({
        apiName: this.API_NAME,
        path: this.buildPath(FFB_ENDPOINTS.alive),
        options: this.withTraceHeaders(),
      });

      const { body } = await restOperation.response;
      const payload = await body.json() as any;
      return {
        alive: !!payload?.alive,
        maintenance: !!payload?.maintenance,
        upstreamStatus: payload?.upstreamStatus,
      };
    } catch (error) {
      console.warn('[FFB Service] checkAlive failed:', error);
      return { alive: false, maintenance: false };
    }
  }

  private buildPlayerSearchQueryParams(hint: string, options: PlayerSearchOptions = {}): Record<string, string> {
    const queryParams: Record<string, string> = {
      name: hint,
    };

    if (options.currentPage !== undefined) {
      queryParams['currentPage'] = String(options.currentPage);
    }

    if (options.maxPerPage !== undefined) {
      queryParams['maxPerPage'] = String(options.maxPerPage);
    }

    if (options.groupSessionId !== undefined) {
      queryParams['context[]'] = 'entry.validPlayer';
      queryParams['context_data[]'] = `entry.validPlayer:groupSession-${options.groupSessionId}`;
    }

    return queryParams;
  }

  async searchPlayersSuchAs(hint: string, options: PlayerSearchOptions = {}): Promise<PlayerSearchResult> {
    try {
      await this.ensureConfigReady();
      const currentPage = options.currentPage ?? 1;
      const maxPerPage = options.maxPerPage ?? 40;
      const restOperation = get({
        apiName: this.API_NAME,
        path: this.buildPath(FFB_ENDPOINTS.personSearch),
        options: this.withTraceHeaders({
          queryParams: this.buildPlayerSearchQueryParams(hint, {
            ...options,
            currentPage,
            maxPerPage,
          })
        })
      });
      const { body } = await restOperation.response;
      const data = await body.json();
      const pagination = (data as any)?.pagination;
      const items = toClubMemberList(data);

      return {
        items,
        totalItems: Number(pagination?.total_items) || items.length,
        totalPages: Number(pagination?.total_pages) || 1,
        currentPage: Number(pagination?.current_page) || currentPage,
      };
    } catch (error) {
      console.error('[FFB Service] getClubMembers failed:', error);
      throw error;
    }
  }
  _getTournaments(dateFrom?: Date, dateTo?: Date): Observable<Tournament[]> {  // VALIDATED - returns V2 native interface
    return from((async () => {
      try {
        await this.ensureConfigReady();
        // Load all pages from FFB V2 (paginated response)
        const allTournaments: Tournament[] = [];
        let currentPage = 1;
        let totalPages = 1;
        let totalItems = 0;

        while (currentPage <= totalPages) {
          const queryParams: Record<string, string> = {
            currentPage: String(currentPage),
            maxPerPage: '80'
          };

          // Add date filters if provided
          if (dateFrom) {
            queryParams['dateFrom'] = this.formatDateYYYYMMDD(dateFrom);
          }
          if (dateTo) {
            queryParams['dateTo'] = this.formatDateYYYYMMDD(dateTo);
          }

          const restOperation = get({
            apiName: this.API_NAME,
            path: this.buildPath(FFB_ENDPOINTS.clubTournaments),
            options: this.withTraceHeaders({
              queryParams
            })
          });

          const { body } = await restOperation.response;
          const payload = await body.json();

          // Convert V2 response to minimal Tournament interface
          const pageTournaments = toTournamentV2List(payload);
          allTournaments.push(...pageTournaments);

          // Extract pagination metadata
          const pagination = (payload as any)?.pagination;
          if (pagination && typeof pagination === 'object') {
            if (currentPage === 1) {
              totalPages = pagination.total_pages || 1;
              totalItems = pagination.total_items || 0;
            }
          } else {
            break;
          }

          currentPage++;
        }

        return allTournaments;
      } catch (error: any) {
        console.error('[FFB Service] _getTournaments failed:', error);
        return Promise.reject(error);
      }
    })());
  }

  async getAdherents(seasonId?: string): Promise<ClubMember[]> {              // VALIDATED
    try {
      await this.ensureConfigReady();
      // In FFB V2, seasonId is required for club-members endpoint
      let actualSeasonId = seasonId || '';
      if (!actualSeasonId) {
        const season = await this.getCurrentSeason();
        if (season) {
          actualSeasonId = (season as any)?.id || (season as any)?.season_id || '';
        }
      }

      // Load all pages from FFB V2 (paginated response)
      const allItems: ClubMember[] = [];
      let currentPage = 1;
      let totalPages = 1; // Will be set from first response
      let totalItems = 0;
      let perPage = 80;

      while (currentPage <= totalPages) {
        const restOperation = get({
          apiName: this.API_NAME,
          path: this.buildPath(FFB_ENDPOINTS.clubMembers),
          options: this.withTraceHeaders({
            queryParams: {
              seasonId: actualSeasonId,
              currentPage: String(currentPage),
              maxPerPage: "80"
            }
          })
        });
        const { body } = await restOperation.response;
        const data = await body.json();

        // FFB V2 returns { items: [...], pagination: {...} }
        const pageItems = toClubMemberList(data);
        allItems.push(...pageItems);

        // Extract pagination metadata
        const pagination = (data as any)?.pagination;
        if (pagination && typeof pagination === 'object') {
          // First request: capture total pages, total items, and per_page info
          if (currentPage === 1) {
            totalPages = pagination.total_pages || 1;
            totalItems = pagination.total_items || 0;
            perPage = pagination.per_page || 80;
          }
        } else {
          // No pagination metadata, something went wrong
          break;
        }

        currentPage++;
      }

      return allItems;
    } catch (error) {
      console.error('[FFB Service] getAdherents failed:', error);
      throw error;
    }
  }

  async getFFBPerson(id: number): Promise<PersonV2 | null> {   // VALIDATED
    try {
      await this.ensureConfigReady();
      const restOperation = get({
        apiName: this.API_NAME,
        path: this.buildPath(FFB_ENDPOINTS.person),
        options: this.withTraceHeaders({
          queryParams: {
            personId: id.toString()
          }
        })
      });
      const { body } = await restOperation.response;
      const data = await body.json();
      const person = toPersonV2(data);
      return person;
    } catch (error) {
      console.error(`[FFB Service] getFFBPerson failed for person ${id}:`, error);
      return null;
    }
  }


  /**
   * POST team with players to FFB V2 createTeam endpoint
   * URL: https://api-lancelot.ffbridge.fr/entries/groupSessions/{groupSessionId}/createTeam
   * Payload: { players: [personId1, personId2, ...], captainId: personId }
   * personIds are numeric FFB person identifiers (from member.person_id field)
   */
  async postTeam(groupSessionId: string, personIds: number[]): Promise<boolean> {  // VALIDATED
    if (!groupSessionId) {
      return false;
    }
    if (!personIds || personIds.length === 0) {
      return false;
    }

    const captainId = personIds[0]; // First player is captain
    const playersAsNumbers = personIds;

    await this.ensureConfigReady();

    const restOperation = post({
      apiName: this.API_NAME,
      path: this.buildPath(`${FFB_ENDPOINTS.teamCreate}/${groupSessionId}/createTeam`),
      options: this.withTraceHeaders({
        retryStrategy: { strategy: 'no-retry' as const },
        body: {
          players: playersAsNumbers,
          captainId: captainId
        }
      })
    });
    await restOperation.response;
    return true;
  }

  async getIsolatedPlayers(groupSessionId: string): Promise<IsolatedPlayersResponse> {
    if (!/^\d+$/.test(groupSessionId)) {
      throw new Error(`Invalid groupSessionId: ${groupSessionId}`);
    }

    try {
      await this.ensureConfigReady();
      const restOperation = get({
        apiName: this.API_NAME,
        path: this.buildPath(`${FFB_ENDPOINTS.teamCreate}/${groupSessionId}/isolatedPlayers`),
        options: this.withTraceHeaders()
      });
      const { body } = await restOperation.response;
      return await body.json() as unknown as IsolatedPlayersResponse;
    } catch (error) {
      console.error(`[FFB Service] getIsolatedPlayers failed for group session ${groupSessionId}:`, error);
      throw error;
    }
  }

  async postIsolatedPlayer(groupSessionId: string, personId: number): Promise<boolean> {
    if (!/^\d+$/.test(groupSessionId) || !Number.isInteger(personId) || personId <= 0) {
      return false;
    }

    try {
      await this.ensureConfigReady();
      const restOperation = post({
        apiName: this.API_NAME,
        path: this.buildPath(`${FFB_ENDPOINTS.isolatedPlayerCreate}/${groupSessionId}/isolatedPlayers`),
        options: this.withTraceHeaders({
          body: { personId }
        })
      });
      const { body } = await restOperation.response;
      await body.json();
      return true;
    } catch (error) {
      console.error(`[FFB Service] postIsolatedPlayer failed for group session ${groupSessionId} and person ${personId}:`, error);
      return false;
    }
  }

  async deleteIsolatedPlayer(isolatedPlayerId: number): Promise<boolean> {
    if (!Number.isInteger(isolatedPlayerId) || isolatedPlayerId <= 0) {
      return false;
    }

    try {
      await this.ensureConfigReady();
      const restOperation = del({
        apiName: this.API_NAME,
        path: this.buildPath(`${FFB_ENDPOINTS.isolatedPlayers}/${isolatedPlayerId}`),
        options: this.withTraceHeaders()
      });
      await restOperation.response;
      return true;
    } catch (error) {
      console.error(`[FFB Service] deleteIsolatedPlayer failed for entry ${isolatedPlayerId}:`, error);
      return false;
    }
  }

  /**
   * DELETE team from FFB V2 API
    * URL: https://api-lancelot.ffbridge.fr/entries/pro/team-entries/{tournamentRegistrationId}
   * groupSessionId parameter kept for backward compatibility but not used in V2 API
   */
  async deleteTeam(groupSessionId: string, tournamentRegistrationId: string): Promise<boolean | null> {   // VALIDATED
    if (!tournamentRegistrationId) {
      return null;
    }
    try {
      await this.ensureConfigReady();
      const restOperation = del({
        apiName: this.API_NAME,
        path: this.buildPath(`${FFB_ENDPOINTS.teamEntries}/${tournamentRegistrationId}`),
        options: this.withTraceHeaders()
      });
      await restOperation.response; // Wait for response to complete
      return true;
    } catch (error) {
      console.error('[FFB Service] deleteTeam failed: ', error);
      return null;
    }
  }

  async getTournamentTeams(groupSessionId: string, tournament?: any): Promise<TournamentTeams> {   // VALIDATED
    try {
      await this.ensureConfigReady();
      const allItems: unknown[] = [];
      let currentPage = 1;
      let totalPages = 1;
      let pagination: Record<string, unknown> | undefined;

      while (currentPage <= totalPages) {
        const restOperation = get({
          apiName: this.API_NAME,
          path: this.buildPath(FFB_ENDPOINTS.tournamentTeam),
          options: this.withTraceHeaders({
            queryParams: {
              groupSessionId,
              currentPage: String(currentPage),
              maxPerPage: '80',
            }
          })
        });
        const { body } = await restOperation.response;
        const json: unknown = await body.json();
        if (typeof json !== 'object' || json === null || !('items' in json) || !Array.isArray(json.items)) {
          throw new Error('La liste des paires FFB est invalide.');
        }
        allItems.push(...json.items);
        pagination = 'pagination' in json && typeof json.pagination === 'object' && json.pagination !== null
          ? json.pagination as Record<string, unknown>
          : undefined;
        const reportedPage = Number(pagination?.['current_page']);
        if (pagination?.['current_page'] !== undefined && reportedPage !== currentPage) {
          throw new Error('La pagination des paires FFB est incohérente.');
        }
        const reportedTotal = Number(pagination?.['total_pages']);
        totalPages = Number.isInteger(reportedTotal) && reportedTotal > 0
          ? reportedTotal
          : pagination?.['has_next_page'] === true ? currentPage + 1 : 1;
        currentPage++;
      }

      return toTournamentTeamsFromV2({
        items: allItems,
        pagination: pagination ? {
          ...pagination,
          current_page: 1,
          total_items: Number(pagination['total_items']) || allItems.length,
          total_pages: totalPages,
        } : undefined,
      }, groupSessionId, tournament);
    } catch (error) {
      console.error('[FFB Service] getTournamentTeams failed:', error);
      throw error;
    }
  }


  
  // API competition

  async getOrganizations(): Promise<CompetitionOrganization[]> {
    try {
      await this.ensureConfigReady();
      const restOperation = get({
        apiName: this.API_NAME,
        path: this.buildPath(FFB_ENDPOINTS.organizations),
        options: this.withTraceHeaders(),
      });
      const { body } = await restOperation.response;
      const data = await body.json();
      return toCompetitionOrganizationList(data);
    } catch (error) {
      console.error('[FFB Service] getOrganizations failed:', error);
      return [];
    }
  }

  async getCurrentSeason(): Promise<FFB_Season | null> {  // VALIDATED
    try {
      await this.ensureConfigReady();
      const restOperation = get({
        apiName: this.API_NAME,
        path: this.buildPath(FFB_ENDPOINTS.currentSeason),
        options: this.withTraceHeaders(),
      });
      const { body } = await restOperation.response;
      const data = await body.json();
      return toFfbSeason(data);
    } catch (error) {
      console.error('[FFB Service] getCurrentSeason failed:', error);
      return null;
    }
  }

  async getClubRegularityResultsGroup(seasonId: number): Promise<number> {
    if (!Number.isSafeInteger(seasonId) || seasonId <= 0) {
      throw new Error('Identifiant de saison FFB invalide');
    }

    await this.ensureConfigReady();
    const configuration = await firstValueFrom(this.systemDataService.get_configuration().pipe(take(1)));
    const { identity } = resolveFfbClubIdentity(configuration);
    const operation = get({
      apiName: this.API_NAME,
      path: this.buildPath(FFB_ENDPOINTS.clubResults),
      options: this.withTraceHeaders({ queryParams: { season: String(seasonId) } }),
    });
    const { body } = await operation.response;
    const data: unknown = await body.json();
    return resolveFfbRegularityGroup(data, identity);
  }

  async searchClubs(label: string, page: number): Promise<FfbClubSearchPage> {
    const search = label.trim();
    if (search.length < 2 || search.length > 100 || !Number.isSafeInteger(page) || page < 1 || page > 9999) {
      throw new Error('Nom de club ou page invalide');
    }
    await this.ensureConfigReady();
    const operation = get({
      apiName: this.API_NAME,
      path: this.buildPath(FFB_ENDPOINTS.clubSearch),
      options: this.withTraceHeaders({ queryParams: { label: search, currentPage: String(page) } }),
    });
    const { body } = await operation.response;
    const data: unknown = await body.json();
    if (!data || typeof data !== 'object' || !('items' in data) || !Array.isArray(data.items)
      || !('pagination' in data) || !data.pagination || typeof data.pagination !== 'object'
      || !('has_next_page' in data.pagination) || typeof data.pagination.has_next_page !== 'boolean') {
      throw new Error('Réponse FFB de recherche des clubs invalide');
    }
    const clubs: FfbClubSearchItem[] = data.items.map((item: unknown) => {
      if (!item || typeof item !== 'object' || !('type' in item) || item.type !== 'club'
        || !('ffbCode' in item) || typeof item.ffbCode !== 'string'
        || !('id' in item) || typeof item.id !== 'number' || !Number.isSafeInteger(item.id) || item.id <= 0
        || !('label' in item) || typeof item.label !== 'string' || !item.label.trim()) {
        throw new Error('Club FFB invalide dans les résultats');
      }
      const { identity } = resolveFfbClubIdentity({
        ffb_club_code: item.ffbCode,
        ffb_organization_id: String(item.id),
      });
      return { name: item.label.trim(), code: identity.code, organizationId: identity.organizationId };
    });
    return { clubs, hasNextPage: data.pagination.has_next_page };
  }

  async validateClubIdentity(code: string, organizationId: string): Promise<string> {
    resolveFfbClubIdentity({ ffb_club_code: code, ffb_organization_id: organizationId });
    await this.ensureConfigReady();
    const operation = get({
      apiName: this.API_NAME,
      path: this.buildPath(FFB_ENDPOINTS.clubIdentityValidate),
      options: this.withTraceHeaders({ queryParams: { code, organizationId } }),
    });
    const { body } = await operation.response;
    const data: unknown = await body.json();
    if (!data || typeof data !== 'object' || !('id' in data) || String(data.id) !== organizationId
      || !('ffbCode' in data) || data.ffbCode !== code || !('type' in data) || data.type !== 'club') {
      throw new Error('La FFB n’a pas confirmé les identifiants du club');
    }
    if (!('label' in data) || typeof data.label !== 'string' || !data.label.trim()) {
      throw new Error('La FFB n’a pas fourni le nom du club');
    }
    return data.label.trim();
  }

  async getPreviousSeasons(): Promise<FFB_Season[]> {
    try {
      await this.ensureConfigReady();
      const restOperation = get({
        apiName: this.API_NAME,
        path: this.buildPath(FFB_ENDPOINTS.previousSeasonsSearch),
        options: this.withTraceHeaders({
          queryParams: {
            maxSeason: 'current',
            maxPerPage: '2',
          }
        }),
      });
      const { body } = await restOperation.response;
      const data = await body.json();
      return toFfbSeasonList(data);
    } catch (error) {
      console.error('[FFB Service] getPreviousSeasons failed:', error);
      return [];
    }
  }

  async getCompetitionOrganizations(): Promise<CompetitionOrganization[]> {
    try {
      await this.ensureConfigReady();
      const restOperation = get({
        apiName: this.API_NAME,
        path: this.buildPath(FFB_ENDPOINTS.organizations),
        options: this.withTraceHeaders(),
      });
      const { body } = await restOperation.response;
      const data = await body.json();
      return toCompetitionOrganizationList(data);
    } catch (error) {
      console.error('[FFB Service] getCompetitionOrganizations failed:', error);
      return [];
    }
  }

  async getCompetitionsForResults(season_id: string): Promise<Competition[]> {
    try {
      const data = await this.getCompetitionSearchPayload(season_id);
      return toCompetitionListFromSearchResponseLegacy(data);
    } catch (error) {
      console.error('[FFB Service] getCompetitionsForResults failed:', error);
      return [];
    }
  }

  async getCompetitions(season_id: string): Promise<Competition_V2[]> {
    try {
      const data = await this.getCompetitionSearchPayload(season_id);
      return toCompetitionListFromSearchResponse(data);
    } catch (error) {
      console.error('[FFB Service] getCompetitions failed:', error);
      return [];
    }
  }

  async getCompetitionsByOrganization(season_id: string, organizationId: string): Promise<Competition_V2[]> {
    try {
      const data = await this.getCompetitionSearchPayload(season_id, organizationId);
      return toCompetitionListFromSearchResponse(data);
    } catch (error) {
      console.error('[FFB Service] getCompetitionsByOrganization failed:', error);
      return [];
    }
  }

  async getEntity(label: string): Promise<Entity_V2[]> {
    try {
      await this.ensureConfigReady();
      const restOperation = get({
        apiName: this.API_NAME,
        path: this.buildPath(FFB_ENDPOINTS.entitySearch),
        options: this.withTraceHeaders({
          queryParams: {
            active: '1',
            label,
          }
        })
      });
      const { body } = await restOperation.response;
      const data = await body.json();
      return toEntityV2List(data);
    } catch (error) {
      console.error('[FFB Service] getEntity failed:', error);
      return [];
    }
  }

  async getCompetitionResults(competition_id: string, organization_id: string): Promise<CompetitionTeam[]> {
    try {
      await this.ensureConfigReady();
      const restOperation = get({
        apiName: this.API_NAME,
        path: this.buildPath(FFB_ENDPOINTS.finalRanking),
        options: this.withTraceHeaders({
          queryParams: {
            competition_id: competition_id,
            organization_id: organization_id
          }
        })
      });
      const { body } = await restOperation.response;
      const data = await body.json();
      return toCompetitionTeamList(data);
    } catch (error) {
      console.error('[FFB Service] getCompetitionResults failed:', error);
      return [];
    }
  }

  async getSessionRanking(sessionId: number, simultaneousId?: number): Promise<SessionRankingEntry[]> {
    try {
      await this.ensureConfigReady();
      const queryParams: Record<string, string> = { session_id: String(sessionId) };
      if (simultaneousId) queryParams['simultaneous_id'] = String(simultaneousId);
      const restOperation = get({
        apiName: this.API_NAME,
        path: this.buildPath(FFB_ENDPOINTS.sessionRanking),
        options: this.withTraceHeaders({ queryParams })
      });
      const { body } = await restOperation.response;
      const data = await body.json() as any;
      const count = Array.isArray(data) ? data.length : (data?.items?.length ?? 0);
      console.debug(`[FFB] getSessionRanking(${sessionId}): ${count} entries`);
      return toSessionRankingList(data);
    } catch (error: any) {
      if ((error?.status || error?.statusCode) !== 404) {
        console.warn(`[FFB] getSessionRanking(${sessionId}) failed:`, error?.message || error);
      }
      return [];
    }
  }

  async getSessionRankingAsTeams(sessions: {
    id: number;
    simultaneousId: number | null;
    rankingKind?: 'session' | 'round';
  }[]): Promise<CompetitionTeam[]> {
    const allEntries: SessionRankingEntry[] = [];
    for (const s of sessions) {
      const entries = s.rankingKind === 'round'
        ? await this.getRoundRanking(s.id)
        : await this.getSessionRanking(s.id);
      allEntries.push(...entries);
    }
    return sessionRankingToCompetitionTeams(allEntries);
  }

  async getRoundRanking(roundId: number): Promise<SessionRankingEntry[]> {
    try {
      await this.ensureConfigReady();
      const restOperation = get({
        apiName: this.API_NAME,
        path: this.buildPath(FFB_ENDPOINTS.roundRanking),
        options: this.withTraceHeaders({
          queryParams: { round_id: String(roundId) }
        })
      });
      const { body } = await restOperation.response;
      const data = await body.json();
      const count = Array.isArray(data) ? data.length : ((data as any)?.items?.length ?? 0);
      console.debug(`[FFB] getRoundRanking(${roundId}): ${count} entries`);
      return toSessionRankingList(data);
    } catch (error: any) {
      if ((error?.status || error?.statusCode) !== 404) {
        console.warn(`[FFB] getRoundRanking(${roundId}) failed:`, error?.message || error);
      }
      return [];
    }
  }

  async getGroupSessions(groupId: number): Promise<any[]> {
    try {
      await this.ensureConfigReady();
      const restOperation = get({
        apiName: this.API_NAME,
        path: this.buildPath(FFB_ENDPOINTS.groupSessions),
        options: this.withTraceHeaders({
          queryParams: { group_id: String(groupId) }
        })
      });
      const { body } = await restOperation.response;
      const data = await body.json();
      return Array.isArray(data) ? data : [];
    } catch (error) {
      console.error('[FFB Service] getGroupSessions failed:', error);
      return [];
    }
  }

  // Returns the latest published ranking target from a group's groupSessions
  async getSessionIdFromGroup(groupId: number): Promise<number | null> {
    const r = await this.getSessionWithDateFromGroup(groupId);
    return r?.id ?? null;
  }

  // For multi-round competitions, the last published round exposes the cumulative final ranking.
  async getSessionWithDateFromGroup(groupId: number): Promise<{
    id: number;
    date: string | null;
    simultaneousId: number | null;
    rankingKind: 'session' | 'round';
  } | null> {
    const sessions = await this.getGroupSessions(groupId);
    // Only consider sessions with published ranking — hasResult and resultImportDate are on the nested session object
    const hasRanking = (s: any) =>
      s.session?.hasResult === true && s.session?.resultImportDate != null;
    const withResult = sessions.filter(hasRanking);
    // No published results for this group — nothing to rank
    if (withResult.length === 0) return null;
    // console.log(`[getSessionWithDateFromGroup] group=${groupId} total=${sessions.length} withRanking=${withResult.length} — scoring=${withResult[0]?.session?.rankingScoringType ?? '?'}`);
    const latest = withResult.reduce((best: any, s: any) => {
      if (!s.date) return best;
      if (!best || new Date(s.date) > new Date(best.date)) return s;
      return best;
    }, null);
    if (!latest?.session?.id) return null;
    const date: string | null =
      latest.resultImportDate ??
      latest.session?.resultImportDate ??
      latest.date ??
      null;
    const simultaneousId: number | null =
      latest.session?.simultaneousId ??
      latest.simultaneousId ??
      null;
    const lastPublishedRound = Array.isArray(latest.session?.rounds)
      ? latest.session.rounds
          .filter((round: any) => round?.hasResult === true && Number.isSafeInteger(round?.id))
          .reduce((last: any, round: any) =>
            !last || Number(round.number ?? 0) > Number(last.number ?? 0) ? round : last, null)
      : null;

    return lastPublishedRound
      ? { id: lastPublishedRound.id, date, simultaneousId, rankingKind: 'round' }
      : { id: latest.session.id, date, simultaneousId, rankingKind: 'session' };
  }

  async getCompetitionPhases(competition_id: string, organization_id: string): Promise<CompetitionPhases | null> {
    try {
      await this.ensureConfigReady();
      const restOperation = get({
        apiName: this.API_NAME,
        path: this.buildPath(FFB_ENDPOINTS.phases),
        options: this.withTraceHeaders({
          queryParams: {
            competition_id: competition_id,
            organization_id: organization_id
          }
        })
      });
      const { body } = await restOperation.response;
      const data = await body.json();
      return toCompetitionPhases(data);
    } catch (error) {
      console.error('[FFB Service] getCompetitionPhases failed:', error);
      return null;
    }
  }

  async getCompetitionDivisionResults(competitionId: string, seasonId: string): Promise<CompetitionResultStade_V2[]> {
    try {
      await this.ensureConfigReady();
      const restOperation = get({
        apiName: this.API_NAME,
        path: this.buildPath(`${FFB_ENDPOINTS.competitionDivisionResults}/${competitionId}`),
        options: this.withTraceHeaders({
          queryParams: {
            seasonId: seasonId,
          }
        })
      });
      const { body } = await restOperation.response;
      const data = await body.json();
      return toCompetitionResultStades(data);
    } catch (error) {
      console.error('[FFB Service] getCompetitionDivisionResults failed:', error);
      return [];
    }
  }

  private formatDateYYYYMMDD(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
    }

}
