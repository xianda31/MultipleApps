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
    expect(stats.month).toEqual({
      period: '2026-12', members: 3, consultations: 16, anonymousConsultations: 0,
      observedDays: 4, averageDailyMembers: 1, averageDailySessionsPerMember: 4,
    });
    expect(stats.byMonth[1]).toEqual({
      period: '2026-11', members: 1, consultations: 4, anonymousConsultations: null,
      observedDays: 1, averageDailyMembers: 1, averageDailySessionsPerMember: 4,
    });
    expect(stats.byMonth[2]).toEqual({
      period: '2026-10', members: null, consultations: null, anonymousConsultations: null,
      observedDays: 0, averageDailyMembers: null, averageDailySessionsPerMember: null,
    });
  });

  it('includes days without visits and weights sessions by daily distinct users, not monthly users or daily ratios', () => {
    const stats = summarizeMemberUsage([
      { memberId: 'one', date: '2026-12-01', consultations: 4 },
      { memberId: 'one', date: '2026-12-03', consultations: 1 },
      { memberId: 'two', date: '2026-12-03', consultations: 1 },
      { memberId: 'future', date: '2026-12-05', consultations: 100 },
    ], now);
    expect(stats.month.members).toBe(2);
    expect(stats.month.observedDays).toBe(4);
    expect(stats.month.averageDailyMembers).toBe(0.75);
    expect(stats.month.averageDailySessionsPerMember).toBe(2);
  });

  it('limits the first observed month to available days, including today', () => {
    const stats = summarizeMemberUsage([
      { memberId: 'one', date: '2026-12-03', consultations: 2 },
    ], now);
    expect(stats.month.observedDays).toBe(2);
    expect(stats.month.averageDailyMembers).toBe(0.5);
    expect(stats.month.averageDailySessionsPerMember).toBe(2);
  });

  it('uses full calendar months for history, including leap years and daylight-saving changes', () => {
    const stats = summarizeMemberUsage([
      { memberId: 'one', date: '2024-02-01', consultations: 1 },
      { memberId: 'one', date: '2024-02-29', consultations: 1 },
      { memberId: 'one', date: '2024-03-01', consultations: 2 },
      { memberId: 'one', date: '2024-03-31', consultations: 1 },
    ], new Date('2024-04-02T10:00:00Z'));
    expect(stats.byMonth[1].observedDays).toBe(31);
    expect(stats.byMonth[1].averageDailyMembers).toBeCloseTo(2 / 31);
    expect(stats.byMonth[1].averageDailySessionsPerMember).toBe(1.5);
    expect(stats.byMonth[2].observedDays).toBe(29);
    expect(stats.byMonth[2].averageDailyMembers).toBeCloseTo(2 / 29);
    expect(stats.month.observedDays).toBe(2);
    expect(stats.month.averageDailyMembers).toBe(0);
    expect(stats.month.averageDailySessionsPerMember).toBeNull();
  });

  it('uses the same observed days for monthly daily averages and excludes earlier partial data', () => {
    const stats = summarizeMemberUsage([
      { memberId: 'one', date: '2026-12-01', consultations: 10 },
      { memberId: 'other', date: '2026-12-01', consultations: 0 },
      { memberId: 'one', date: '2026-12-03', consultations: 2 },
      { memberId: 'one', date: '2026-12-04', consultations: 1 },
      { memberId: 'two', date: '2026-12-04', consultations: 3 },
      { memberId: 'future', date: '2026-12-05', consultations: 100 },
    ], now, [
      { date: '2026-12-02', consultations: 4 },
      { date: '2026-12-04', consultations: 2 },
      { date: '2026-12-05', consultations: 100 },
    ]);

    expect(stats.chartAveragesByMonth[0]).toEqual({
      period: '2026-12', members: 1, consultations: 2, anonymousConsultations: 2,
    });
    expect(stats.month.consultations).toBe(16);
    expect(stats.month.averageDailyMembers).toBe(1.25);
    expect(stats.chartAveragesByMonth[1]).toEqual({
      period: '2026-11', members: null, consultations: null, anonymousConsultations: null,
    });
  });

  it('uses full calendar months and leaves an unavailable anonymous series unmeasured', () => {
    const stats = summarizeMemberUsage([
      { memberId: 'one', date: '2024-02-01', consultations: 2 },
      { memberId: 'one', date: '2024-02-29', consultations: 1 },
      { memberId: 'one', date: '2024-03-01', consultations: 1 },
    ], new Date('2024-03-04T10:00:00Z'), [{ date: '2024-03-03', consultations: 1 }]);

    expect(stats.chartAveragesByMonth[1].members).toBeCloseTo(2 / 29);
    expect(stats.chartAveragesByMonth[1].consultations).toBeCloseTo(3 / 29);
    expect(stats.chartAveragesByMonth[1].anonymousConsultations).toBeNull();
    expect(stats.chartAveragesByMonth[0]).toEqual({
      period: '2024-03', members: 0, consultations: 0, anonymousConsultations: 0.5,
    });
  });

  describe('Member activity tracking', () => {
    const anonymousTokenKey = 'bcsto.member-usage.anonymous-token';
    const connectedActivityKey = 'bcsto.member-usage.connected-activity';
    let service: MemberUsageService;
    let record: jasmine.Spy;
    let recordAnonymous: jasmine.Spy;
    let listMembers: jasmine.Spy;
    let listAnonymous: jasmine.Spy;
    let authSession: jasmine.Spy;
    let visibility: jasmine.Spy;
    let recordPage: jasmine.Spy;
    let recordAnonymousPage: jasmine.Spy;
    let listPages: jasmine.Spy;

    function createService(): MemberUsageService {
      const instance = new MemberUsageService();
      Object.defineProperty(instance, 'available', { value: true });
      Object.defineProperty(instance, 'reclassificationAvailable', { value: false, configurable: true });
      Object.defineProperty(instance, 'pageStatsAvailable', { value: true, configurable: true });
      Object.defineProperty(instance, 'client', { value: {
        mutations: { recordMemberActivity: record, recordPageView: recordPage },
        models: {
          MemberUsageDaily: { list: listMembers }, AnonymousUsageDaily: { list: listAnonymous },
          PageUsageDaily: { list: listPages },
        },
      } });
      Object.defineProperty(instance, 'anonymousClient', { value: {
        mutations: { recordAnonymousActivity: recordAnonymous, recordPageView: recordAnonymousPage },
      } });
      Object.defineProperty(instance, 'authSession', { value: authSession });
      return instance;
    }

    beforeAll(() => Amplify.configure(outputs));
    beforeEach(() => {
      sessionStorage.removeItem(anonymousTokenKey);
      localStorage.removeItem(anonymousTokenKey);
      localStorage.removeItem(connectedActivityKey);
      jasmine.clock().install();
      jasmine.clock().mockDate(new Date('2026-12-04T10:00:00Z'));
      visibility = spyOnProperty(document, 'visibilityState', 'get').and.returnValue('visible');
      record = jasmine.createSpy('recordMemberActivity').and.resolveTo({ data: true });
      recordAnonymous = jasmine.createSpy('recordAnonymousActivity').and.resolveTo({ data: true });
      listMembers = jasmine.createSpy('MemberUsageDaily.list').and.resolveTo({ data: [] });
      listAnonymous = jasmine.createSpy('AnonymousUsageDaily.list').and.resolveTo({ data: [] });
      recordPage = jasmine.createSpy('recordPageView').and.resolveTo({ data: true });
      recordAnonymousPage = jasmine.createSpy('recordAnonymousPageView').and.resolveTo({ data: true });
      listPages = jasmine.createSpy('PageUsageDaily.list').and.resolveTo({ data: [] });
      authSession = jasmine.createSpy('fetchAuthSession').and.resolveTo({
        tokens: { idToken: { toString: () => 'test-id-token' } },
      });
      service = createService();
    });
    afterEach(() => {
      service.ngOnDestroy();
      sessionStorage.removeItem(anonymousTokenKey);
      localStorage.removeItem(anonymousTokenKey);
      localStorage.removeItem(connectedActivityKey);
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
      expect(recordAnonymous).toHaveBeenCalledOnceWith({});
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
      Object.defineProperty(service, 'reclassificationAvailable', { value: true });
      service.setContext(null);
      service.setContext('member');
      await service['trackingQueue'];
      expect(recordAnonymous).not.toHaveBeenCalled();
      expect(record).toHaveBeenCalledTimes(1);
      expect(localStorage.getItem(anonymousTokenKey)).toBeNull();
    });

    it('links completed anonymous activity to login and clears the token only after acknowledgement', async () => {
      Object.defineProperty(service, 'reclassificationAvailable', { value: true });
      service.setContext(null);
      await service['trackingQueue'];
      const token = localStorage.getItem(anonymousTokenKey);
      expect(token).toMatch(/^[a-f0-9]{64}$/);
      expect(recordAnonymous).toHaveBeenCalledOnceWith({ anonymousSessionToken: token });
      service.setContext('member');
      await service['trackingQueue'];
      expect(record).toHaveBeenCalledOnceWith({ memberId: 'member', anonymousSessionToken: token }, { authToken: 'test-id-token' });
      expect(localStorage.getItem(anonymousTokenKey)).toBeNull();
    });

    it('retains a token across reload or a failed login measurement, then retries the same link', async () => {
      Object.defineProperty(service, 'reclassificationAvailable', { value: true });
      const token = 'c'.repeat(64);
      localStorage.setItem(anonymousTokenKey, token);
      spyOn(console, 'warn');
      record.and.resolveTo({ data: null });
      service.setContext('member');
      await service['trackingQueue'];
      expect(service.recordingFailed).toBeTrue();
      expect(localStorage.getItem(anonymousTokenKey)).toBe(token);
      record.and.resolveTo({ data: true });
      jasmine.clock().tick(60_000);
      document.dispatchEvent(new Event('keydown'));
      await service['trackingQueue'];
      expect(record.calls.allArgs()).toEqual([
        [{ memberId: 'member', anonymousSessionToken: token }, { authToken: 'test-id-token' }],
        [{ memberId: 'member', anonymousSessionToken: token }, { authToken: 'test-id-token' }],
      ]);
      expect(localStorage.getItem(anonymousTokenKey)).toBeNull();
    });

    it('reclassifies anonymous activity when login happens in another tab without session storage', async () => {
      Object.defineProperty(service, 'reclassificationAvailable', { value: true });
      service.setContext(null);
      await service['trackingQueue'];
      const token = localStorage.getItem(anonymousTokenKey);
      expect(token).toMatch(/^[a-f0-9]{64}$/);
      expect(sessionStorage.getItem(anonymousTokenKey)).toBeNull();

      service.ngOnDestroy();
      service = createService();
      Object.defineProperty(service, 'reclassificationAvailable', { value: true });
      service.setContext('member');
      await service['trackingQueue'];

      expect(record).toHaveBeenCalledOnceWith(
        { memberId: 'member', anonymousSessionToken: token }, { authToken: 'test-id-token' },
      );
      expect(localStorage.getItem(anonymousTokenKey)).toBeNull();
    });

    it('waits for an in-flight anonymous recording in another tab before linking login', async () => {
      Object.defineProperty(service, 'reclassificationAvailable', { value: true });
      let acknowledge!: () => void;
      const started = new Promise<void>(resolveStarted => {
        recordAnonymous.and.callFake(() => new Promise(resolve => {
          acknowledge = () => resolve({ data: true });
          resolveStarted();
        }));
      });
      service.setContext(null);
      await started;
      const token = localStorage.getItem(anonymousTokenKey);
      const otherTab = createService();
      Object.defineProperty(otherTab, 'reclassificationAvailable', { value: true });
      try {
        otherTab.setContext('member');
        await Promise.resolve();
        expect(record).not.toHaveBeenCalled();

        acknowledge();
        await Promise.all([service['trackingQueue'], otherTab['trackingQueue']]);

        expect(record).toHaveBeenCalledOnceWith(
          { memberId: 'member', anonymousSessionToken: token }, { authToken: 'test-id-token' },
        );
        expect(localStorage.getItem(anonymousTokenKey)).toBeNull();
      } finally {
        acknowledge();
        otherTab.ngOnDestroy();
      }
    });

    it('migrates an existing tab token before recording login', async () => {
      Object.defineProperty(service, 'reclassificationAvailable', { value: true });
      const token = 'd'.repeat(64);
      sessionStorage.setItem(anonymousTokenKey, token);
      record.and.resolveTo({ data: null });
      spyOn(console, 'warn');

      service.setContext('member');
      await service['trackingQueue'];

      expect(record).toHaveBeenCalledOnceWith(
        { memberId: 'member', anonymousSessionToken: token }, { authToken: 'test-id-token' },
      );
      expect(localStorage.getItem(anonymousTokenKey)).toBe(token);
      expect(sessionStorage.getItem(anonymousTokenKey)).toBeNull();
    });

    it('does not erase a newer anonymous link when a pending login is acknowledged', async () => {
      Object.defineProperty(service, 'reclassificationAvailable', { value: true });
      const oldToken = 'a'.repeat(64);
      const newToken = 'b'.repeat(64);
      localStorage.setItem(anonymousTokenKey, oldToken);
      record.and.callFake(async () => {
        localStorage.setItem(anonymousTokenKey, newToken);
        return { data: true };
      });

      service.setContext('member');
      await service['trackingQueue'];

      expect(localStorage.getItem(anonymousTokenKey)).toBe(newToken);
    });

    it('keeps a connected consultation connected after logout, reload and subsequent anonymous interactions', async () => {
      service.setContext('member');
      await service['trackingQueue'];
      service.setContext(null);
      await service['trackingQueue'];
      expect(recordAnonymous).not.toHaveBeenCalled();

      service.ngOnDestroy();
      service = createService();
      jasmine.clock().tick(29 * 60_000);
      service.setContext(null);
      await service['trackingQueue'];
      expect(recordAnonymous).not.toHaveBeenCalled();
      jasmine.clock().tick(29 * 60_000);
      document.dispatchEvent(new Event('keydown'));
      await service['trackingQueue'];
      expect(recordAnonymous).not.toHaveBeenCalled();

      jasmine.clock().tick(30 * 60_000);
      document.dispatchEvent(new Event('keydown'));
      await service['trackingQueue'];
      expect(recordAnonymous).toHaveBeenCalledOnceWith({});
      expect(record).toHaveBeenCalledTimes(1);
    });

    it('does not count a stale anonymous tab separately while another tab has connected activity', async () => {
      service.setContext(null);
      await service['trackingQueue'];
      recordAnonymous.calls.reset();
      jasmine.clock().tick(60_000);
      localStorage.setItem(connectedActivityKey, String(Date.now()));

      document.dispatchEvent(new Event('scroll'));
      await service['trackingQueue'];

      expect(recordAnonymous).not.toHaveBeenCalled();
      expect(record).not.toHaveBeenCalled();
    });

    it('records each page navigation with its route only, using the current credentials without activity throttling', async () => {
      await service.trackPageView('/back/dashboard');
      expect(recordPage).toHaveBeenCalledOnceWith(
        { page: '/back/dashboard' }, { authToken: 'test-id-token' },
      );
      authSession.and.resolveTo({});
      await service.trackPageView('/front/accueil');
      await service.trackPageView('/front/actualites');
      expect(recordAnonymousPage.calls.allArgs()).toEqual([
        [{ page: '/front/accueil' }], [{ page: '/front/actualites' }],
      ]);
      expect(record).not.toHaveBeenCalled();
      expect(recordAnonymous).not.toHaveBeenCalled();
    });

    it('does not call an undeployed page API or substitute an empty ranking for missing support', async () => {
      Object.defineProperty(service, 'pageStatsAvailable', { value: false });
      await service.trackPageView('/front/accueil');
      expect(recordPage).not.toHaveBeenCalled();
      expect(recordAnonymousPage).not.toHaveBeenCalled();
      await expectAsync(service.getPageStats()).toBeRejectedWithError(/déploiement du backend/);
    });

    it('reports page recording failures and recovers on the next navigation', async () => {
      spyOn(console, 'warn');
      recordPage.and.resolveTo({ data: null, errors: [{ message: 'Unavailable' }] });
      await service.trackPageView('/front/accueil');
      expect(service.pageRecordingFailed).toBeTrue();
      expect(service.recordingFailed).toBeFalse();
      recordPage.and.resolveTo({ data: true });
      await service.trackPageView('/front/actualites');
      expect(service.pageRecordingFailed).toBeFalse();
      expect(console.warn).toHaveBeenCalled();
    });

    it('paginates page counters and limits the query to the observed twelve-month window', async () => {
      listPages.and.returnValues(
        Promise.resolve({ data: [{ page: '/front/accueil', date: '2026-12-03', views: 4 }], nextToken: 'more' }),
        Promise.resolve({ data: [{ page: '/front/accueil', date: '2026-12-04', views: 6 }] }),
      );
      const rows = await service.getPageStats();
      expect(rows.length).toBe(2);
      expect(listPages.calls.mostRecent().args[0]).toEqual(jasmine.objectContaining({
        filter: { date: { ge: '2026-01-01', le: '2026-12-04' } }, nextToken: 'more',
      }));
      listPages.and.resolveTo({ data: [], errors: [{ message: 'Access denied' }] });
      await expectAsync(service.getPageStats()).toBeRejected();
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
    expect(stats.month).toEqual({
      period: '2027-01', members: 1, consultations: 0, anonymousConsultations: 0,
      observedDays: 1, averageDailyMembers: 1, averageDailySessionsPerMember: 0,
    });
    expect(stats.byMonth[1]).toEqual({
      period: '2026-12', members: 1, consultations: 1, anonymousConsultations: null,
      observedDays: 1, averageDailyMembers: 1, averageDailySessionsPerMember: 1,
    });
  });

  it('does not present unmeasured historical periods as zero visitors', () => {
    const stats = summarizeMemberUsage([], now);
    expect(stats.today.members).toBe(0);
    expect(stats.measuredSince).toBeNull();
    expect(stats.month.averageDailyMembers).toBeNull();
    expect(stats.month.averageDailySessionsPerMember).toBeNull();
    expect(stats.byDay.every(day => day.members === null)).toBeTrue();
    expect(stats.byMonth.every(month => month.consultations === null)).toBeTrue();
  });
});
