import { Injectable } from '@angular/core';
import { ActivatedRoute, ActivatedRouteSnapshot } from '@angular/router';
import { BehaviorSubject, Subject } from 'rxjs';

@Injectable({
  providedIn: 'root'
})
export class TitleService {

  _title$ : BehaviorSubject<string> = new BehaviorSubject<string>('Default Title');
  private readonly breadcrumbLabels = new WeakMap<ActivatedRoute, Map<string, string>>();
  private readonly breadcrumbLabelChanges = new Subject<void>();
  readonly breadcrumbLabelChanges$ = this.breadcrumbLabelChanges.asObservable();
  constructor() { }

get Title$() {
    return this._title$.asObservable();
  }

  setTitle(title: string): void {
    this._title$.next(title);
  }

  setBreadcrumbLabel(route: ActivatedRoute, snapshot: ActivatedRouteSnapshot, label: string): void {
    let labels = this.breadcrumbLabels.get(route);
    if (!labels) {
      labels = new Map<string, string>();
      this.breadcrumbLabels.set(route, labels);
    }
    labels.set(this.routePath(snapshot), label);
    this.breadcrumbLabelChanges.next();
  }

  getBreadcrumbLabel(route: ActivatedRoute): string | undefined {
    return this.breadcrumbLabels.get(route)?.get(this.routePath(route.snapshot));
  }

  private routePath(snapshot: ActivatedRouteSnapshot): string {
    return JSON.stringify(snapshot.pathFromRoot.flatMap(part => part.url.map(segment => segment.path)));
  }
}
