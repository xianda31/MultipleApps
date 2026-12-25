import { AppComponent, usagePagePath } from './app.component';
import { ActivatedRouteSnapshot, NavigationEnd, Router, RouterState, RouterStateSnapshot } from '@angular/router';
import { BehaviorSubject, Subject } from 'rxjs';
import { AuthentificationService } from './common/authentification/authentification.service';
import { FfbAvailabilityService } from './common/services/ffb-availability.service';
import { MemberUsageService } from './common/services/member-usage.service';
import { Member } from './common/interfaces/member.interface';

describe('usagePagePath', () => {
  it('uses configured route templates rather than parameter values', () => {
    const root = {
      routeConfig: null,
      firstChild: {
        routeConfig: { path: 'front' },
        firstChild: {
          routeConfig: { path: 'albums/:albumId' },
          firstChild: null,
        },
      },
    };

    expect(usagePagePath(root)).toBe('/front/albums/:param');
  });

  it('groups unknown routes and preserves back-office route templates without personal values', () => {
    expect(usagePagePath({
      routeConfig: { path: 'front' },
      firstChild: { routeConfig: { path: '**' }, firstChild: null },
    })).toBe('/front/autres');
    expect(usagePagePath({
      routeConfig: { path: 'back' },
      firstChild: { routeConfig: { path: 'members/:id' }, firstChild: null },
    })).toBe('/back/members/:param');
  });

  it('keeps the tournament route readable while hiding its identifier in page statistics', () => {
    expect(usagePagePath({
      routeConfig: { path: 'front' },
      firstChild: { routeConfig: { path: 'accueil/tournoi/:tournament_id' }, firstChild: null },
    })).toBe('/front/accueil/tournoi/:param');
  });
});

describe('Page usage navigation', () => {
  it('counts each navigation during restoration, without recounting on authentication changes', () => {
    const navigation = new Subject<NavigationEnd>();
    const restoring = new BehaviorSubject(true);
    const member = new BehaviorSubject<Member | null>(null);
    const usage = jasmine.createSpyObj<MemberUsageService>('MemberUsageService', ['setContext', 'trackPageView']);
    const leaf = jasmine.createSpyObj<ActivatedRouteSnapshot>('LeafRoute', [], {
      routeConfig: { path: 'albums/:id' }, firstChild: null,
    });
    const root = jasmine.createSpyObj<ActivatedRouteSnapshot>('RootRoute', [], {
      routeConfig: { path: 'front' }, firstChild: leaf,
    });
    const snapshot = jasmine.createSpyObj<RouterStateSnapshot>('RouterStateSnapshot', [], { root });
    const routerState = jasmine.createSpyObj<RouterState>('RouterState', [], { snapshot });
    const router = jasmine.createSpyObj<Router>('Router', [], {
      events: navigation.asObservable(),
      routerState,
    });
    const auth = jasmine.createSpyObj<AuthentificationService>('AuthentificationService', [], {
      isRestoringSession$: restoring.asObservable(), logged_member$: member.asObservable(),
    });
    const ffb = jasmine.createSpyObj<FfbAvailabilityService>('FfbAvailabilityService', ['startMonitoring']);
    new AppComponent(false, router, auth, ffb, usage).ngOnInit();

    navigation.next(new NavigationEnd(1, '/front/albums/private-value?email=private', '/front/albums/private-value?email=private'));
    expect(usage.trackPageView).toHaveBeenCalledOnceWith('/front/albums/:param');
    expect(usage.setContext).not.toHaveBeenCalled();
    navigation.next(new NavigationEnd(2, '/front/albums/another-value', '/front/albums/another-value'));
    expect(usage.trackPageView).toHaveBeenCalledTimes(2);
    restoring.next(false);
    expect(usage.setContext).toHaveBeenCalledOnceWith(null);

    member.next(jasmine.createSpyObj<Member>('Member', [], { id: 'one' }));
    member.next(null);
    expect(usage.trackPageView).toHaveBeenCalledTimes(2);
    navigation.next(new NavigationEnd(3, '/front/albums/third-value', '/front/albums/third-value'));
    expect(usage.trackPageView).toHaveBeenCalledTimes(3);

    usage.setContext.calls.reset();
    navigation.next(new NavigationEnd(4, '/', '/'));
    navigation.next(new NavigationEnd(5, '/?source=test', '/?source=test'));
    navigation.next(new NavigationEnd(6, '/#section', '/#section'));
    expect(usage.trackPageView).toHaveBeenCalledTimes(3);
    expect(usage.setContext).toHaveBeenCalledTimes(3);

    navigation.next(new NavigationEnd(7, '/', '/front/albums/redirected'));
    expect(usage.trackPageView).toHaveBeenCalledTimes(4);
    expect(usage.trackPageView).toHaveBeenCalledWith('/front/albums/:param');
    navigation.complete();
    restoring.complete();
    member.complete();
  });
});
