import { Injectable } from '@angular/core';
import { BehaviorSubject, finalize, Observable, tap, switchMap, of, map, shareReplay } from 'rxjs';
import { Member, MemberLifecycleStatus } from '../interfaces/member.interface';
import { ToastService } from '../services/toast.service';
import { DBhandler } from './graphQL.service';
import { ClubMember } from '../ffb/interface/club-member.interface';
import { SystemDataService } from './system-data.service';
import { LEGACY_FFB_CLUB_IDENTITY } from '../../../../../../amplify/functions/shared/ffb-club-identity';

export enum MemberStatus {
  FFB_CLUB_ATTACHED = 'FFB_CLUB_ATTACHED',
  CLUB_LICENSEE = 'CLUB_LICENSEE',
  SYMPATHISANT = 'SYMPATHISANT',
  OUTSIDE_FFB_CLUB = 'OUTSIDE_FFB_CLUB',
  NON_ADHERENT = 'NON_ADHERENT',
}

export type MemberStatusCounters = {
  clubLicensees: number;
  sympathisants: number;
  ffbClubAttached: number;
  outsideFfbClub: number;
  nonAdherents: number;
};

export type FfbBaseReferences = ReadonlySet<number | string>;

type MemberOperation = {
  member?: string;
  values: { [key: string]: number };
};

@Injectable({
  providedIn: 'root'
})
export class MembersService {
  private readonly CLUB_LICENSE_NAME = 'Bridge Club de Saint Orens';
  private readonly LICENSED_STATUSES = ['duly_registered', 'promoted_only'];
  private _members!: Member[];
  private _members$: BehaviorSubject<Member[]> = new BehaviorSubject(this._members);
  private membersLoad$?: Observable<Member[]>;

  constructor(
    private toastService: ToastService,
    private dbHandler: DBhandler,
    private systemDataService: SystemDataService,
  ) { }


  listMembers(refresh = false): Observable<Member[]> {
    if (this._members && !refresh) {
      return this._members$.asObservable();
    }

    if (!this.membersLoad$) {
      this.membersLoad$ = this.dbHandler.listMembers().pipe(
        tap((members) => {
          this._members = [...members].sort((a, b) => a.lastname.localeCompare(b.lastname));
          this._members$.next(this._members);
        }),
        finalize(() => {
          this.membersLoad$ = undefined;
        }),
        shareReplay({ bufferSize: 1, refCount: false })
      );
    }

    return this.membersLoad$.pipe(
      switchMap(() => this._members$.asObservable())
    );
  }


  getMemberbyLicense(license_number: string): Member | null {
    return this._members.find((m) => m.license_number === license_number) || null;
  }

  getMemberbyName(name: string): Member | null {
    return this._members.find((m) => m.lastname + ' ' + m.firstname === name) || null;
  }

  getMember(id: string): Member {
    const found = this._members.find((m) => m.id === id);
    if (found) return found;
    console.warn(`MembersService.getMember: member with id ${id} not found in cache`);
    // return a placeholder Member to satisfy callers by construction
    return {
      id,
      gender: 'U',
      firstname: '',
      lastname: '',
      license_number: '',
      birthdate: '',
      city: '',
      email: '',
      phone_one: '',
      license_status: '',
      license_taken_at: '',
      membership_date: '',
      accept_mailing: false
    } as Member;
  }

  full_name(member: Member): string {
    return this.last_then_first_name(member);
  }

  last_then_first_name(member: Member): string {
    return `${member.lastname} ${member.firstname}`;
  }
  first_then_last_name(member: Member): string {
    return `${member.firstname} ${member.lastname}`;
  }

  async createMember(member: Member) {
    const { createdAt, updatedAt, id, ...member_input } = member;
    try {
      this.getLifecycleStatus(member);
      const newMember = await this.dbHandler.createMember(member_input);
      this.toastService.showSuccess('Membre créé', `${newMember.lastname} ${newMember.firstname}`);
      // Initialize cache if empty
      if (!this._members) {
        this._members = [];
      }
      this._members.push(newMember as Member);
      this._members = this._members.sort((a, b) => a.lastname.localeCompare(b.lastname))
      this._members$.next(this._members);
    }
    catch (errors) {
      if (Array.isArray(errors) && errors.length > 0 && typeof errors[0] === 'object' && errors[0] !== null && 'errorType' in errors[0]) {
        if ((errors[0] as any).errorType === 'Unauthorized') {
          this.toastService.showError('Gestion des membres', 'Vous n\'êtes pas autorisé à modifier une fiche adhérent');
          return Promise.reject('Unauthorized');
        }
      }
      this.toastService.showError('Gestion des membres', 'Une erreur est survenue lors de la modification de la fiche adhérent');
      return Promise.reject('Error updating member');

    }

  }

  async readMember(id: string): Promise<Member | null> {
    try {
      let member = await this.dbHandler.readMember(id);
      // if (member) {
      //   this._members = this._members.map((m) => m.id === id ? member : m);
      //   this._members$.next(this._members);
      // }
      return member;
    }
    catch (error) {
      console.error('Error reading member:', error);
      this.toastService.showError('Service adhérent', 'impossible de lire la fiche adhérent');
      return null;
    }

  }

  async searchMemberByEmail(email: string): Promise<Member | null> {
    return this.dbHandler.searchMemberByEmail(email);
  }

  async searchMemberByLicense(license_number: string): Promise<Member | null> {
    return this.dbHandler.searchMemberByLicense(license_number)
  }

  async updateMember(member: Member) {
    try {
      this.getLifecycleStatus(member);
      const newMember = await this.dbHandler.updateMember(member);
      this.toastService.showSuccess('Membre mis à jour', `${newMember.lastname} ${newMember.firstname}`);
      if (this._members) {      // could be not loaded yet
        this._members = this._members.map((m) => m.id === newMember.id ? newMember : m);
        this._members = this._members.sort((a, b) => a.lastname.localeCompare(b.lastname))
        this._members$.next(this._members);
      }
    }
    catch (errors) {
      console.error('[MembersService] updateMember failed', errors);
      if (Array.isArray(errors) && errors.length > 0 && typeof errors[0] === 'object' && errors[0] !== null && 'errorType' in errors[0]) {
        if ((errors[0] as any).errorType === 'Unauthorized') {
          this.toastService.showError('Gestion des membres', 'Vous n\'êtes pas autorisé à modifier une fiche adhérent');
          return Promise.reject('Unauthorized');
        }
      }
      this.toastService.showError('Gestion des membres', 'Une erreur est survenue lors de la modification de la fiche adhérent');
      return Promise.reject('Error updating member');
    }
  }

  async deleteMember(member: Member) {

    try {
      let done = await this.dbHandler.deleteMember(member.id)
      if (done) {
        this._members = this._members.filter((m) => m.id !== member.id);
        this._members$.next(this._members);
        this.toastService.showSuccess('Service adhérent', `${member.lastname} ${member.firstname} supprimé`);
      }
    }
    catch (errors) {
      if (Array.isArray(errors) && errors.length > 0 && typeof errors[0] === 'object' && errors[0] !== null && 'errorType' in errors[0]) {
        if ((errors[0] as any).errorType === 'Unauthorized') {
          this.toastService.showError('Gestion des membres', 'Vous n\'êtes pas autorisé à supprimer une fiche adhérent');
          return Promise.reject('Unauthorized');
        }
      }
      this.toastService.showError('Gestion des membres', 'Une erreur est survenue lors de la suppression de la fiche adhérent');
      return Promise.reject('Error deleting member');
    }
  }

// utilities

get_birthdays_this_month(): Observable<Member[]> {
    const now = new Date();
    const currentMonth = now.getMonth() + 1;

    return this.listMembers().pipe(
        map(members => members.filter(m => {
            if (m.birthdate) {
                const birthMonth = new Date(m.birthdate).getMonth() + 1;
                return birthMonth === currentMonth;
            }
            return false;
        }))
    );
  }
  get_birthdays_this_next_days(days_ahead: number): Observable<{ [key: string]: Member[]; }> {
    const now = new Date();
    const currentDay = now.getDate();
    const currentMonth = now.getMonth();
    const currentYear = now.getFullYear();
    
    return this.listMembers().pipe(
      map(members => members.filter(m => {
        if (!this.isActive(m)) return false;
        if (m.birthdate) {
          // Extract only YYYY-MM-DD to avoid timezone conversion issues
          const dateOnly = m.birthdate.split('T')[0]; // "1958-12-02"
          const [year, month, day] = dateOnly.split('-').map(Number);
          
          // Calculate day difference from today
          const birthdayDate = new Date(currentYear, month - 1, day);
          const todayDate = new Date(currentYear, currentMonth, currentDay);
          const daysDiff = Math.floor((birthdayDate.getTime() - todayDate.getTime()) / (1000 * 60 * 60 * 24));
          
          return daysDiff >= 0 && daysDiff <= days_ahead;
        }
        return false;
      })),
      map(filteredMembers => {
        const grouped: { [key: string]: Member[] } = {};
        filteredMembers.forEach(member => {
          const dateOnly = member.birthdate.split('T')[0];
          const [year, month, day] = dateOnly.split('-').map(Number);
          // Use format MM-DD for grouping
          const key = `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          if (!grouped[key]) {
            grouped[key] = [];
          }
          grouped[key].push(member);
        });
        return grouped;
      })
    );
  }

  /**
   * Convert IV (Index Value) to readable classification string
   * Symbols: ♠ (Pique), ♥ (Cœur), ♦ (Carreau), ♣ (Trèfle)
   * Examples: NVL (Nouveau Licencié), 4♣, 3♥, 2SA (Promotion), 1♠, 1N (Nationale)
   */
  iv_code(iv: number): string {
    // Define IV thresholds and their classifications
    const ivMap: { [key: number]: string } = {
      0: 'NC',      // Non classé
      20: 'NVL',    // Nouveau Licencié
      22: '4♣',     // 4ème série Trèfle
      24: '4♦',     // 4ème série Carreau
      26: '4♥',     // 4ème série Cœur
      28: '4♠',     // 4ème série Pique
      30: '4SA',    // 4ème série Promotion
      32: '3♣',     // 3ème série Trèfle
      34: '3♦',     // 3ème série Carreau
      36: '3♥',     // 3ème série Cœur
      38: '3♠',     // 3ème série Pique
      40: '3SA',    // 3ème série Promotion
      44: '2♣',     // 2ème série Trèfle
      48: '2♦',     // 2ème série Carreau
      52: '2♥',     // 2ème série Cœur
      56: '2♠',     // 2ème série Pique
      60: '2SA',    // 2ème série Promotion
      68: '1♣',     // 1ère série Trèfle
      76: '1♦',     // 1ère série Carreau
      84: '1♥',     // 1ère série Cœur
      92: '1♠',     // 1ère série Pique
      100: '1N',    // 1ère série Nationale
    };

    // Return exact match or 'NC' if not found
    return ivMap[iv] ?? 'NC';
  }

  hasNoLicenseIdentifier(member: Member): boolean {
    const licenseNumber = (member.license_number || '').trim();
    return licenseNumber.startsWith('?') || member.person_id === undefined || member.person_id === null;
  }

  hasPaidMembership(member: Member, season: string = this.systemDataService.get_local_season()): boolean {
    if (!member.membership_date) {
      return false;
    }

    return this.systemDataService.date_in_season(member.membership_date, season);
  }

  getLifecycleStatus(member: Member): MemberLifecycleStatus {
    const status = member.lifecycleStatus;
    if (status !== 'ACTIVE' && status !== 'ARCHIVED' && status !== 'BANNED') {
      console.error('[MembersService] Missing or invalid lifecycle status', { memberId: member.id });
      throw new Error('Statut du membre absent ou invalide. Veuillez contacter le club.');
    }
    return status;
  }

  isActive(member: Member): boolean {
    return member.lifecycleStatus === 'ACTIVE';
  }

  isMembershipRenewalOverdue(member: Member): boolean {
    return this.isActive(member) && !this.hasPaidMembership(member);
  }

  canLogin(member: Member): boolean {
    return this.isActive(member);
  }

  canPurchase(member: Member): boolean {
    return this.isActive(member);
  }

  isFfbAttached(member: Member): boolean {
    const status = this.resolveMemberStatus(member);
    return status === MemberStatus.CLUB_LICENSEE || status === MemberStatus.SYMPATHISANT;
  }

  async setLifecycleStatus(
    member: Member,
    lifecycleStatus: MemberLifecycleStatus,
    reason: string,
    changedBy: string,
  ): Promise<void> {
    await this.updateMember({
      ...member,
      lifecycleStatus,
      lifecycleChangedAt: new Date().toISOString(),
      lifecycleChangedBy: changedBy,
      lifecycleReason: reason.trim(),
    });
  }

  isLicensed(member: Member): boolean {
    return this.LICENSED_STATUSES.includes(member.license_status);
  }

  isInFfbBase(member: Member, ffbBaseReferences: FfbBaseReferences): boolean {
    const personId = member.person_id;
    if (personId !== undefined && personId !== null && ffbBaseReferences.has(personId)) {
      return true;
    }

    const licenseNumber = (member.license_number || '').trim();
    if (licenseNumber && ffbBaseReferences.has(licenseNumber)) {
      return true;
    }

    return false;
  }

  /**
   * Member-only heuristic: after sync, a member is considered in FFB base if person_id is present.
   */
  isInFfbBaseFromMemberData(member: Member): boolean {
    return member.person_id !== undefined && member.person_id !== null;
  }

  buildFfbBaseReferences(licensees: ClubMember[]): FfbBaseReferences {
    const refs = new Set<number | string>();
    licensees.forEach((licensee) => {
      refs.add(licensee.id);
      refs.add(licensee.license_number);
    });
    return refs;
  }

  isLicenseAtClub(member: Member): boolean {
    if (member.memberStatus === MemberStatus.CLUB_LICENSEE) return true;
    if (member.memberStatus === MemberStatus.SYMPATHISANT) return false;

    const identity = this.systemDataService.getFfbClubIdentity();
    if (identity.code === LEGACY_FFB_CLUB_IDENTITY.code
      && identity.organizationId === LEGACY_FFB_CLUB_IDENTITY.organizationId) {
      return member.license_taken_at === this.CLUB_LICENSE_NAME;
    }

    console.warn('[MembersService] Statut FFB inconnu : synchronisation nécessaire', { memberId: member.id });
    return false;
  }

  getMemberStatus(member: Member, ffbBaseReferences: FfbBaseReferences): MemberStatus {
    if (this.isInFfbBase(member, ffbBaseReferences)) {
      if (this.isLicensed(member) && this.isLicenseAtClub(member)) {
        return MemberStatus.CLUB_LICENSEE;
      }
      return MemberStatus.SYMPATHISANT;
    }

    if (this.hasPaidMembership(member)) {
      return MemberStatus.OUTSIDE_FFB_CLUB;
    }

    return MemberStatus.NON_ADHERENT;
  }

  /**
   * Canonical rule based only on member fields (no live FFB references).
   */
  deriveMemberStatusFromData(member: Member): MemberStatus {
    if (this.isLicensed(member)) {
      return this.isLicenseAtClub(member)
        ? MemberStatus.CLUB_LICENSEE
        : MemberStatus.SYMPATHISANT;
    }

    if (this.hasPaidMembership(member)) {
      return MemberStatus.OUTSIDE_FFB_CLUB;
    }

    return MemberStatus.NON_ADHERENT;
  }

  /**
   * Read status with persisted value first, then fallback to canonical derivation.
   */
  resolveMemberStatus(member: Member): MemberStatus {
    const persisted = member.memberStatus;
    if (persisted === MemberStatus.CLUB_LICENSEE || persisted === MemberStatus.SYMPATHISANT) {
      return persisted as MemberStatus;
    }

    return this.deriveMemberStatusFromData(member);
  }

  getMembersOutsideFfbClub(members: Member[], ffbBaseReferences: FfbBaseReferences): Member[] {
    return members.filter((member) => this.getMemberStatus(member, ffbBaseReferences) === MemberStatus.OUTSIDE_FFB_CLUB);
  }

  computeStatusCounters(members: Member[], ffbBaseReferences: FfbBaseReferences): MemberStatusCounters {
    let clubLicensees = 0;
    let sympathisants = 0;
    let outsideFfbClub = 0;
    let nonAdherents = 0;

    members.filter((member) => this.isActive(member)).forEach((member) => {
      const status = this.getMemberStatus(member, ffbBaseReferences);
      if (status === MemberStatus.CLUB_LICENSEE) {
        clubLicensees += 1;
      } else if (status === MemberStatus.SYMPATHISANT) {
        sympathisants += 1;
      } else if (status === MemberStatus.OUTSIDE_FFB_CLUB) {
        outsideFfbClub += 1;
      } else if (status === MemberStatus.NON_ADHERENT) {
        nonAdherents += 1;
      }
    });

    return {
      clubLicensees,
      sympathisants,
      ffbClubAttached: clubLicensees + sympathisants,
      outsideFfbClub,
      nonAdherents,
    };
  }

  /**
   * SPEC - Indicateurs de la ligne "Répertoire Club"
   *
   * Source unique:
   * - Tous les compteurs affichés sont dérivés de la même classification `resolveMemberStatus(member)`.
   * - Le statut lu suit une règle unique: `member.memberStatus` persistant, puis fallback calculé.
   *
   * Règles de statut:
   * 1) CLUB_LICENSEE: membre provenant de la base FFB, licencié (duly_registered|promoted_only)
   *    avec licence prise au club.
   * 2) SYMPATHISANT: membre provenant de la base FFB, avec licence prise hors club
   *    OU non encore prise.
   * 3) OUTSIDE_FFB_CLUB: membre ayant payé son adhésion et absent de la base FFB du club.
   * 4) NON_ADHERENT: membre absent de la base FFB du club et sans adhésion payée.
   *
   * Formules des compteurs:
   * - club_licensees_nbr = nombre de CLUB_LICENSEE
   * - sympatisants_number = nombre de SYMPATHISANT
   * - ffb_club_attached_nbr = club_licensees_nbr + sympatisants_number
   * - outside_ffb_nbr = nombre de OUTSIDE_FFB_CLUB
   * - lost_members_nbr = nombre de NON_ADHERENT
   */
  computeStatusCountersFromMembers(): MemberStatusCounters {
    let clubLicensees = 0;
    let sympathisants = 0;
    let outsideFfbClub = 0;
    let nonAdherents = 0;

    (this._members ?? []).filter((member) => this.isActive(member)).forEach((member) => {
      const status = this.resolveMemberStatus(member);
      if (status === MemberStatus.CLUB_LICENSEE) {
        clubLicensees += 1;
      } else if (status === MemberStatus.SYMPATHISANT) {
        sympathisants += 1;
      } else if (status === MemberStatus.OUTSIDE_FFB_CLUB) {
        outsideFfbClub += 1;
      } else if (status === MemberStatus.NON_ADHERENT) {
        nonAdherents += 1;
      }
    });

    return {
      clubLicensees,
      sympathisants,
      ffbClubAttached: clubLicensees + sympathisants,
      outsideFfbClub,
      nonAdherents,
    };
  }

  getCollectedLicenses(members: Member[], operations: MemberOperation[]): string[] {
    const collected: string[] = [];

    members.forEach((member) => {
      if (member.license_status === 'duly_registered') {
        return;
      }

      const fullName = this.full_name(member);
      const licPaid = operations
        .filter((op) => op.member === fullName)
        .some((op) => !!op.values['LIC']);

      if (licPaid) {
        collected.push(fullName);
      }
    });

    return collected;
  }

  getMissingMembership(members: Member[], operations: MemberOperation[]): string[] {
    const missing: string[] = [];

    members.forEach((member) => {
      if (member.license_status === 'unregistered') {
        return;
      }

      const fullName = this.full_name(member);
      const adhPaid = this.hasAdhPaid(fullName, operations);

      if (!adhPaid) {
        missing.push(fullName);
      }
    });

    return missing;
  }

  getBuyWithoutMembership(members: Member[], operations: MemberOperation[]): string[] {
    const buyWithoutMembership: string[] = [];

    members.forEach((member) => {
      const fullName = this.full_name(member);
      const memberOperations = operations.filter((op) => op.member === fullName);
      const hasAdh = this.hasAdhPaid(fullName, memberOperations);
      const hasOther = memberOperations.some((op) => Object.keys(op.values).some((key) => key !== 'ADH'));

      if (!hasAdh && hasOther) {
        buyWithoutMembership.push(fullName);
      }
    });

    return buyWithoutMembership;
  }

  /**
   * Compte les occurrences d'adhésion pour un membre
   * Logique: nombre impair = payée, nombre pair = non payée ou annulée
   * Ex: 1 achat = payée, 1 achat + 1 annulation = non payée
   */
  private countAdhOccurrences(fullName: string, operations: MemberOperation[]): number {
    return operations
      .filter((op) => op.member === fullName && op.values['ADH'] !== undefined && op.values['ADH'] !== null)
      .length;
  }

  /**
   * Vérifie si l'adhésion est payée (nombre impair d'occurrences)
   */
  hasAdhPaid(fullName: string, operations: MemberOperation[]): boolean {
    return this.countAdhOccurrences(fullName, operations) % 2 === 1;
  }

  /**
   * Compte les occurrences de licence pour un membre
   * Logique: nombre impair = payée, nombre pair = non payée ou annulée
   */
  private countLicOccurrences(fullName: string, operations: MemberOperation[]): number {
    return operations
      .filter((op) => op.member === fullName && op.values['LIC'] !== undefined && op.values['LIC'] !== null)
      .length;
  }

  /**
   * Vérifie si la licence est payée (nombre impair d'occurrences)
   */
  hasLicPaid(fullName: string, operations: MemberOperation[]): boolean {
    return this.countLicOccurrences(fullName, operations) % 2 === 1;
  }

}