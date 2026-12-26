import { firstValueFrom, of } from 'rxjs';
import { AuthGuard } from '../../auth.guard';
import { LibraryDocumentComponent } from '../../front/library/library-document.component';
import { NavItem, NAVITEM_LOGGING_CRITERIA, NAVITEM_POSITION, NAVITEM_TYPE } from '../interfaces/navitem.interface';
import { PAGE_TEMPLATES } from '../interfaces/page_snippet.interface';
import { DBhandler } from './graphQL.service';
import { NavItemsService } from './navitem.service';
import { PageService } from './page.service';

describe('Library page routing', () => {
  it('creates a guarded document route only for a configured library page', async () => {
    const library: NavItem = {
      id: 'library', sandbox: true, type: NAVITEM_TYPE.CUSTOM_PAGE,
      label: 'Bridgerama', slug: 'bridgerama', path: 'librairie/bridgerama',
      page_id: 'library-page', rank: 0, logging_criteria: NAVITEM_LOGGING_CRITERIA.LOGGED_ONLY,
      group_level: 1, position: NAVITEM_POSITION.NAVBAR, pre_label: null,
    };
    const other: NavItem = {
      ...library, id: 'other', path: 'other', page_id: 'other-page',
      logging_criteria: NAVITEM_LOGGING_CRITERIA.ANY,
    };
    const db = jasmine.createSpyObj<DBhandler>('DBhandler', ['listNavItems']);
    db.listNavItems.and.returnValue(of([library, other]));
    const pages = jasmine.createSpyObj<PageService>('PageService', ['listPages']);
    pages.listPages.and.returnValue(of([
      { id: 'library-page', title: 'Bridgerama', template: PAGE_TEMPLATES.LIBRARY, snippet_ids: [] },
      { id: 'other-page', title: 'Other', template: PAGE_TEMPLATES.PUBLICATION, snippet_ids: [] },
    ]));
    const service = new NavItemsService(null!, db, pages);

    const routes = await firstValueFrom(service.getFrontRoutes(true));
    const children = routes[0].children ?? [];
    const pageRoute = children.find(route => route.path === library.path);
    const documentRoute = children.find(route => route.path === `${library.path}/:snippet_id`);
    expect(pageRoute?.canActivate).toEqual([AuthGuard]);
    expect(documentRoute?.component).toBe(LibraryDocumentComponent);
    expect(documentRoute?.canActivate).toEqual([AuthGuard]);
    expect(documentRoute?.data?.['page_id']).toBe('library-page');
    expect(children.some(route => route.path === 'other/:snippet_id')).toBeFalse();
  });
});
