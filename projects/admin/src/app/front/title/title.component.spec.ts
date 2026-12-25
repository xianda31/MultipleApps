import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, RouterOutlet, provideRouter } from '@angular/router';
import { NavItemsService } from '../../common/services/navitem.service';
import { TitleComponent } from './title.component';
import { TitleService } from './title.service';

@Component({ standalone: true, template: '' })
class PageStub {}

@Component({ standalone: true, imports: [TitleComponent, RouterOutlet], template: '<app-title /><router-outlet />' })
class HostComponent {}

describe('TitleComponent breadcrumb', () => {
  let fixture: ComponentFixture<HostComponent>;
  let router: Router;
  let titles: TitleService;

  beforeEach(async () => {
    const navItems = jasmine.createSpyObj<NavItemsService>('NavItemsService', ['getMenuStructure']);
    navItems.getMenuStructure.and.returnValue([]);
    await TestBed.configureTestingModule({
      imports: [HostComponent],
      providers: [
        { provide: NavItemsService, useValue: navItems },
        provideRouter([{
          path: 'front', children: [
            { path: 'accueil', component: PageStub },
            { path: 'accueil/tournoi/:tournament_id', component: PageStub },
            { path: 'accueil/:snippet_id', component: PageStub },
            { path: '**', component: PageStub },
          ],
        }]),
      ],
    }).compileComponents();
    router = TestBed.inject(Router);
    titles = TestBed.inject(TitleService);
    fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
  });

  function leafRoute(): ActivatedRoute {
    let route = router.routerState.root;
    while (route.firstChild) route = route.firstChild;
    return route;
  }

  function labels(): string[] {
    return Array.from(fixture.nativeElement.querySelectorAll('.breadcrumb-item') as NodeListOf<HTMLElement>,
      item => item.textContent?.trim() ?? '');
  }

  it('links only actual ancestors and navigates to the home page', async () => {
    await router.navigateByUrl('/front/accueil/tournoi/123?source=test#detail');
    fixture.detectChanges();

    expect(labels()).toEqual(['accueil', 'tournoi', '123']);
    const links: NodeListOf<HTMLAnchorElement> = fixture.nativeElement.querySelectorAll('.breadcrumb-item a');
    expect(links.length).toBe(1);
    expect(links[0].getAttribute('href')).toBe('/front/accueil');
    expect(fixture.nativeElement.querySelector('[aria-current="page"]').textContent.trim()).toBe('123');

    links[0].click();
    await fixture.whenStable();
    expect(router.url).toBe('/front/accueil');
  });

  it('updates the last label without leaking stale names across route parameters', async () => {
    await router.navigateByUrl('/front/accueil/tournoi/123');
    fixture.detectChanges();
    const route = leafRoute();
    const firstSnapshot = route.snapshot;
    titles.setBreadcrumbLabel(route, firstSnapshot, 'Tournoi du lundi');
    fixture.detectChanges();
    expect(labels()).toEqual(['accueil', 'tournoi', 'Tournoi du lundi']);

    await router.navigateByUrl('/front/accueil/tournoi/456');
    fixture.detectChanges();
    expect(labels()).toEqual(['accueil', 'tournoi', '456']);
    const secondRoute = leafRoute();
    titles.setBreadcrumbLabel(secondRoute, secondRoute.snapshot, 'Tournoi du mercredi');
    titles.setBreadcrumbLabel(route, firstSnapshot, 'Ancienne réponse');
    fixture.detectChanges();
    expect(labels()).toEqual(['accueil', 'tournoi', 'Tournoi du mercredi']);

    await router.navigateByUrl('/front/accueil/tournoi/456?source=mail');
    fixture.detectChanges();
    expect(labels()).toEqual(['accueil', 'tournoi', 'Tournoi du mercredi']);

    await router.navigateByUrl('/front/accueil');
    fixture.detectChanges();
    expect(labels()).toEqual(['accueil']);
  });
});
