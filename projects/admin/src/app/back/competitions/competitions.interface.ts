import { MemberGender } from '../../common/interfaces/member.interface';

// Libellés de divisions pour les compétitions
export const COMPETITION_DIVISIONS: string[] = ['Division de Ligue', 'Expert', 'Performance', 'Challenge', 'Espérance','Interclubs','Autres'];
export const COMPETITION_DIVISION_LABELS: { [key: string]: string } = {
  'Division de Ligue': 'Division de Ligue',
  'Expert': 'Expert',
  'Performance': 'Performance',
  'Challenge': 'Challenge',
  'Espérance': 'Espérance',
  'Interclubs': 'Interclubs',
  'Autres': 'Autres'
};
// Configuration des préférences compétitions
export enum COMPETITION_LEVELS {
  Comite = 'comite',
  Ligue = 'ligue',
  National = 'national'
}


// export const COMPETITION_LEVELS_LABELS: { [key in CompetitionsLevels]: string } = {
//   [CompetitionsLevels.Comite]: 'Comité',
//   [CompetitionsLevels.Ligue]: 'Ligue',
//   [CompetitionsLevels.National]: 'National'
// };


// API FFB Competition interfaces


export interface CompetitionResults {
  competition: Competition;
  teams: CompetitionTeam[];
  // additional fields for service use
  calculation_date?: string | null;
}

export interface CompetitionResultsMap {
  [competitionId: number]: CompetitionResults[];
}
export interface Player {
  id: number;
  gender: MemberGender;
  license_number: string;
  firstname: string;
  lastname: string;
  nb_deals_played: number;
  pp: number;
  pp_bonus: number;
  pe: number;
  pe_bonus: number;
  pp_extra: number;
  pe_extra: number;
  is_ic_used: boolean;
  // additional fields for service use
  is_member?: boolean;
}

export interface CompetitionTeam {
  team_id: number;
  team_iv: number;
  team_name: string;
  rank: number;
  theorical_rank: number;
  is_ic_used: boolean;
  players: Player[];
  // additional fields for service use
  totalScore?: number;
  pe_pourcentage?: number;
  weighted_rank?: number;
}

export interface CompetitionOrganization {
  id: number;
  label: string;
  ffbCode?: string;
  type: string;
  subordinate_id: number;
  organization_code: string;
  has_realbridge_tournament: boolean;
  has_funbridge_tournament: boolean;
  is_club_digital: boolean;
  can_renew_member: boolean;
  can_renew_external_member: boolean;
  email_renew_member: string | null;
}

export interface CompetitionSeason {
  id: number;
  name: string;
  start_date: string;
  end_date: string;
  block_date: string | null;
  is_current: boolean;
  block_license_creation_date: string | null;
  is_easi: boolean;
  is_license_creation_forbidden: boolean;
  can_bypass_blocking: boolean;
}

export interface Competition_V2 {
  id: number;          // item.id — unique per season+division (used for getCompetitionDivisionResults)
  competitionId: number; // competition.id — template id (used for orgMap lookup)
  label: string;
  division: string;
  stades?: CompetitionResultStade_V2[];
}

export interface CompetitionResultGroup_V2 {
  id: number;
  label: string;
  resultCount: number;
  organizationId?: number; // org/comité this group belongs to, if provided by the API
}

export interface CompetitionResultPhase_V2 {
  label: string;
  hasResult: boolean;
  simultaneous: boolean;
  groups: CompetitionResultGroup_V2[];
}

export interface CompetitionResultStade_V2 {
  groupement?: {
    id: number;
    name: string;
    type: string;
  };
  name: string;
  phases: CompetitionResultPhase_V2[];
}

export interface Entity_V2 {
  label: string;
  ffbCode: string;
  id: number;
  type: 'federation' | 'committee' | 'league' | 'zone';
}

export interface Competition {
  id: number;
  label: string;
  season_id: number;
  previous_season_id: number | null;
  pe_bonus_process_duration: number | null;
  pe_bonus_process_enabled: boolean;
  simultaneous_code: string | null;
  organization_id: number;
  organization_type?: string; // persisted so front mode needs no entity API call
  // additional fields for service use
  cumulated_pe_percentage?: number;
  assigned_division?: string;
  assigned_label?: string;
  session_id?: number;
  group_label?: string;

  division: {
    id: number;
    label: string;
  };
  calculation_date?: string | null;
  family: {
    id: number;
    label: string;
    is_ko: boolean;
  };
  type: {
    id: number;
    label: string;
    code: string;
  };
  format: {
    id: number;
    label: string;
    code: string;
  };
  festival: any | null;
  archive_date: string | null;
  allGroupsProbated?: boolean;
  subscription_type: string | null;
  is_paid: boolean;
  billing_date: string | null;
  billing_docdate: string | null;
  nb_phases: number;
  nb_simultaneous_phases: number;
}

// Détail d'une compétition avec phases / groupes / séances (structure retournée par l'API)
export interface CompetitionPhases {
  id: number;
  season_id: number;
  season_label: string;
  subscription_type: string | null;
  name: string;
  archive_date: string | null;
  competition_id: number;
  competition_label: string;
  is_over_two_season: boolean;
  organization_id: number;
  parent_subordinate_id: number | null;
  organization_code: string;
  organization_name: string;
  has_group_paid: boolean;
  pe_bonus_process_duration: number | null;
  pe_bonus_process_enabled: boolean;
  simultaneous_code: string | null;
  division: {
    id: number;
    label: string;
  };
  festival: any | null;
  family: {
    id: number;
    label: string;
    is_ko: boolean;
  };
  type: {
    id: number;
    label: string;
    code: string;
  };
  format: {
    id: number;
    label: string;
    code: string;
  };
  phases: CompetitionPhase[];
  allGroupsProbated: boolean;
  is_paid: boolean;
  billing_date: string | null;
  billing_docdate: string | null;
  calculation_date: string | null;
  discount: number;
  // parfois renvoyé comme 0/1
  is_ic_used: number | boolean;
  has_realbridge: boolean;
  has_points: boolean;
}

export interface CompetitionPhase {
  id: number;
  name: string;
  application_deadline: string | null;
  min_date_publication: string | null;
  is_simultaneous: boolean;
  is_ko: boolean;
  is_second_chance: boolean;
  is_for_loser: boolean;
  simultaneous_calcul_mode_id: number | null;
  groups: CompetitionPhaseGroup[];
}

export interface CompetitionPhaseGroup {
  id: number;
  name: string;
  team_max_number: number;
  application_deadline: string | null;
  sessions: CompetitionPhaseSession[];
  nb_sections: number;
  nb_rounds: number;
  nb_deals_per_round: number;
  nb_qualified: number;
  comments: string | null;
  serpentin: number;
  nb_halftime: number;
  nb_deals_per_halftime: number;
  type_id: number;
  type_code: string;
  type_label: string;
  is_probated: boolean;
  iv_min: number | null;
  has_teams: number;
  has_teams_who_played: number;
  serpentin_generated: boolean;
  pool_game_generated: boolean;
  parent_group_id: number | null;
  is_for_loser: boolean;
  is_second_chance: boolean;
  pe_weight: number;
  calculation_date: string | null;
  probation_date: string | null;
  has_convocation: boolean;
  convocation_sent: boolean;
  has_not_played: boolean;
  has_no_mailing: boolean;
  simultaneous_organization_id: number | null;
  results: {
    played: number;
    total: number;
  };
  tournament_place: {
    id: number;
    code: string;
    label: string;
  } | null;
  has_price: boolean;
  is_qualification_group: boolean;
}

export interface CompetitionPhaseSession {
  id: number;
  group_id: number;
  label: string;
  date: string | null;
  place: string | null;
  mail_sent: boolean;
  is_date_deadline: boolean;
  import_result_date: string | null;
  has_realbridge: boolean;
  moment_id: number | null;
}

// FFB V2 results/sessions/{id}/ranking
export interface SessionRankingPlayer {
  id: number;
  ffbId: number;
  firstName: string;
  lastName: string;
  gender: 'M' | 'F';
  club: string | null;
  migrationId: number;
}

export interface SessionRankingTeam {
  id: number;
  label: string;
  orientation: 'NS' | 'EW';
  player1: SessionRankingPlayer;
  player2: SessionRankingPlayer;
  player3: SessionRankingPlayer | null;
  player4: SessionRankingPlayer | null;
  player5: SessionRankingPlayer | null;
  player6: SessionRankingPlayer | null;
  player7: SessionRankingPlayer | null;
  player8: SessionRankingPlayer | null;
  section: string;
  startTableNumber: number | null;
}

export interface SessionRankingEntry {
  id: number;
  rank: number;
  sessionScore: number;
  totalScore: number;
  section: string;
  tableNumber: number;
  orientation: 'NS' | 'EW';
  team: SessionRankingTeam;
  carryOver: number | null;
  ffbclubnetId: number | null;
  handicapPercentage: number | null;
  pe: number | null;
  peBonus: number | null;
  rankWithoutHandicap: number | null;
  scoreHandicap: number | null;
  scorePenalty: number | null;
  simultaneousId: number | null;
  theoreticalRank: number | null;
  totalBonus: number | null;
  totalScoreWithoutHandicap: number | null;
}

