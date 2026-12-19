import { externalNavigationUrl } from './util_click_handler';

describe('externalNavigationUrl', () => {
  it('removes the embed output from a Google Maps navigation URL', () => {
    const href = 'https://www.google.com/maps?q=Bridge+Club+Saint-Orens&output=embed';

    expect(externalNavigationUrl(href))
      .toBe('https://www.google.com/maps?q=Bridge+Club+Saint-Orens');
  });

  it('leaves regular external links unchanged', () => {
    const href = 'https://example.org/page?output=embed';

    expect(externalNavigationUrl(href)).toBe(href);
  });
});
