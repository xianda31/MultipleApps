const handledExternalLinks = new WeakSet<HTMLAnchorElement>();

export function externalNavigationUrl(href: string): string {
  try {
    const url = new URL(href);
    const isGoogleMaps = /(^|\.)google\.[a-z.]+$/i.test(url.hostname)
      && (url.pathname === '/maps' || url.pathname.startsWith('/maps/'));

    if (isGoogleMaps && url.searchParams.get('output')?.toLowerCase() === 'embed') {
      url.searchParams.delete('output');
      return url.toString();
    }
  } catch (error) {
    console.warn('Cannot normalize external link URL:', href, error);
  }

  return href;
}

export function attachExternalLinkHandler(root: HTMLElement) {
  root.querySelectorAll('a').forEach((a: HTMLAnchorElement) => {
    if (handledExternalLinks.has(a)) return;
    handledExternalLinks.add(a);
    a.addEventListener('click', () => {
      const href = a.getAttribute('href');
      if (!href) return;
      if (/^https?:\/\//i.test(href)) {
        a.setAttribute('href', externalNavigationUrl(href));
        a.setAttribute('target', '_blank');
        a.setAttribute('rel', 'noopener noreferrer');
      }
    });
  });
}
