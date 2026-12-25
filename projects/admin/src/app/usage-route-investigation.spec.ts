import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NavigationCancel, NavigationEnd, Router, RouterOutlet, provideRouter } from '@angular/router';
import { EntryRedirectComponent } from './entry-redirect.component';
import { LocalStorageService } from './back/services/local-storage.service';
import { usagePagePath } from './app.component';

@Component({ standalone: true, imports: [RouterOutlet], template: '<router-outlet />' })
class RootComponent {}

@Component({ standalone: true, template: '' })
class PageComponent {}

describe('temporary route investigation', () => {
  it('records completed root and front navigations', async () => {
    TestBed.configureTestingModule({
      imports: [RootComponent],
      providers: [
        provideRouter([
          { path: '', component: EntryRedirectComponent },
          { path: 'front', component: PageComponent },
          { path: 'back', component: PageComponent },
        ]),
        { provide: LocalStorageService, useValue: { getItem: () => 'front' } },
      ],
    });
    const router = TestBed.inject(Router);
    const events: string[] = [];
    router.events.subscribe(event => {
      if (event instanceof NavigationEnd) {
        events.push(`end ${event.urlAfterRedirects} ${usagePagePath(router.routerState.snapshot.root)}`);
      } else if (event instanceof NavigationCancel) {
        events.push(`cancel ${event.url}`);
      }
    });
    const fixture = TestBed.createComponent(RootComponent);
    fixture.detectChanges();
    await router.navigateByUrl('/');
    await new Promise(resolve => setTimeout(resolve, 30));
    console.log('ROUTE_INVESTIGATION', JSON.stringify(events));
    expect(events.length).toBeGreaterThan(0);
    fixture.destroy();
  });
});
