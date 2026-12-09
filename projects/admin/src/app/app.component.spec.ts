import { visitEntryPage } from './app.component';

describe('visitEntryPage', () => {
  it('uses configured route templates rather than parameter values', () => {
    const root = {
      routeConfig: null,
      firstChild: {
        routeConfig: { path: 'front' },
        firstChild: {
          routeConfig: { path: 'albums/:albumId' },
          firstChild: null,
        },
      },
    };

    expect(visitEntryPage(root)).toBe('/front/albums/:param');
  });

  it('groups unknown and back-office routes without recording their paths', () => {
    expect(visitEntryPage({
      routeConfig: { path: 'front' },
      firstChild: { routeConfig: { path: '**' }, firstChild: null },
    })).toBe('/front/autres');
    expect(visitEntryPage({
      routeConfig: { path: 'back' },
      firstChild: { routeConfig: { path: 'members/:id' }, firstChild: null },
    })).toBe('/back');
  });
});
