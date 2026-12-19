import { Injectable } from '@angular/core';
import { BehaviorSubject, filter, firstValueFrom, take } from 'rxjs';
import { BookService } from '../../back/services/book.service';
import { Member, LicenseStatus } from '../interfaces/member.interface';
import { Revenue } from '../interfaces/accounting.interface';
import { ClubMember } from '../ffb/interface/club-member.interface';
import { PersonV2 } from '../ffb/interface/person-v2.interface';
import { normalizeGender } from '../utils/gender.util';
import { FFB_proxyService } from '../ffb/services/ffb.service';
import { LicenseesService } from './licensees.service';
import { MemberStatus } from './members.service';
import { MembersService } from './members.service';
import { SystemDataService } from './system-data.service';
import { hasSameNormalizedMemberName } from './member-identity.util';
import { FfbClubIdentity, resolveFfbClubIdentity } from '../../../../../../amplify/functions/shared/ffb-club-identity';
import { GroupService } from '../authentification/group.service';
import { Group_priorities } from '../authentification/group.interface';
import { AccountInvitationService } from './account-invitation.service';
import { MemberEmailDifferencesService } from './member-email-differences.service';
import { normalizeMemberEmail } from './member-email.util';
import { ToastService } from './toast.service';

export interface MemberMergeConflict {
    clubMember: ClubMember;
    person: PersonV2 | null;
    candidates: Member[];
}

export interface MemberSyncProgress {
    percent: number;
    label: string;
}

export interface MemberEmailChange {
    name: string;
    accountUpdated: boolean | null;
}

@Injectable({
    providedIn: 'root'
})
export class MemberSyncService {
    private syncInFlight: Promise<Member[]> | null = null;
    private lastSynchronizedSeason: string | null = null;
    private lastSynchronizedClub: string | null = null;
    private lastEmailSynchronizedSeason: string | null = null;
    private lastEmailSynchronizedClub: string | null = null;
    private syncingClub: string | null = null;
    private pendingMergeConflicts: MemberMergeConflict[] = [];
    private readonly syncProgressSubject = new BehaviorSubject<MemberSyncProgress>({
        percent: 0,
        label: 'Préparation de la synchronisation...',
    });
    readonly syncProgress$ = this.syncProgressSubject.asObservable();
    private readonly syncMembersSubject = new BehaviorSubject<Member[] | null>(null);
    readonly syncMembers$ = this.syncMembersSubject.asObservable();
    private readonly emailChangesSubject = new BehaviorSubject<MemberEmailChange[]>([]);
    readonly emailChanges$ = this.emailChangesSubject.asObservable();

    constructor(
        private membersService: MembersService,
        private licenseesService: LicenseesService,
        private ffbService: FFB_proxyService,
        private systemDataService: SystemDataService,
        private bookService: BookService,
        private groupService: GroupService,
        private emailDifferences: MemberEmailDifferencesService,
        private accountInvitation: AccountInvitationService,
        private toast: ToastService,
    ) { }

    async ensureMembersSynchronized(force = false): Promise<Member[]> {
        const synchronizationSeason = this.systemDataService.get_local_season();
        if (!this.canSynchronizeSeason(synchronizationSeason)) {
            return this.getSortedMembersSnapshot();
        }

        const identity = await this.loadClubIdentity();
        const clubKey = `${identity.code}:${identity.organizationId}`;
        const isAdmin = (await this.groupService.getUserAccreditation()).level >= Group_priorities.Administrateur;
        if (this.syncInFlight) {
            if (this.syncingClub !== clubKey) {
                throw new Error('Une synchronisation est déjà en cours pour une autre configuration FFB');
            }
            return this.syncInFlight;
        }

        if (!force && this.lastSynchronizedSeason === synchronizationSeason && this.lastSynchronizedClub === clubKey
            && (!isAdmin || (this.lastEmailSynchronizedSeason === synchronizationSeason && this.lastEmailSynchronizedClub === clubKey))) {
            return this.getSortedMembersSnapshot();
        }

        this.lastSynchronizedSeason = null;
        this.lastSynchronizedClub = null;
        if (isAdmin) this.emailChangesSubject.next([]);
        this.syncingClub = clubKey;
        this.syncInFlight = this.runSynchronization(synchronizationSeason, identity, isAdmin).finally(() => {
            this.syncInFlight = null;
            this.syncingClub = null;
        });

        return this.syncInFlight;
    }

    async createMemberWithComputedStatus(member: Member, clubMember?: ClubMember): Promise<void> {
        const nextMember: Member = {
            ...member,
            memberStatus: clubMember
                ? this.computeMemberStatusFromClubMember(clubMember, await this.loadClubIdentity())
                : this.membersService.resolveMemberStatus(member),
            lifecycleStatus: member.lifecycleStatus,
        };
        await this.membersService.createMember(nextMember);
    }

    getPendingMergeConflicts(): MemberMergeConflict[] {
        return this.pendingMergeConflicts.map((conflict) => ({
            ...conflict,
            candidates: [...conflict.candidates],
        }));
    }

    async mergeMemberConflict(conflict: MemberMergeConflict, memberId: string): Promise<void> {
        const candidate = conflict.candidates.find((member) => member.id === memberId);
        if (!candidate) {
            throw new Error(`Member merge candidate ${memberId} is no longer available`);
        }

        const status = this.computeMemberStatusFromClubMember(conflict.clubMember, await this.loadClubIdentity());
        const updatedMember = this.buildUpdatedMember(candidate, conflict.clubMember, conflict.person, status);
        if (updatedMember) {
            await this.membersService.updateMember(updatedMember);
        }
        this.removePendingConflict(conflict.clubMember.id);
    }

    async createDistinctMember(conflict: MemberMergeConflict): Promise<void> {
        const status = this.computeMemberStatusFromClubMember(conflict.clubMember, await this.loadClubIdentity());
        await this.membersService.createMember(this.createNewMember(conflict.clubMember, conflict.person, status));
        this.removePendingConflict(conflict.clubMember.id);
    }

    private async runSynchronization(synchronizationSeason: string, identity: FfbClubIdentity, isAdmin: boolean): Promise<Member[]> {
        this.pendingMergeConflicts = [];
        this.reportProgress(3, 'Chargement des données FFB et comptables...');
        const [operations, licensees, initialMembers] = await Promise.all([
            this.loadOperations(),
            firstValueFrom(this.licenseesService.getClubMembers$(true).pipe(take(1))),
            this.getMembersSnapshot(true).then((members) => {
                this.publishMembers(members);
                return members;
            }),
        ]);

        if (!this.canSynchronizeSeason(synchronizationSeason)) {
            return this.getSortedMembersSnapshot();
        }

        if (licensees.length === 0) {
            throw new Error('La FFB n’a retourné aucun adhérent ; synchronisation annulée');
        }

        this.assertClubIdentityUnchanged(identity);
        const statuses = licensees.map((licensee) => this.computeMemberStatusFromClubMember(licensee, identity));
        let members = initialMembers;

        for (const [index, licensee] of licensees.entries()) {
            if (!this.canSynchronizeSeason(synchronizationSeason)) {
                return this.getSortedMembersSnapshot();
            }
            this.assertClubIdentityUnchanged(identity);
            await this.createOrUpdateMember(members, licensee, statuses[index]);
            members = await this.getMembersSnapshot();
            this.reportProgress(
                8 + Math.round(((index + 1) / licensees.length) * 47),
                `Fusion des membres FFB : ${index + 1}/${licensees.length}`
            );
        }

        this.publishMembers(members);
        if (!this.canSynchronizeSeason(synchronizationSeason)) {
            return this.getSortedMembersSnapshot();
        }
        this.assertClubIdentityUnchanged(identity);
        this.reportProgress(58, 'Contrôle des rattachements FFB...');
        members = await this.commitPhase(() => this.resetObsoleteLicenses(members, licensees));

        if (!this.canSynchronizeSeason(synchronizationSeason)) {
            return this.getSortedMembersSnapshot();
        }
        this.assertClubIdentityUnchanged(identity);
        this.reportProgress(65, 'Mise à jour des adhésions...');
        members = await this.commitPhase(() => this.syncMembershipDates(members, operations, synchronizationSeason));

        if (!this.canSynchronizeSeason(synchronizationSeason)) {
            return this.getSortedMembersSnapshot();
        }
        this.assertClubIdentityUnchanged(identity);
        this.reportProgress(72, 'Recherche des licences prises dans un autre club...');
        members = await this.commitPhase(() => this.syncExternalLicenseDetails(members, licensees));

        if (!this.canSynchronizeSeason(synchronizationSeason)) {
            return this.getSortedMembersSnapshot();
        }
        this.assertClubIdentityUnchanged(identity);
        this.reportProgress(96, 'Finalisation des statuts...');
        members = await this.commitPhase(() => this.ensureMemberStatuses(members));

        if (isAdmin) {
            this.assertClubIdentityUnchanged(identity);
            this.reportProgress(98, 'Synchronisation des adresses FFB...');
            const synchronized = await this.synchronizeEmails(members);
            members = await this.getMembersSnapshot(true);
            this.publishMembers(members);
            if (synchronized) {
                this.lastEmailSynchronizedSeason = synchronizationSeason;
                this.lastEmailSynchronizedClub = `${identity.code}:${identity.organizationId}`;
            } else {
                this.lastEmailSynchronizedSeason = null;
                this.lastEmailSynchronizedClub = null;
            }
        }

        members = await this.getMembersSnapshot();
        if (!this.canSynchronizeSeason(synchronizationSeason)) {
            return this.sortMembers(members);
        }

        this.assertClubIdentityUnchanged(identity);
        this.lastSynchronizedSeason = synchronizationSeason;
        this.lastSynchronizedClub = `${identity.code}:${identity.organizationId}`;
        this.reportProgress(100, 'Synchronisation terminée');

        return this.sortMembers(members);
    }

    private async synchronizeEmails(members: Member[]): Promise<boolean> {
        const { differences, failures } = await this.emailDifferences.check(members);
        const issues = failures.map(member => `${member.lastname} ${member.firstname} : FFB inaccessible ou identité incohérente`);
        const updated: MemberEmailChange[] = [];
        for (const { member, ffbEmail } of differences) {
            try {
                const person = await this.ffbService.getFFBPerson(member.person_id!);
                if (!person || normalizeMemberEmail(person.email) !== ffbEmail
                    || (person.license_number && member.license_number
                        && person.license_number.replace(/^0+/, '') !== member.license_number.replace(/^0+/, ''))) {
                    throw new Error('adresse ou identité FFB modifiée ou indisponible');
                }
                const result = await this.accountInvitation.changeEmail(member.id, member.email ?? '', ffbEmail);
                if (result.status === 'updated') {
                    updated.push({ name: `${member.lastname} ${member.firstname}`, accountUpdated: result.accountUpdated });
                }
            } catch (error) {
                console.error('[MemberSync] FFB email synchronization failed', { memberId: member.id, error });
                issues.push(`${member.lastname} ${member.firstname} : ${error instanceof Error ? error.message : 'erreur inconnue'}`);
            }
        }
        if (updated.length) {
            this.emailChangesSubject.next(updated);
            const title = updated.length === 1 ? '1 adresse actualisée depuis la FFB' : `${updated.length} adresses actualisées depuis la FFB`;
            this.toast.showSuccess(title, updated.map(change => change.name).join(', '), true);
        }
        if (issues.length) {
            this.toast.showWarning('Adresses FFB non synchronisées', `${issues.join(' ; ')}. Relancez la synchronisation après vérification.`, true);
        }
        return issues.length === 0;
    }

    private reportProgress(percent: number, label: string): void {
        this.syncProgressSubject.next({ percent, label });
    }

    private publishMembers(members: Member[]): void {
        this.syncMembersSubject.next(members.map((member) => ({ ...member })));
    }

    private async loadOperations(): Promise<Revenue[]> {
        await firstValueFrom(
            this.bookService.list_book_entries().pipe(
                filter(() => this.bookService.is_book_entries_loaded()),
                take(1)
            )
        );
        return this.bookService.get_operations();
    }

    private async getMembersSnapshot(refresh = false): Promise<Member[]> {
        const members = await firstValueFrom(this.membersService.listMembers(refresh).pipe(take(1)));
        return members ?? [];
    }

    private async getSortedMembersSnapshot(): Promise<Member[]> {
        return this.sortMembers(await this.getMembersSnapshot());
    }

    private sortMembers(members: Member[]): Member[] {
        return members.sort((a, b) => a.lastname.localeCompare(b.lastname, 'fr', { sensitivity: 'base' }));
    }

    private canSynchronizeSeason(season: string): boolean {
        return this.systemDataService.get_local_season() === season
            && this.systemDataService.get_accounting_season_state().initializedSeason === season;
    }

    private async commitPhase(phase: () => Promise<void>): Promise<Member[]> {
        await phase();
        const members = await this.getMembersSnapshot();
        this.publishMembers(members);
        return members;
    }

    private async createOrUpdateMember(members: Member[], clubMember: ClubMember, status?: MemberStatus): Promise<void> {
        const resolvedStatus = status ?? this.computeMemberStatusFromClubMember(clubMember, await this.loadClubIdentity());
        const licenseNumber = clubMember.license_number?.trim();
        const existingMember = members.find((member) => member.person_id === clubMember.id)
            ?? (licenseNumber
                ? members.find((member) => member.license_number?.trim() === licenseNumber)
                : undefined);

        if (existingMember) {
            const personV2 = existingMember.email?.trim()
                ? null
                : await this.ffbService.getFFBPerson(clubMember.id).catch(() => null);
            const updatedMember = this.buildUpdatedMember(existingMember, clubMember, personV2, resolvedStatus);
            if (updatedMember) {
                await this.membersService.updateMember(updatedMember);
            }
            return;
        }

        const personV2 = await this.ffbService.getFFBPerson(clubMember.id).catch(() => null);
        const candidates = members.filter((member) => hasSameNormalizedMemberName(member, clubMember));
        if (candidates.length > 0) {
            this.pendingMergeConflicts.push({
                clubMember,
                person: personV2,
                candidates: [...candidates],
            });
            console.warn('[MemberSync] Member creation suspended pending identity review', {
                ffbPersonId: clubMember.id,
                licenseNumber,
                candidateIds: candidates.map((candidate) => candidate.id),
            });
            return;
        }

        const newMember = this.createNewMember(clubMember, personV2, resolvedStatus);
        await this.membersService.createMember(newMember);
    }

    private buildUpdatedMember(member: Member, clubMember: ClubMember, personV2: PersonV2 | null, status: MemberStatus): Member | null {
        const nextMember: Member = {
            id: member.id,
            license_number: clubMember.license_number,
            gender: normalizeGender(clubMember.gender),
            firstname: clubMember.firstName,
            lastname: clubMember.lastName.toUpperCase(),
            birthdate: clubMember.birthdate,
            city: member.city?.trim() || personV2?.city || '',
            email: member.email ?? '',
            phone_one: member.phone_one?.trim() || personV2?.phone || '',
            license_taken_at: clubMember.club?.label || clubMember.club?.name || '',
            register_date: clubMember.mainRegistration?.createdAt ? clubMember.mainRegistration.createdAt.split('T')[0] : '',
            orga_license_name: member.orga_license_name ? '' : member.orga_license_name,
            license_status: clubMember.licence ? LicenseStatus.DULY_REGISTERED : LicenseStatus.UNREGISTERED,
            accept_mailing: member.accept_mailing,
            membership_date: member.membership_date,
            person_id: clubMember.id,
            memberStatus: status,
            lifecycleStatus: member.lifecycleStatus,
            lifecycleChangedAt: member.lifecycleChangedAt,
            lifecycleChangedBy: member.lifecycleChangedBy,
            lifecycleReason: member.lifecycleReason,
            iv: clubMember.season?.ranking?.iv,
            iv_code: member.iv_code,
            createdAt: member.createdAt,
            updatedAt: member.updatedAt,
        };

        const current = member as unknown as Record<string, unknown>;
        const next = nextMember as unknown as Record<string, unknown>;

        for (const key of Object.keys(next)) {
            if (next[key] !== current[key]) {
                return nextMember;
            }
        }

        return null;
    }

    private removePendingConflict(personId: number): void {
        this.pendingMergeConflicts = this.pendingMergeConflicts.filter(
            (conflict) => conflict.clubMember.id !== personId
        );
    }

    private createNewMember(clubMember: ClubMember, personV2: PersonV2 | null, status: MemberStatus): Member {
        const nextMember: Member = {
            id: '',
            gender: normalizeGender(clubMember.gender),
            firstname: clubMember.firstName,
            lastname: clubMember.lastName.toUpperCase(),
            license_number: clubMember.license_number,
            birthdate: clubMember.birthdate,
            city: personV2?.city ?? '',
            email: personV2?.email ?? '',
            accept_mailing: !!personV2?.email,
            phone_one: personV2?.phone ?? '',
            license_status: clubMember.licence ? LicenseStatus.DULY_REGISTERED : LicenseStatus.UNREGISTERED,
            license_taken_at: clubMember.club?.label || clubMember.club?.name || '',
            register_date: clubMember.mainRegistration?.createdAt ? clubMember.mainRegistration.createdAt.split('T')[0] : '',
            orga_license_name: '',
            membership_date: '',
            person_id: clubMember.id,
            memberStatus: status,
            lifecycleStatus: 'ACTIVE',
            iv: undefined,
            iv_code: undefined,
        };
        return nextMember;
    }

    private async resetObsoleteLicenses(members: Member[], licensees: ClubMember[]): Promise<void> {
        if (licensees.length === 0) {
            throw new Error('La liste FFB est vide ; remise à zéro des licences annulée');
        }

        const updates: Promise<any>[] = [];

        for (const member of members) {
            const memberLicense = member.license_number?.trim();
            const existsInFFB = licensees.some((licensee) =>
                licensee.id === member.person_id
                || (!!memberLicense && licensee.license_number?.trim() === memberLicense)
            );
            if (!existsInFFB && member.license_status !== LicenseStatus.UNREGISTERED) {
                const updatedMember: Member = {
                    ...member,
                    license_status: LicenseStatus.UNREGISTERED,
                };
                updatedMember.memberStatus = this.membersService.deriveMemberStatusFromData(updatedMember);
                updates.push(
                    this.membersService.updateMember(updatedMember)
                );
            }
        }

        await Promise.all(updates);
    }

    private async syncExternalLicenseDetails(members: Member[], clubLicensees: ClubMember[]): Promise<void> {
        const clubReferences = this.membersService.buildFfbBaseReferences(clubLicensees);
        const candidates = members.filter((member) => {
            const licenseNumber = member.license_number?.trim();
            return this.membersService.getLifecycleStatus(member) === 'ACTIVE'
                && !!licenseNumber
                && !licenseNumber.startsWith('?')
                && !this.membersService.isInFfbBase(member, clubReferences);
        });

        const batchSize = 5;
        for (let index = 0; index < candidates.length; index += batchSize) {
            const batch = candidates.slice(index, index + batchSize);
            await Promise.all(
                batch.map((member) => this.syncExternalLicenseDetail(member))
            );
            const completed = Math.min(index + batch.length, candidates.length);
            this.reportProgress(
                72 + Math.round((completed / candidates.length) * 22),
                `Recherche des licences externes : ${completed}/${candidates.length}`
            );
        }
    }

    private async syncExternalLicenseDetail(member: Member): Promise<void> {
        const normalizedLicense = member.license_number.trim().padStart(8, '0');
        const searchHints = [
            normalizedLicense.replace(/^0+/, ''),
            `${member.lastname} ${member.firstname}`.trim(),
        ].filter((hint, index, hints) => hint.length > 3 && hints.indexOf(hint) === index);
        let currentLicense: ClubMember | undefined;

        for (const hint of searchHints) {
            try {
                const result = await this.ffbService.searchPlayersSuchAs(hint, { maxPerPage: 10 });
                currentLicense = result.items.find((candidate) =>
                    candidate.id === member.person_id
                    || candidate.license_number.trim().padStart(8, '0') === normalizedLicense
                );
                if (currentLicense) break;
            } catch (error) {
                console.warn('[MemberSync] External FFB license lookup failed', {
                    memberId: member.id,
                    licenseNumber: normalizedLicense,
                    hint,
                    error,
                });
                return;
            }
        }

        const externalLicenseClub = currentLicense?.licence
            ? currentLicense.club?.label || currentLicense.club?.name || currentLicense.club?.ffbCode || ''
            : '';
        const externalLicenseDate = currentLicense?.licence && currentLicense.mainRegistration?.createdAt
            ? currentLicense.mainRegistration.createdAt.split('T')[0]
            : '';

        if (
            member.orga_license_name === externalLicenseClub
            && member.register_date === externalLicenseDate
        ) {
            return;
        }

        await this.membersService.updateMember({
            ...member,
            orga_license_name: externalLicenseClub,
            register_date: externalLicenseDate,
        });
    }

    private async syncMembershipDates(
        members: Member[],
        operations: Revenue[],
        selectedSeason: string,
    ): Promise<void> {
        const updates: Promise<any>[] = [];
        const selectedSeasonStart = new Date(this.systemDataService.start_date(selectedSeason));

        for (const member of members) {
            const fullName = this.membersService.full_name(member);
            const memberOps = operations.filter((op) => op.member === fullName);
            const firstAdh = memberOps.find((op) => 'ADH' in op.values);
            if (!firstAdh) {
                if (!member.membership_date) {
                    continue;
                }

                const membershipDate = new Date(member.membership_date);
                const keepHistoricalDate = !Number.isNaN(membershipDate.getTime())
                    && !Number.isNaN(selectedSeasonStart.getTime())
                    && membershipDate < selectedSeasonStart;

                const nextMembershipDate = keepHistoricalDate ? member.membership_date : '';
                if (nextMembershipDate !== member.membership_date) {
                    const updatedMember: Member = {
                        ...member,
                        membership_date: nextMembershipDate,
                    };
                    updatedMember.memberStatus = this.membersService.resolveMemberStatus(updatedMember);
                    updates.push(
                        this.membersService.updateMember(updatedMember)
                    );
                }
                continue;
            }

            const newMembershipDate = firstAdh.date;

            if (member.membership_date !== newMembershipDate) {
                const updatedMember: Member = {
                    ...member,
                    membership_date: newMembershipDate,
                };
                updatedMember.memberStatus = this.membersService.resolveMemberStatus(updatedMember);
                updates.push(
                    this.membersService.updateMember(updatedMember)
                );
            }
        }

        await Promise.all(updates);
    }

    private async ensureMemberStatuses(members: Member[]): Promise<void> {
        const updates: Promise<any>[] = [];

        for (const member of members) {
            const computedStatus = this.membersService.resolveMemberStatus(member);
            if (member.memberStatus !== computedStatus) {
                updates.push(
                    this.membersService.updateMember({
                        ...member,
                        memberStatus: computedStatus,
                    })
                );
            }
        }

        await Promise.all(updates);
    }

    private async loadClubIdentity(): Promise<FfbClubIdentity> {
        const configuration = await firstValueFrom(this.systemDataService.get_configuration().pipe(take(1)));
        return resolveFfbClubIdentity(configuration).identity;
    }

    private assertClubIdentityUnchanged(identity: FfbClubIdentity): void {
        const current = this.systemDataService.getFfbClubIdentity();
        if (current.code !== identity.code || current.organizationId !== identity.organizationId) {
            throw new Error('La configuration FFB a changé pendant la synchronisation');
        }
    }

    private computeMemberStatusFromClubMember(clubMember: ClubMember, identity: FfbClubIdentity): MemberStatus {
        if (!clubMember.licence) return MemberStatus.SYMPATHISANT;

        const code = clubMember.club?.ffbCode?.trim();
        const id = clubMember.club?.id;
        const hasCode = !!code && /^\d{7}$/.test(code);
        const hasId = Number.isSafeInteger(id) && id > 0;
        if (!hasCode && !hasId) {
            throw new Error(`Club de licence FFB non identifié pour ${clubMember.license_number}`);
        }
        const matchesCode = hasCode && code === identity.code;
        const matchesId = hasId && String(id) === identity.organizationId;
        if (hasCode && hasId && matchesCode !== matchesId) {
            throw new Error(`Identifiants du club de licence FFB incohérents pour ${clubMember.license_number}`);
        }
        return matchesCode || matchesId ? MemberStatus.CLUB_LICENSEE : MemberStatus.SYMPATHISANT;
    }
}
