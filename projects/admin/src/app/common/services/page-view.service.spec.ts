import { PageViewService } from './page-view.service';
import { firstValueFrom, of, throwError } from 'rxjs';
import { Group_names } from '../authentification/group.interface';

describe('PageViewService', () => {
  const sessionKey = 'bcso.visit.session';

  beforeEach(() => localStorage.removeItem(sessionKey));

  it('reclassifies an anonymous session in its original section', async () => {
    const now = new Date().toISOString();
    const date = now.slice(0, 10);
    const yearMonth = now.slice(0, 7);
    localStorage.setItem(sessionKey, JSON.stringify({ sessionId: 'session-1', lastSeenAt: now }));
    const db = jasmine.createSpyObj('DBhandler', [
      'readVisitSession', 'updateVisitSession', 'readVisitDailyStat', 'updateVisitDailyStat',
      'createVisitSession', 'createVisitDailyStat',
    ]);
    db.readVisitSession.and.resolveTo({
      sessionId: 'session-1', date, yearMonth, firstSeenAt: now, lastSeenAt: now,
      pageViewCount: 1, authenticated: false, section: 'front',
    });
    db.updateVisitSession.and.resolveTo();
    db.readVisitDailyStat.and.resolveTo({
      date, yearMonth, section: 'front', totalSessions: 1,
      authenticatedSessions: 0, anonymousSessions: 1, pageViews: 0,
    });
    db.updateVisitDailyStat.and.resolveTo();
    const service = new PageViewService(db);

    await service.trackVisit('/back/dashboard', true, Group_names.Admin);

    expect(db.updateVisitSession).toHaveBeenCalledWith(jasmine.objectContaining({
      sessionId: 'session-1', authenticated: true, groupName: Group_names.Admin, section: 'front',
    }));
    expect(db.updateVisitSession.calls.mostRecent().args[0].memberId).toBeUndefined();
    expect(db.updateVisitSession.calls.mostRecent().args[0].observedPageViews).toBeUndefined();
    expect(db.updateVisitSession.calls.mostRecent().args[0].ttl).toEqual(jasmine.any(Number));
    expect(db.updateVisitDailyStat).toHaveBeenCalledWith(jasmine.objectContaining({
      date, section: 'front', totalSessions: 1,
      authenticatedSessions: 1, anonymousSessions: 0,
    }));
  });

  it('serializes rapid navigations into one visit session', async () => {
    let storedSession: any = null;
    let dailyStat: any = null;
    const db = jasmine.createSpyObj('DBhandler', [
      'readVisitSession', 'updateVisitSession', 'readVisitDailyStat', 'updateVisitDailyStat',
      'createVisitSession', 'createVisitDailyStat',
    ]);
    db.createVisitSession.and.callFake(async (session: any) => {
      await Promise.resolve();
      storedSession = session;
    });
    db.readVisitSession.and.callFake(async () => storedSession);
    db.updateVisitSession.and.callFake(async (session: any) => {
      storedSession = { ...storedSession, ...session };
    });
    db.readVisitDailyStat.and.callFake(async () => dailyStat);
    db.createVisitDailyStat.and.callFake(async (stat: any) => { dailyStat = stat; });
    db.updateVisitDailyStat.and.resolveTo();
    const service = new PageViewService(db);

    await Promise.all([
      service.trackVisit('/front/accueil'),
      service.trackVisit('/front/actualites'),
    ]);

    expect(db.createVisitSession).toHaveBeenCalledTimes(1);
    expect(db.createVisitSession.calls.mostRecent().args[0].memberId).toBeUndefined();
    expect(db.createVisitSession.calls.mostRecent().args[0].ttl).toEqual(jasmine.any(Number));
    expect(db.updateVisitSession.calls.mostRecent().args[0].observedPageViews).toBe(2);
    expect(db.createVisitDailyStat).toHaveBeenCalledTimes(1);
    expect(db.updateVisitDailyStat).not.toHaveBeenCalled();
  });

  it('does not count an authentication update as another page', async () => {
    const now = new Date().toISOString();
    localStorage.setItem(sessionKey, JSON.stringify({ sessionId: 'session-1', lastSeenAt: now }));
    const db = jasmine.createSpyObj('DBhandler', [
      'readVisitSession', 'updateVisitSession', 'readVisitDailyStat', 'updateVisitDailyStat',
    ]);
    db.readVisitSession.and.resolveTo({
      sessionId: 'session-1', date: now.slice(0, 10), yearMonth: now.slice(0, 7),
      firstSeenAt: now, pageViewCount: 1, observedPageViews: 1, entryPage: '/front/accueil',
      authenticated: false, section: 'front',
    });

    db.updateVisitSession.and.resolveTo();
    db.readVisitDailyStat.and.resolveTo({
      date: now.slice(0, 10), yearMonth: now.slice(0, 7), section: 'front',
      totalSessions: 1, authenticatedSessions: 0, anonymousSessions: 1, pageViews: 0,
    });
    db.updateVisitDailyStat.and.resolveTo();

    await new PageViewService(db).trackVisit('/front/accueil', true, Group_names.Member, false);

    expect(db.updateVisitSession).toHaveBeenCalledWith(jasmine.objectContaining({
      authenticated: true, observedPageViews: 1,
    }));
  });

  it('keeps the created session when its daily aggregate fails, then reuses it on login', async () => {
    const db = jasmine.createSpyObj('DBhandler', [
      'createVisitSession', 'readVisitSession', 'updateVisitSession', 'readVisitDailyStat',
      'createVisitDailyStat',
    ]);
    db.createVisitSession.and.resolveTo();
    db.readVisitDailyStat.and.resolveTo(null);
    db.createVisitDailyStat.and.rejectWith(new Error('Daily aggregate unavailable'));
    db.updateVisitSession.and.resolveTo();
    spyOn(console, 'warn');
    const service = new PageViewService(db);

    await service.trackVisit('/front/accueil');

    const created = db.createVisitSession.calls.mostRecent().args[0];
    expect(JSON.parse(localStorage.getItem(sessionKey)!).sessionId).toBe(created.sessionId);
    db.readVisitSession.and.resolveTo(created);
    await service.trackVisit('/front/accueil', true, Group_names.Member, false);

    expect(db.createVisitSession).toHaveBeenCalledTimes(1);
    expect(db.updateVisitSession).toHaveBeenCalledWith(jasmine.objectContaining({
      sessionId: created.sessionId, authenticated: true,
    }));
    expect(console.warn).toHaveBeenCalled();
  });

  it('reports measured anonymous sessions separately from legacy and authenticated sessions', async () => {
    const db = jasmine.createSpyObj('DBhandler', ['listVisitSessions']);
    db.listVisitSessions.and.returnValue(of([
      { sessionId: 'one', date: '2026-09-04', yearMonth: '2026-09', authenticated: false, observedPageViews: 1, entryPage: '/front/accueil' },
      { sessionId: 'two', date: '2026-09-04', yearMonth: '2026-09', authenticated: false, observedPageViews: 3, entryPage: '/front/accueil' },
      { sessionId: 'other', date: '2026-09-04', yearMonth: '2026-09', authenticated: false, observedPageViews: 1, entryPage: '/front/tournois' },
      { sessionId: 'legacy', date: '2026-09-04', yearMonth: '2026-09', authenticated: false },
      { sessionId: 'member', date: '2026-09-04', yearMonth: '2026-09', authenticated: true, observedPageViews: 1, entryPage: '/front/accueil' },
      { sessionId: 'old', date: '2026-08-04', yearMonth: '2026-08', authenticated: false, observedPageViews: 1, entryPage: '/front/accueil' },
    ]));

    const stats = await firstValueFrom(new PageViewService(db).getStats(['2026-09']));

    expect(stats.anonymousDetail).toEqual({
      measured: 3, unmeasured: 1, singlePage: 2, multiplePages: 1,
      entryPages: [{ page: '/front/accueil', count: 2 }, { page: '/front/tournois', count: 1 }],
    });
  });

  it('excludes Systeme visits by default and includes them on request', async () => {
    const db = jasmine.createSpyObj('DBhandler', ['listVisitSessions']);
    db.listVisitSessions.and.returnValue(of([
      { sessionId: 'member', date: '2026-09-04', yearMonth: '2026-09', authenticated: true, groupName: Group_names.Member, section: 'front' },
      { sessionId: 'support', date: '2026-09-04', yearMonth: '2026-09', authenticated: true, groupName: Group_names.Support, section: 'front' },
      { sessionId: 'editor', date: '2026-09-04', yearMonth: '2026-09', authenticated: true, groupName: Group_names.Editor, section: 'front' },
      { sessionId: 'admin', date: '2026-09-04', yearMonth: '2026-09', authenticated: true, groupName: Group_names.Admin, section: 'front' },
      { sessionId: 'system', date: '2026-09-04', yearMonth: '2026-09', authenticated: true, groupName: Group_names.System, section: 'front' },
      { sessionId: 'anonymous', date: '2026-09-04', yearMonth: '2026-09', authenticated: false, section: 'front' },
    ]));
    const service = new PageViewService(db);

    const statsWithoutSystem = await firstValueFrom(service.getStats(['2026-09']));

    expect(statsWithoutSystem.byMonth[0]).toEqual({
      yearMonth: '2026-09',
      total: 5,
      authenticated: 4,
      members: 1,
      staff: 3,
      anonymous: 1,
    });

    const statsWithSystem = await firstValueFrom(service.getStats(['2026-09'], true));
    expect(statsWithSystem.byMonth[0]).toEqual({
      yearMonth: '2026-09',
      total: 6,
      authenticated: 5,
      members: 1,
      staff: 4,
      anonymous: 1,
    });
  });

  it('uses daily aggregates when VisitSession listing fails', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const yearMonth = today.slice(0, 7);
    const db = jasmine.createSpyObj('DBhandler', ['listVisitSessions', 'listVisitDailyStats']);
    db.listVisitSessions.and.returnValue(throwError(() => [{ message: 'Unauthorized' }]));
    db.listVisitDailyStats.and.returnValue(of([
      { date: today, section: 'back', yearMonth, totalSessions: 2, authenticatedSessions: 1, anonymousSessions: 1, pageViews: 0 },
      { date: today, section: 'front', yearMonth, totalSessions: 4, authenticatedSessions: 1, anonymousSessions: 3, pageViews: 0 },
    ]));
    const service = new PageViewService(db);

    const stats = await firstValueFrom(service.getStats([yearMonth]));

    expect(stats.usesDailyFallback).toBeTrue();
    expect(stats.todayAuthenticated).toBe(2);
    expect(stats.todayUnclassifiedAuthenticated).toBe(2);
    expect(stats.todayAnonymous).toBe(4);
    expect(stats.byMonth[0]).toEqual({
      yearMonth,
      total: 6,
      authenticated: 2,
      members: 0,
      staff: 0,
      anonymous: 4,
      unclassifiedAuthenticated: 2,
    });
  });
});