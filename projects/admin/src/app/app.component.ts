import { Component, Inject, OnInit } from '@angular/core';
import { Router, RouterModule, NavigationEnd } from '@angular/router';
import { APP_SANDBOX } from './app.config';
import { filter } from 'rxjs/operators';
import { AuthentificationService } from './common/authentification/authentification.service';
import { FfbAvailabilityService } from './common/services/ffb-availability.service';
import { combineLatest, distinctUntilChanged, map } from 'rxjs';
import { MemberUsageService } from './common/services/member-usage.service';
import { environment } from '../environments/environment';

interface UsageRoute {
  routeConfig: { path?: string } | null;
  firstChild: UsageRoute | null;
}

export function usagePagePath(root: UsageRoute): string {
  const paths: string[] = [];
  let route: UsageRoute | null = root;
  while (route) {
    const path = route.routeConfig?.path;
    if (path === '**') {
      paths.push('autres');
      break;
    }
    if (path) {
      paths.push(...path.split('/').filter(Boolean).map(segment =>
        segment.startsWith(':') || !/^[a-zA-Z0-9_-]+$/.test(segment) ? ':param' : segment
      ));
    }
    route = route.firstChild;
  }
  return paths[0] === 'front' || paths[0] === 'back' ? '/' + paths.join('/') : '/autres';
}

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [RouterModule],
  templateUrl: './app.component.html',
  styleUrl: './app.component.scss'
})

export class AppComponent implements OnInit {
  sandbox: boolean = false;
  readonly portableTraining = environment.portable_training;
  
  constructor(
    @Inject(APP_SANDBOX) sandboxFlag: boolean,
    private router: Router,
    private authService: AuthentificationService,
    private ffbAvailability: FfbAvailabilityService,
    private memberUsage: MemberUsageService,
  ) {
    this.sandbox = sandboxFlag;
  }

  ngOnInit(): void {
    this.ffbAvailability.startMonitoring();
    const navigation$ = this.router.events.pipe(filter((event): event is NavigationEnd => event instanceof NavigationEnd));
    navigation$.subscribe(event => {
      if (event.urlAfterRedirects.split(/[?#]/, 1)[0] !== '/') {
        void this.memberUsage.trackPageView(usagePagePath(this.router.routerState.snapshot.root));
      }
    });
    combineLatest([
      navigation$,
      this.authService.isRestoringSession$,
      this.authService.logged_member$,
    ]).pipe(
      filter(([, isRestoring]) => !isRestoring),
      map(([event, , member]) => ({
        event,
        memberId: member?.id ?? null,
      })),
      distinctUntilChanged((previous, current) =>
        previous.event.id === current.event.id && previous.memberId === current.memberId
      )
    ).subscribe(({ memberId }) => {
      this.memberUsage.setContext(memberId);
    });
  }
}
