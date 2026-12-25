import { ContactUsComponent } from '../../front/front/contact-us/contact-us.component';
import { TournamentComponent } from '../tournaments/tournament/tournament.component';
import { NAVITEM_LOGGING_CRITERIA, NAVITEM_POSITION, NAVITEM_TYPE, NavItem } from '../interfaces/navitem.interface';
import { NAVITEM_PLUGIN } from '../interfaces/plugin.interface';
import { NavItemsService } from './navitem.service';

describe('Contact plugin routing', () => {
  it('routes a configured public contact menu item to the dedicated component', () => {
    const service = new NavItemsService(null!, null!, null!);
    const item: NavItem = {
      id: 'contact', sandbox: true, type: NAVITEM_TYPE.PLUGIN, plugin_name: NAVITEM_PLUGIN.CONTACT_US,
      label: 'Nous contacter', slug: 'nous_contacter', path: 'le_club/nous_contacter',
      rank: 0, logging_criteria: NAVITEM_LOGGING_CRITERIA.ANY, group_level: 1,
      position: NAVITEM_POSITION.NAVBAR, pre_label: null
    };

    const routes = service.generateFrontRoutes([item]);
    const route = routes[0].children?.find(child => child.path === item.path);
    expect(route?.component).toBe(ContactUsComponent);
    expect(route?.canActivate).toBeUndefined();
  });

  describe('Home tournament routing', () => {
    it('generates the tournament detail route under the configured home path', () => {
      const service = new NavItemsService(null!, null!, null!);
      const item: NavItem = {
        id: 'home', sandbox: true, type: NAVITEM_TYPE.PLUGIN, plugin_name: NAVITEM_PLUGIN.HOME,
        label: 'Accueil', slug: 'accueil', path: 'accueil',
        rank: 0, logging_criteria: NAVITEM_LOGGING_CRITERIA.ANY, group_level: 1,
        position: NAVITEM_POSITION.BRAND, pre_label: null
      };

      const routes = service.generateFrontRoutes([item]);
      const children = routes[0].children ?? [];
      expect(children.find(child => child.path === 'accueil/tournoi/:tournament_id')?.component)
        .toBe(TournamentComponent);
      expect(children.some(child => child.path === 'accueil/:tournament_id')).toBeFalse();
    });
  });
});
