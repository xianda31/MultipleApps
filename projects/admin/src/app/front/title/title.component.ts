import { Component, OnDestroy, OnInit } from '@angular/core';
import { TitleService } from './title.service';
import { Observable, Subscription } from 'rxjs';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { NavItemsService } from '../../common/services/navitem.service';
import { Router, NavigationEnd, PRIMARY_OUTLET, Routes } from '@angular/router';
import { filter } from 'rxjs/operators';

@Component({
  selector: 'app-title',
  standalone: true,
  imports: [CommonModule, RouterModule],
  templateUrl: './title.component.html',
  styleUrl: './title.component.scss'
})
export class TitleComponent implements OnInit, OnDestroy {
  title$!: Observable<string>;
  breadcrumb: Array<{label: string, path: string[] | null}> = [];
  private readonly subscriptions = new Subscription();

  constructor(
    private titleService: TitleService,
    private navItemsService: NavItemsService,
    private router: Router,
  ) { }

  ngOnInit(): void {
    this.title$ = this.titleService.Title$;
    this.subscriptions.add(this.router.events.pipe(
      filter(event => event instanceof NavigationEnd)
    ).subscribe(() => {
      this.buildBreadcrumb();
    }));
    this.subscriptions.add(this.titleService.breadcrumbLabelChanges$.subscribe(() => this.buildBreadcrumb()));
    this.buildBreadcrumb();
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
  }

  buildBreadcrumb(): void {
    const segments = this.router.parseUrl(this.router.url).root.children[PRIMARY_OUTLET]?.segments.map(segment => segment.path) ?? [];
    const breadcrumb: Array<{label: string, path: string[] | null}> = [];
    const menuItems = this.navItemsService.getMenuStructure()
      .flatMap(mg => [mg.navitem, ...(mg.childs || []).map(c => c.navitem)]);
    let activeRoute = this.router.routerState.root;
    const activePaths = new Set<string>();
    while (activeRoute.firstChild) {
      activeRoute = activeRoute.firstChild;
      if (activeRoute.snapshot.routeConfig?.component || activeRoute.snapshot.routeConfig?.loadComponent) {
        activePaths.add(JSON.stringify(activeRoute.snapshot.pathFromRoot.flatMap(part => part.url.map(segment => segment.path))));
      }
    }
    const dynamicLabel = this.titleService.getBreadcrumbLabel(activeRoute);
    for (let index = 0; index < segments.length; index++) {
      const seg = segments[index];
      if (index === 0 && seg === 'front') continue;
      const pathSegments = segments.slice(0, index + 1);
      const menuPath = pathSegments[0] === 'front' ? pathSegments.slice(1).join('/') : pathSegments.join('/');
      const navitem = menuItems.find(ni => ni.path === menuPath || ni.path === seg);
      const isLast = index === segments.length - 1;
      const validAncestor = !isLast && (activePaths.has(JSON.stringify(pathSegments))
        || this.hasStaticRoute(this.router.config, pathSegments));
      breadcrumb.push({
        label: isLast && dynamicLabel ? dynamicLabel : navitem?.label || seg,
        path: validAncestor ? ['/', ...pathSegments] : null
      });
    }
    this.breadcrumb = breadcrumb;
  }

  private hasStaticRoute(routes: Routes, segments: string[]): boolean {
    return routes.some(route => {
      if (route.outlet && route.outlet !== PRIMARY_OUTLET || route.path === undefined || route.path === '**') return false;
      const parts = route.path.split('/').filter(Boolean);
      if (parts.some((part, index) => part.startsWith(':') || part !== segments[index])) return false;
      const remaining = segments.slice(parts.length);
      if (!remaining.length) {
        return !!(route.component || route.loadComponent || route.loadChildren || route.redirectTo
          || route.children && this.hasStaticRoute(route.children, remaining));
      }
      return route.pathMatch !== 'full' && !!route.children && this.hasStaticRoute(route.children, remaining);
    });
  }
}
