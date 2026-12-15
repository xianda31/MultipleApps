import { routes } from './app.routes';

describe('application routes', () => {
  it('keeps the legacy admin prefix mapped to the back office', () => {
    const adminRoute = routes.find(route => route.path === 'admin');

    expect(adminRoute?.redirectTo).toBe('back');
    expect(adminRoute?.pathMatch).toBe('prefix');
  });

  it('resolves invitation links before the front catch-all without adding a menu entry', () => {
    const invitation = routes.findIndex(route => route.path === 'front/creation-compte');
    const front = routes.findIndex(route => route.path === 'front');
    expect(invitation).toBeGreaterThan(-1);
    expect(invitation).toBeLessThan(front);
    expect(routes[invitation].loadComponent).toBeDefined();
  });
});
