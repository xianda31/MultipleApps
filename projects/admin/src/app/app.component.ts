import { Component, Inject, OnInit } from '@angular/core';
import { Router, RouterModule, NavigationEnd } from '@angular/router';
import { APP_SANDBOX } from './app.config';
import { filter } from 'rxjs/operators';
import { PageViewService } from './common/services/page-view.service';
import { AuthentificationService } from './common/authentification/authentification.service';
import { FfbAvailabilityService } from './common/services/ffb-availability.service';
import { combineLatest, distinctUntilChanged, map } from 'rxjs';
import { GroupService } from './common/authentification/group.service';
import { MemberUsageService } from './common/services/member-usage.service';
import { environment } from '../environments/environment';

interface VisitRoute {
  routeConfig: { path?: string } | null;
  firstChild: VisitRoute | null;
}

export function visitEntryPage(root: VisitRoute): string {
  const paths: string[] = [];
  let route: VisitRoute | null = root;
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
  if (paths[0] === 'back') return '/back';
  return paths[0] === 'front' ? '/' + paths.join('/') : '/autres';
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
    private pageViewService: PageViewService,
    private authService: AuthentificationService,
    private ffbAvailability: FfbAvailabilityService,
    private groupService: GroupService,
    private memberUsage: MemberUsageService,
  ) {
    this.sandbox = sandboxFlag;
  }

  ngOnInit(): void {
    this.ffbAvailability.startMonitoring();
    let lastNavigationId: number | undefined;
    combineLatest([
      this.router.events.pipe(filter((event): event is NavigationEnd => event instanceof NavigationEnd)),
      this.authService.isRestoringSession$,
      this.authService.logged_member$,
    ]).pipe(
      filter(([, isRestoring]) => !isRestoring),
      map(([event, , member]) => ({
        event,
        authenticated: !!member,
        memberId: member?.id ?? null,
      })),
      distinctUntilChanged((previous, current) =>
        previous.event.id === current.event.id && previous.memberId === current.memberId
      )
    ).subscribe(({ event, authenticated, memberId }) => {
      this.memberUsage.setContext(memberId);
      const isNavigation = event.id !== lastNavigationId;
      lastNavigationId = event.id;
      const groupName = authenticated
        ? this.groupService.getCurrentUserGroups().then(groups => groups[0])
        : undefined;
      void this.pageViewService.trackVisit(
        event.urlAfterRedirects, authenticated, groupName, isNavigation,
        visitEntryPage(this.router.routerState.snapshot.root)
      );
    });
  }
}
