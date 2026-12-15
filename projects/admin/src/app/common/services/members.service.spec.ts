import { firstValueFrom, Subject, take } from 'rxjs';
import { Member } from '../interfaces/member.interface';
import { MembersService } from './members.service';

describe('MembersService', () => {
  function createService(memberLoad$: Subject<Member[]>) {
    const dbHandler = jasmine.createSpyObj('DBhandler', ['listMembers', 'createMember', 'updateMember']);
    dbHandler.listMembers.and.returnValue(memberLoad$.asObservable());
    const systemDataService = jasmine.createSpyObj('SystemDataService', ['getFfbClubIdentity']);
    systemDataService.getFfbClubIdentity.and.returnValue({ code: '5500020', organizationId: '1403' });

    const service = new MembersService(
      jasmine.createSpyObj('ToastService', ['showError', 'showWarning', 'showSuccess']),
      dbHandler,
      systemDataService,
    );

    return { service, dbHandler, systemDataService };
  }

  it('shares one initial database load between concurrent consumers', async () => {
    const memberLoad$ = new Subject<Member[]>();
    const { service, dbHandler } = createService(memberLoad$);
    const firstLoad = firstValueFrom(service.listMembers().pipe(take(1)));
    const secondLoad = firstValueFrom(service.listMembers().pipe(take(1)));
    const members = [{ id: 'member-1', lastname: 'DUPONT' } as Member];

    expect(dbHandler.listMembers).toHaveBeenCalledTimes(1);
    memberLoad$.next(members);
    memberLoad$.complete();

    await expectAsync(firstLoad).toBeResolvedTo(members);
    await expectAsync(secondLoad).toBeResolvedTo(members);
  });

  it('propagates an initial database load failure', async () => {
    const memberLoad$ = new Subject<Member[]>();
    const { service } = createService(memberLoad$);
    const load = firstValueFrom(service.listMembers().pipe(take(1)));

    memberLoad$.error(new Error('Member database unavailable'));

    await expectAsync(load).toBeRejectedWithError('Member database unavailable');
  });

  it('refreshes a loaded cache and shares the refresh between concurrent consumers', async () => {
    const initialLoad$ = new Subject<Member[]>();
    const { service, dbHandler } = createService(initialLoad$);
    const initialLoad = firstValueFrom(service.listMembers());
    initialLoad$.next([]);
    initialLoad$.complete();
    await initialLoad;
    const refreshedLoad$ = new Subject<Member[]>();
    dbHandler.listMembers.and.returnValue(refreshedLoad$.asObservable());

    const firstRefresh = firstValueFrom(service.listMembers(true));
    const secondRefresh = firstValueFrom(service.listMembers(true));
    const members = [{ id: 'created-in-another-session', lastname: 'EXAMPLE' } as Member];
    refreshedLoad$.next(members);
    refreshedLoad$.complete();

    await expectAsync(firstRefresh).toBeResolvedTo(members);
    await expectAsync(secondRefresh).toBeResolvedTo(members);
    await expectAsync(firstValueFrom(service.listMembers())).toBeResolvedTo(members);
    expect(dbHandler.listMembers).toHaveBeenCalledTimes(2);
  });

  it('does not fall back to stale members when refreshing fails', async () => {
    const initialLoad$ = new Subject<Member[]>();
    const { service, dbHandler } = createService(initialLoad$);
    const initialLoad = firstValueFrom(service.listMembers());
    initialLoad$.next([{ id: 'cached-member', lastname: 'EXAMPLE' } as Member]);
    initialLoad$.complete();
    await initialLoad;
    const refreshedLoad$ = new Subject<Member[]>();
    dbHandler.listMembers.and.returnValue(refreshedLoad$.asObservable());
    const refresh = firstValueFrom(service.listMembers(true));
    refreshedLoad$.error(new Error('Member database unavailable'));

    await expectAsync(refresh).toBeRejectedWithError('Member database unavailable');
  });

  it('rejects members without a persisted lifecycle status', () => {
    const { service } = createService(new Subject<Member[]>());
    const member = { id: 'legacy-member' } as Member;

    spyOn(console, 'error');
    expect(() => service.getLifecycleStatus(member)).toThrowError(/Statut du membre absent/);
    expect(service.canLogin(member)).toBeFalse();
    expect(service.canPurchase(member)).toBeFalse();
  });

  it('allows active members to log in and purchase independently of their FFB license', () => {
    const { service } = createService(new Subject<Member[]>());
    const member = { id: 'outside-ffb', lifecycleStatus: 'ACTIVE', license_status: 'unregistered' } as Member;
    expect(service.canLogin(member)).toBeTrue();
    expect(service.canPurchase(member)).toBeTrue();
  });

  it('rejects null and invalid lifecycle statuses', () => {
    const { service } = createService(new Subject<Member[]>());
    spyOn(console, 'error');
    for (const lifecycleStatus of [null, '', 'UNKNOWN']) {
      const member: Member = JSON.parse(JSON.stringify({ id: 'invalid', lifecycleStatus }));
      expect(service.canLogin(member)).toBeFalse();
      expect(service.canPurchase(member)).toBeFalse();
      expect(() => service.getLifecycleStatus(member)).toThrowError(/Statut du membre absent/);
    }
  });

  it('does not create or update members without an explicit valid lifecycle status', async () => {
    const { service, dbHandler } = createService(new Subject<Member[]>());
    const member = { id: 'missing-status' } as Member;
    spyOn(console, 'error');

    await expectAsync(service.createMember(member)).toBeRejected();
    await expectAsync(service.updateMember(member)).toBeRejected();

    expect(dbHandler.createMember).not.toHaveBeenCalled();
    expect(dbHandler.updateMember).not.toHaveBeenCalled();
  });

  it('blocks archived and banned members from login and purchases', () => {
    const { service } = createService(new Subject<Member[]>());
    const archived = { id: 'archived', lifecycleStatus: 'ARCHIVED' } as Member;
    const banned = { id: 'banned', lifecycleStatus: 'BANNED' } as Member;

    expect(service.canLogin(archived)).toBeFalse();
    expect(service.canPurchase(archived)).toBeFalse();
    expect(service.canLogin(banned)).toBeFalse();
    expect(service.canPurchase(banned)).toBeFalse();
  });

  it('classifies a paid club member absent from the club FFB base without assuming their license status', () => {
    const { service } = createService(new Subject<Member[]>());
    spyOn(service, 'hasPaidMembership').and.returnValue(true);
    const member = {
      id: 'paid-unlicensed',
      license_number: '00604521',
      license_status: 'unregistered',
      memberStatus: 'NON_ADHERENT',
      person_id: 123,
    } as Member;

    expect(service.resolveMemberStatus(member)).toBe('OUTSIDE_FFB_CLUB');
  });

  it('uses the synchronized status instead of a hard-coded club name', () => {
    const { service } = createService(new Subject<Member[]>());
    const licensedMember = {
      id: 'licensed',
      license_status: 'duly_registered',
      license_taken_at: 'Autre club',
      memberStatus: 'CLUB_LICENSEE',
      person_id: 123,
    } as Member;
    expect(service.getMemberStatus(licensedMember, new Set([123]))).toBe('CLUB_LICENSEE');
    expect(service.getMemberStatus({
      ...licensedMember,
      license_taken_at: 'Bridge Club de Saint Orens',
      memberStatus: 'SYMPATHISANT',
    }, new Set([123]))).toBe('SYMPATHISANT');
  });

  it('uses the historical club name only as a fallback for legacy Saint-Orens records', () => {
    const { service, systemDataService } = createService(new Subject<Member[]>());
    const legacy = { id: 'legacy', license_taken_at: 'Bridge Club de Saint Orens' } as Member;
    expect(service.isLicenseAtClub(legacy)).toBeTrue();

    systemDataService.getFfbClubIdentity.and.returnValue({ code: '5500055', organizationId: '1438' });
    spyOn(console, 'warn');
    expect(service.isLicenseAtClub(legacy)).toBeFalse();
    expect(console.warn).toHaveBeenCalled();
  });

  describe('upcoming birthdays', () => {
    function birthdayMember(id: string, birthdate: string, lifecycleStatus: Member['lifecycleStatus'] = 'ACTIVE'): Member {
      return {
        id, birthdate, lifecycleStatus, lastname: id, firstname: 'Test', gender: 'U',
        license_number: '', license_status: 'unregistered', license_taken_at: '',
        membership_date: '', accept_mailing: false, city: '', email: '', phone_one: '',
      };
    }

    beforeEach(() => {
      jasmine.clock().install();
      jasmine.clock().mockDate(new Date(2026, 11, 12, 12));
    });

    afterEach(() => jasmine.clock().uninstall());

    it('keeps only active members within the upcoming birthday window', async () => {
      const memberLoad$ = new Subject<Member[]>();
      const { service } = createService(memberLoad$);
      const today = birthdayMember('active-today', '1960-12-12');
      const nextWeek = birthdayMember('active-next-week', '1960-12-19');
      const birthdays = firstValueFrom(service.get_birthdays_this_next_days(7));
      memberLoad$.next([
        today,
        nextWeek,
        birthdayMember('archived-same-day', '1960-12-12', 'ARCHIVED'),
        birthdayMember('banned-only-day', '1960-12-15', 'BANNED'),
        birthdayMember('outside-window', '1960-12-20'),
        birthdayMember('no-birthdate', ''),
      ]);
      memberLoad$.complete();

      await expectAsync(birthdays).toBeResolvedTo({ '12-12': [today], '12-19': [nextWeek] });
    });

    it('removes the birthday group when its only active member becomes archived', () => {
      const memberLoad$ = new Subject<Member[]>();
      const { service } = createService(memberLoad$);
      const member = birthdayMember('active', '1960-12-12');
      let birthdays: { [key: string]: Member[] } = {};
      const subscription = service.get_birthdays_this_next_days(7).subscribe(result => birthdays = result);
      memberLoad$.next([member]);
      expect(birthdays).toEqual({ '12-12': [member] });
      memberLoad$.next([{ ...member, lifecycleStatus: 'ARCHIVED' }]);
      expect(birthdays).toEqual({});
      subscription.unsubscribe();
      memberLoad$.complete();
    });
  });
});