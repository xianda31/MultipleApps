import { Amplify } from 'aws-amplify';
import outputs from '../../../../../../amplify_outputs.json';
import { MemberUsageService, summarizeMemberUsage } from './member-usage.service';

describe('Member usage aggregation', () => {
  const now = new Date('2026-12-04T10:00:00Z');

  it('counts monthly distinct members, not the sum of daily distinct members', () => {
    const stats = summarizeMemberUsage([
      { memberId: 'one', date: '2026-12-03', consultations: 2 },
      { memberId: 'one', date: '2026-12-04', consultations: 1 },
      { memberId: 'two', date: '2026-12-04', consultations: 3 },
      { memberId: 'other-account', date: '2026-12-04', consultations: 10 },
      { memberId: 'one', date: '2026-11-30', consultations: 4 },
    ], now);
    expect(stats.today).toEqual({ period: '2026-12-04', members: 3, consultations: 14, anonymousConsultations: 0 });
    expect(stats.month).toEqual({ period: '2026-12', members: 3, consultations: 16, anonymousConsultations: 0 });
    expect(stats.byMonth[1]).toEqual({ period: '2026-11', members: 1, consultations: 4, anonymousConsultations: null });
    expect(stats.byMonth[2]).toEqual({ period: '2026-10', members: null, consultations: null, anonymousConsultations: null });
  });

  describe('Member activity tracking', () => {
    let service: MemberUsageService;
    let record: jasmine.Spy;
    let recordAnonymous: jasmine.Spy;
    let listMembers: jasmine.Spy;
    let listAnonymous: jasmine.Spy;
    let authSession: jasmine.Spy;
    let visibility: jasmine.Spy;

    beforeAll(() => Amplify.configure(outputs));
    beforeEach(() => {
      jasmine.clock().install();
      jasmine.clock().mockDate(new Date('2026-12-04T10:00:00Z'));
      visibility = spyOnProperty(document, 'visibilityState', 'get').and.returnValue('visible');
      service = new MemberUsageService();
      record = jasmine.createSpy('recordMemberActivity').and.resolveTo({ data: true });
      recordAnonymous = jasmine.createSpy('recordAnonymousActivity').and.resolveTo({ data: true });
      listMembers = jasmine.createSpy('MemberUsageDaily.list').and.resolveTo({ data: [] });
      listAnonymous = jasmine.createSpy('AnonymousUsageDaily.list').and.resolveTo({ data: [] });
      authSession = jasmine.createSpy('fetchAuthSession').and.resolveTo({
        tokens: { idToken: { toString: () => 'test-id-token' } },
      });
      Object.defineProperty(service, 'available', { value: true });
      Object.defineProperty(service, 'client', { value: {
        mutations: { recordMemberActivity: record },
        models: { MemberUsageDaily: { list: listMembers }, AnonymousUsageDaily: { list: listAnonymous } },
      } });
      Object.defineProperty(service, 'anonymousClient', { value: {
        mutations: { recordAnonymousActivity: recordAnonymous },
      } });
      Object.defineProperty(service, 'authSession', { value: authSession });
    });
    afterEach(() => {
      service.ngOnDestroy();
      jasmine.clock().uninstall();
    });

    it('records only the member reference and throttles real interactions without an idle heartbeat', async () => {
      service.setContext('member');
      await service['trackingQueue'];
      expect(record).toHaveBeenCalledOnceWith({ memberId: 'member' }, { authToken: 'test-id-token' });
      document.dispatchEvent(new Event('scroll'));
      await service['trackingQueue'];
      expect(record).toHaveBeenCalledTimes(1);
      jasmine.clock().tick(31 * 60_000);
      await service['trackingQueue'];
      expect(record).toHaveBeenCalledTimes(1);
      document.dispatchEvent(new Event('keydown'));
      await service['trackingQueue'];
      expect(record).toHaveBeenCalledTimes(2);
    });

    it('waits for authentication restoration and visibility before recording anonymous activity', async () => {
      document.dispatchEvent(new Event('pointerdown'));
      await service['trackingQueue'];
      expect(recordAnonymous).not.toHaveBeenCalled();
      visibility.and.returnValue('hidden');
      service.setContext(null);
      await service['trackingQueue'];
      expect(record).not.toHaveBeenCalled();
      visibility.and.returnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      await service['trackingQueue'];
      expect(recordAnonymous).toHaveBeenCalledOnceWith();
      expect(record).not.toHaveBeenCalled();
      expect(authSession).not.toHaveBeenCalled();
    });

    it('throttles anonymous activity exactly like connected activity and never sends an idle heartbeat', async () => {
      service.setContext(null);
      await service['trackingQueue'];
      document.dispatchEvent(new Event('scroll'));
      jasmine.clock().tick(31 * 60_000);
      await service['trackingQueue'];
      expect(recordAnonymous).toHaveBeenCalledTimes(1);
      document.dispatchEvent(new Event('keydown'));
      await service['trackingQueue'];
      expect(recordAnonymous).toHaveBeenCalledTimes(2);
      expect(record).not.toHaveBeenCalled();
    });

    it('cancels a queued anonymous event when login resolves before it is sent', async () => {
      service.setContext(null);
      service.setContext('member');
      await service['trackingQueue'];
      expect(recordAnonymous).not.toHaveBeenCalled();
      expect(record).toHaveBeenCalledTimes(1);
    });

    it('paginates anonymous totals independently of identified member counts', async () => {
      listMembers.and.resolveTo({ data: [{ memberId: 'one', date: '2026-12-04', consultations: 2 }] });
      listAnonymous.and.returnValues(
        Promise.resolve({ data: [{ date: '2026-12-03', consultations: 4 }], nextToken: 'page-two' }),
        Promise.resolve({ data: [{ date: '2026-12-04', consultations: 6 }] }),
      );
      const stats = await service.getStats();
      expect(stats.today).toEqual({ period: '2026-12-04', members: 1, consultations: 2, anonymousConsultations: 6 });
      expect(stats.month.anonymousConsultations).toBe(10);
      expect(listAnonymous).toHaveBeenCalledTimes(2);
      expect(listAnonymous.calls.mostRecent().args[0].nextToken).toBe('page-two');
      expect(stats.byMonth[1].anonymousConsultations).toBeNull();
    });

    it('reports an anonymous read failure rather than substituting a zero', async () => {
      listAnonymous.and.resolveTo({ data: [], errors: [{ message: 'Access denied' }] });
      await expectAsync(service.getStats()).toBeRejected();
    });

    it('detects an account change even when authentication remains true', async () => {
      service.setContext('one');
      await service['trackingQueue'];
      service.setContext('two');
      await service['trackingQueue'];
      expect(record.calls.allArgs()).toEqual([
        [{ memberId: 'one' }, { authToken: 'test-id-token' }],
        [{ memberId: 'two' }, { authToken: 'test-id-token' }],
      ]);
    });

    it('refuses to record without an identity token rather than using an access token', async () => {
      spyOn(console, 'warn');
      authSession.and.resolveTo({ tokens: { accessToken: { toString: () => 'test-access-token' } } });
      service.setContext('member');
      await service['trackingQueue'];
      expect(record).not.toHaveBeenCalled();
      expect(console.warn).toHaveBeenCalled();
    });

    it('reports an invalid response and waits for later activity before retrying', async () => {
      spyOn(console, 'warn');
      record.and.resolveTo({ data: null });
      service.setContext('member');
      await service['trackingQueue'];
      expect(console.warn).toHaveBeenCalled();
      expect(service.recordingFailed).toBeTrue();
      document.dispatchEvent(new Event('scroll'));
      await service['trackingQueue'];
      expect(record).toHaveBeenCalledTimes(1);
      jasmine.clock().tick(60_000);
      record.and.resolveTo({ data: true });
      document.dispatchEvent(new Event('scroll'));
      await service['trackingQueue'];
      expect(record).toHaveBeenCalledTimes(2);
      expect(service.recordingFailed).toBeFalse();
    });
  });

  it('counts activity after Paris midnight even without a new consultation', () => {
    const stats = summarizeMemberUsage([
      { memberId: 'one', date: '2027-01-01', consultations: 0 },
      { memberId: 'one', date: '2026-12-31', consultations: 1 },
    ], new Date('2026-12-31T23:10:00Z'));
    expect(stats.today).toEqual({ period: '2027-01-01', members: 1, consultations: 0, anonymousConsultations: 0 });
    expect(stats.month).toEqual({ period: '2027-01', members: 1, consultations: 0, anonymousConsultations: 0 });
    expect(stats.byMonth[1]).toEqual({ period: '2026-12', members: 1, consultations: 1, anonymousConsultations: null });
  });

  it('does not present unmeasured historical periods as zero visitors', () => {
    const stats = summarizeMemberUsage([], now);
    expect(stats.today.members).toBe(0);
    expect(stats.measuredSince).toBeNull();
    expect(stats.byDay.every(day => day.members === null)).toBeTrue();
    expect(stats.byMonth.every(month => month.consultations === null)).toBeTrue();
  });
});
