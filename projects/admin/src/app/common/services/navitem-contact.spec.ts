import { ContactUsComponent } from '../../front/front/contact-us/contact-us.component';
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
});
