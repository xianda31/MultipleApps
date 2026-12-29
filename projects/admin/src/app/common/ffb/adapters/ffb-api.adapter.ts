import { Competition, CompetitionOrganization, CompetitionPhases, CompetitionSeason, CompetitionTeam, CompetitionResultStade_V2, Competition_V2, Entity_V2, Player, SessionRankingEntry, SessionRankingPlayer } from '../../../back/competitions/competitions.interface';
import { ClubMember } from '../interface/club-member.interface';
import { RegisteredTeam, TournamentTeams, Tournament } from '../interface/tournament.interface';
import { FFB_Season } from '../interface/ffb-season.interface';
import { PersonV2 } from '../interface/person-v2.interface';
import { PersonV2Ranking } from '../interface/person-v2.interface';
import {
  ApiCompetitionDto,
  ApiCompetitionSearchResponseDto,
  ApiCompetitionDivisionResultDto,
  ApiEntitySearchResponseDto,
  ApiFfbSeasonDto,
  ApiCompetitionOrganizationDto,
  ApiCompetitionPhasesDto,
  ApiCompetitionSeasonDto,
  ApiCompetitionTeamDto,
  ApiTournamentTeamsDto,
} from '../contracts/ffb-api.contracts';
import { normalizeGender } from '../../utils/gender.util';

function asArray<T>(payload: unknown): T[] {
  return Array.isArray(payload) ? (payload as T[]) : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function toTeamPlayer(raw: unknown): RegisteredTeam['players'][number] {
  const player = isRecord(raw) ? raw : {};
  const seasonRaw = isRecord(player['season']) ? player['season'] : {};
  const rankingRaw = isRecord(seasonRaw['ranking']) ? seasonRaw['ranking'] : {};

  return {
    id: asNumber(player['id'], 0),
    ffbId: asNumber(player['ffbId'], 0),
    migrationId: asNumber(player['migrationId'], 0),
    firstName: asString(player['firstName'], ''),
    lastName: asString(player['lastName'], '').toUpperCase(),
    season: {
      id: asNumber(seasonRaw['id'], 0),
      ranking: {
        ic: asNumber(rankingRaw['ic'], 0),
        iv: asNumber(rankingRaw['iv'], 0),
        pe: asNumber(rankingRaw['pe'], 0),
        pec: asNumber(rankingRaw['pec'], 0),
        pp: asNumber(rankingRaw['pp'], 0),
        ppc: asNumber(rankingRaw['ppc'], 0),
      },
    },
  };
}

function toRegisteredTeam(raw: unknown): RegisteredTeam {
  const item = isRecord(raw) ? raw : {};
  const currentTeamEntry = isRecord(item['currentTeamEntry']) ? item['currentTeamEntry'] : {};
  return {
    id: asNumber(item['id'], 0),
    iv: asNumber(item['iv'], 0),
    players: asArray<unknown>(item['players']).map(toTeamPlayer),
    tournamentRegistrationId: asNumber(currentTeamEntry['id'], 0),
  };
}

/**
 * Capitalize text: uppercase first letter after each space or dash.
 * Handles compound names and accents (François, Jean-Claude, Marie France)
 */
function capitalize(text: string): string {
  if (!text) return text;
  return text
    .toLowerCase()
    .split(/(\s+|-)/g)  // Split while preserving delimiters
    .map(part => /^[\s-]+$/.test(part) ? part : (part.charAt(0).toUpperCase() + part.slice(1)))
    .join('');
}

function toTournamentV2(raw: unknown): Tournament {
  const groupSession: any = isRecord(raw) ? raw : {};
  const session: any = isRecord(groupSession.session) ? groupSession.session : {};

  const isoDate = asString(groupSession.date, '');

  return {
    id: asNumber(groupSession.id, 0),
    date: isoDate,
    title: asString(session.label, 'Tournoi'),
    entryCount: asNumber(groupSession.entryCount, 0),
    isolatedPlayerCount: typeof groupSession.isolatedPlayerCount === 'number'
      ? groupSession.isolatedPlayerCount
      : undefined,
    ivPlayerMax: typeof groupSession.ivPlayerMax === 'number'
      ? groupSession.ivPlayerMax
      : undefined,
    moment: asString(groupSession.moment, ''),
    location: asString(groupSession.location, ''),
    maxTeamCount: asNumber(groupSession.maxTeamCount, 0),
    expectedBoardCount: asNumber(groupSession.expectedBoardCount, 0),
  };
}

/**
 * Convert FFB V2 paginated GroupSession response to minimal Tournament[] interface
 * Handles: { items: GroupSession[], pagination: {...} }
 */
export function toTournamentV2List(payload: unknown): Tournament[] {
  const boxedPayload: any = isRecord(payload) ? payload : {};
  const items = asArray<unknown>(boxedPayload.items);
  return items.map((item: unknown) => toTournamentV2(item));
}

export function toCompetitionSeasonList(payload: unknown): CompetitionSeason[] {
  return asArray<ApiCompetitionSeasonDto>(payload).map((dto) => ({ ...dto })) as CompetitionSeason[];
}

export function toCompetitionSeason(payload: unknown): CompetitionSeason | null {
  if (!payload || typeof payload !== 'object') {
    return null;
  }
  return payload as unknown as ApiCompetitionSeasonDto as unknown as CompetitionSeason;
}

export function toFfbSeason(payload: unknown): FFB_Season | null {
  if (!isRecord(payload)) {
    return null;
  }

  const dto = payload as unknown as ApiFfbSeasonDto;
  return {
    id: asNumber((dto as any)?.id, 0),
    label: asString((dto as any)?.label, asString((payload as any)?.name, '')),
    startDate: asString((dto as any)?.startDate, asString((payload as any)?.start_date, '')),
    endDate: asString((dto as any)?.endDate, asString((payload as any)?.end_date, '')),
  };
}

export function toFfbSeasonList(payload: unknown): FFB_Season[] {
  const boxed = isRecord(payload) ? payload : {};
  const items = Array.isArray((boxed as any).items)
    ? asArray<unknown>((boxed as any).items)
    : asArray<unknown>(payload);

  return items
    .map((item) => toFfbSeason(item))
    .filter((season): season is FFB_Season => season !== null);
}

export function toCompetitionOrganizationList(payload: unknown): CompetitionOrganization[] {
  return asArray<ApiCompetitionOrganizationDto>(payload).map((dto) => ({ ...dto })) as CompetitionOrganization[];
}

export function toCompetitionList(payload: unknown): Competition[] {
  return asArray<ApiCompetitionDto>(payload) as unknown as Competition[];
}

export function toCompetitionListFromSearchResponse(payload: unknown): Competition_V2[] {
  const maybeItems = isRecord(payload) ? (payload as Record<string, unknown>)['items'] : [];
  const items = asArray<any>(maybeItems);

  return items.map((item: any) => {
    const competition = isRecord(item?.competition) ? item.competition : {};
    const division = isRecord(item?.division) ? item.division : {};
    return {
      id: asNumber(item?.id, asNumber(competition?.id, 0)), // item.id = unique result entry per season+division (e.g. 41 for Mixte/2 Division de Ligue)
      competitionId: asNumber(competition?.id, asNumber(item?.id, 0)), // competition template id (e.g. 7 for Mixte/2, for orgMap lookup)
      label: asString(competition?.label, ''),
      division: asString(division?.label, 'Aucune Division'),
    } satisfies Competition_V2;
  });
}

export function toCompetitionResultStades(payload: unknown): CompetitionResultStade_V2[] {
  if (!isRecord(payload)) {
    return [];
  }

  const dto = payload as unknown as ApiCompetitionDivisionResultDto;
  const stades = asArray<any>((dto as any).stades);

  return stades.map((stade: any) => {
    const organization = isRecord(stade?.organization) ? stade.organization : {};
    const groupment = isRecord(stade?.groupment) ? stade.groupment : {};
    const phases = asArray<any>(stade?.phases);

    return {
      groupement: {
        id: asNumber(groupment?.id, asNumber(organization?.id, 0)),
        name: asString(groupment?.name, asString(groupment?.label, asString(organization?.name, asString(organization?.label, '')))),
        type: asString(groupment?.type, asString(organization?.type, '')),
      },
      name: asString(organization?.name, asString(groupment?.name, asString(organization?.label, asString(groupment?.label, '')))),
      phases: phases.map((phase: any) => {
        const groups = asArray<any>(phase?.groups);
        return {
          label: asString(phase?.label, ''),
          hasResult: !!stade?.hasResult,
          simultaneous: !!phase?.simultaneous,
          groups: groups.map((group: any) => ({
            id: asNumber(group?.id, 0),
            label: asString(group?.label, ''),
            resultCount: asNumber(group?.resultCount, 0),
            organizationId: asNumber(
              group?.groupment?.id ?? group?.groupement?.id ?? group?.organization?.id ?? group?.organizationId,
              0
            ) || undefined,
          })),
        };
      }),
    } as CompetitionResultStade_V2;
  });
}

export function toCompetitionListFromSearchResponseLegacy(payload: unknown): Competition[] {
  const maybeItems = isRecord(payload) ? (payload as Record<string, unknown>)['items'] : [];
  const items = asArray<any>(maybeItems);

  return items.map((item: any) => {
    const division = isRecord(item?.division) ? item.division : {};
    const competition = isRecord(item?.competition) ? item.competition : {};

    return {
      id: asNumber(item?.id, asNumber(competition?.id, 0)), // item.id = unique result entry per season+division
      label: asString(competition?.label, asString(item?.label, '')), // v2: label is in item.competition.label
      season_id: 0,
      previous_season_id: null,
      pe_bonus_process_duration: null,
      pe_bonus_process_enabled: false,
      simultaneous_code: null,
      organization_id: 0,
      division: {
        id: asNumber(division?.id, 0),
        label: asString(division?.label, 'Aucune Division'),
      },
      calculation_date: null,
      family: {
        id: asNumber(competition?.id, 0),
        label: asString(competition?.label, ''),
        is_ko: false,
      },
      type: {
        id: 0,
        label: 'Fédérale',
        code: 'federal',
      },
      format: {
        id: 0,
        label: '',
        code: '',
      },
      festival: null,
      archive_date: null,
      allGroupsProbated: typeof item?.allGroupsProbated === 'boolean'
        ? item.allGroupsProbated
        : undefined,
      subscription_type: null,
      is_paid: false,
      billing_date: null,
      billing_docdate: null,
      nb_phases: 0,
      nb_simultaneous_phases: 0,
    } as Competition;
  });
}

export function toEntityV2List(payload: unknown): Entity_V2[] {
  const boxedPayload: ApiEntitySearchResponseDto | Record<string, unknown> = isRecord(payload)
    ? (payload as Record<string, unknown>)
    : { items: [] };
  const items = asArray<any>((boxedPayload as any).items);

  return items.map((item: any) => ({
    label: asString(item?.label, ''),
    ffbCode: asString(item?.ffbCode, ''),
    id: asNumber(item?.id, 0),
    type: asString(item?.type, 'zone') as Entity_V2['type'],
  }));
}

export function toCompetitionTeamList(payload: unknown): CompetitionTeam[] {
  return asArray<ApiCompetitionTeamDto>(payload) as unknown as CompetitionTeam[];
}

export function toSessionRankingList(payload: unknown): SessionRankingEntry[] {
  // paginate=true returns { items: [...], pagination: {...} }; plain array otherwise
  if (isRecord(payload) && Array.isArray((payload as any).items)) {
    return asArray<SessionRankingEntry>((payload as any).items);
  }
  return asArray<SessionRankingEntry>(payload);
}

/** Aggregate session ranking entries (potentially from multiple sessions) into CompetitionTeam list. */
export function sessionRankingToCompetitionTeams(entries: SessionRankingEntry[]): CompetitionTeam[] {
  if (!entries.length) return [];

  const byTeam = new Map<number, SessionRankingEntry[]>();
  for (const entry of entries) {
    const tid = entry.team.id;
    if (!byTeam.has(tid)) byTeam.set(tid, []);
    byTeam.get(tid)!.push(entry);
  }

  return Array.from(byTeam.values()).map(teamEntries => {
    const last = teamEntries[teamEntries.length - 1];
    const totalPe = teamEntries.reduce((s, e) => s + (e.pe ?? 0), 0);
    const totalPeBonus = teamEntries.reduce((s, e) => s + (e.peBonus ?? 0), 0);
    const sessionsPlayed = teamEntries.length;

    const team = last.team;
    const rawPlayers: SessionRankingPlayer[] = [
      team.player1, team.player2, team.player3, team.player4,
      team.player5, team.player6, team.player7, team.player8,
    ].filter((p): p is SessionRankingPlayer => p !== null);

    const playerCount = rawPlayers.length || 1;
    const players: Player[] = rawPlayers.map(p => ({
      id: p.id,
      gender: p.gender,
      license_number: String(p.ffbId),
      firstname: p.firstName ?? '',
      lastname: (p.lastName ?? '').toUpperCase(),
      nb_deals_played: sessionsPlayed,
      pp: 0,
      pp_bonus: 0,
      pe: totalPe / playerCount,
      pe_bonus: totalPeBonus / playerCount,
      pp_extra: 0,
      pe_extra: 0,
      is_ic_used: false,
    }));

    return {
      team_id: team.id,
      team_iv: 0,
      team_name: team.label,
      rank: last.rank,
      theorical_rank: last.theoreticalRank ?? last.rank,
      is_ic_used: false,
      totalScore: last.totalScore,
      players,
    } as CompetitionTeam;
  });
}

export function toCompetitionPhases(payload: unknown): CompetitionPhases | null {
  if (!payload || typeof payload !== 'object') {
    return null;
  }
  return payload as unknown as ApiCompetitionPhasesDto as unknown as CompetitionPhases;
}


/**
 * Extract ClubMembers from FFB V2 paginated API response
 * FFB V2 returns { items: ClubMember[], pagination: {...} }
 * Keep only fields required by the app (avoid leaking full FFB payload)
 */
export function toClubMemberList(payload: unknown): ClubMember[] {
  // Handle FFB V2 paginated response: { items: ClubMember[], pagination: {...} }
  let members: unknown[] = [];
  if (isRecord(payload) && Array.isArray((payload as any).items)) {
    members = asArray<unknown>((payload as any).items);
  } else {
    members = asArray<unknown>(payload);
  }

  // Normalize and project to the strict ClubMember shape only.
  return members.map((raw: unknown) => {
    const member = isRecord(raw) ? raw : {};
    const club = isRecord(member['club']) ? member['club'] : {};
    const committee = isRecord(club['committee']) ? club['committee'] : {};
    const zone = isRecord(committee['zone']) ? committee['zone'] : {};
    const season = isRecord(member['season']) ? member['season'] : {};
    const ranking = isRecord(season['ranking']) ? season['ranking'] : undefined;
    const mainRegistration = isRecord(member['mainRegistration']) ? member['mainRegistration'] : {};
    const licence = [member['licence'], member['licensee'], member['clubLicensee']]
      .find((value) => typeof value === 'boolean') as boolean | undefined;

    return {
      id: asNumber(member['id'], 0),
      license_number: asNumber(member['ffbId'], 0).toString().padStart(8, '0'),
      firstName: capitalize(asString(member['firstName'], '').trim()),
      lastName: asString(member['lastName'], '').trim().toUpperCase(),
      gender: normalizeGender(asString(member['gender'], '').trim()),
      birthdate: asString(member['birthdate'], ''),
      licence: licence ?? false,
      club: {
        id: asNumber(club['id'], 0),
        ffbCode: asString(club['ffbCode'], ''),
        name: asString(club['name'], ''),
        label: asString(club['label'], ''),
        type: asString(club['type'], ''),
        committee: {
          id: asNumber(committee['id'], 0),
          label: asString(committee['label'], ''),
          zone: {
            id: asNumber(zone['id'], 0),
            label: asString(zone['label'], ''),
          },
        },
      },
      season: {
        id: asNumber(season['id'], 0),
        category: asString(season['category'], ''),
        ranking: ranking
          ? {
              ic: asNumber(ranking['ic'], 0),
              iv: asNumber(ranking['iv'], 0),
              pe: asNumber(ranking['pe'], 0),
              pp: asNumber(ranking['pp'], 0),
            }
          : undefined,
      },
      mainRegistration: {
        free: !!mainRegistration['free'],
        createdAt: asString(mainRegistration['createdAt'], ''),
      },
    } satisfies ClubMember;
  });
}

export function toTournamentTeams(payload: unknown): TournamentTeams | null {
  if (!payload || typeof payload !== 'object') {
    return null;
  }
  return payload as unknown as ApiTournamentTeamsDto as unknown as TournamentTeams;
}

export function toTournamentTeamsFromV2(
  payload: unknown,
  groupSessionId: string,
  tournament?: any
): TournamentTeams {
  const response: any = isRecord(payload) ? payload : {};
  const items = asArray<unknown>(response.items).map(toRegisteredTeam);
  const pagination = isRecord(response.pagination) ? response.pagination : undefined;

  // Extract metadata from tournament or create defaults
  const date = tournament?.date || '';
  const tournamentName = asString(
    tournament?.title,
    asString(tournament?.description,
    asString(tournament?.tournament_name, asString(tournament?.session_name, ''))
    )
  );
  const isolatedPlayerCount = typeof tournament?.isolatedPlayerCount === 'number'
    ? tournament.isolatedPlayerCount
    : undefined;
  const ivPlayerMax = typeof tournament?.ivPlayerMax === 'number'
    ? tournament.ivPlayerMax
    : undefined;

  return {
    tournament: {
      id: asNumber(parseInt(groupSessionId, 10), 0),
      date,
      title: tournamentName,
      entryCount: typeof tournament?.entryCount === 'number' ? tournament.entryCount : items.length,
      isolatedPlayerCount,
      ivPlayerMax,
      moment: typeof tournament?.moment === 'string' ? tournament.moment : undefined,
      location: typeof tournament?.location === 'string' ? tournament.location : undefined,
      maxTeamCount: typeof tournament?.maxTeamCount === 'number' ? tournament.maxTeamCount : undefined,
      expectedBoardCount: typeof tournament?.expectedBoardCount === 'number' ? tournament.expectedBoardCount : undefined,
    },
    items,
    pagination: pagination
      ? {
          total_pages: asNumber(pagination.total_pages, 1),
          total_items: asNumber(pagination.total_items, items.length),
          current_page: asNumber(pagination.current_page, 1),
        }
      : undefined,
  };
}

/**
 * Extract person info from FFB V2 /ffb/person response
 */
export function toPersonV2(payload: unknown): PersonV2 | null {
  if (!isRecord(payload)) return null;

  const ffbId = asNumber(payload['ffbId'], 0);
  if (!ffbId) {
    console.warn('[FFB Adapter] toPersonV2: ffbId missing or 0', payload);
    return null;
  }

  const address: any = isRecord(payload['address']) ? payload['address'] : {};
  const phone1: any = isRecord(payload['phone1']) ? payload['phone1'] : null;
  const season: any = isRecord(payload['season']) ? payload['season'] : {};
  const ranking: any = isRecord(season['ranking']) ? season['ranking'] : null;

  const personRanking: PersonV2Ranking | null = ranking
    ? {
        ic: asNumber(ranking['ic'], 0),
        iv: asNumber(ranking['iv'], 0),
        pe: asNumber(ranking['pe'], 0),
        pec: asNumber(ranking['pec'], 0),
        pp: asNumber(ranking['pp'], 0),
        ppc: asNumber(ranking['ppc'], 0),
      }
    : null;

  return {
    license_number: ffbId.toString().padStart(8, '0'),
    firstName: asString(payload['firstName'], ''),
    lastName: asString(payload['lastName'], '').toUpperCase(),
    email: asString(payload['email'], ''),
    address: asString(address['address'], ''),
    city: asString(address['city'], ''),
    phone: phone1 ? asString(phone1['number'], '') : null,
    seasonCategory: asString(season['category'], ''),
    ranking: personRanking,
  };
}
