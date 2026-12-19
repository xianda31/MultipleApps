import { BehaviorSubject, firstValueFrom, of } from 'rxjs';

import { Snippet } from '../interfaces/page_snippet.interface';
import { SnippetService } from './snippet.service';
import { HomeHighlightsService } from './home-highlights.service';

describe('HomeHighlightsService', () => {
  it('selects featured snippets and orders them by publication date', async () => {
    const snippets = [
      { id: 'regular', title: 'Regular', content: '<p>Text</p>', featured: false, publishedAt: '2026-09-20' },
      { id: 'older', title: 'Older', content: '<p>Text</p>', featured: true, publishedAt: '2026-08-10' },
      { id: 'newer', title: 'Newer', content: '<p>Text</p>', featured: true, publishedAt: '2026-09-10' },
    ] as Snippet[];
    const snippetService = jasmine.createSpyObj<SnippetService>('SnippetService', ['listSnippets']);
    snippetService.listSnippets.and.returnValue(of(snippets));
    const service = new HomeHighlightsService(snippetService);

    const highlights = await firstValueFrom(service.listHighlights());

    expect(highlights.map(snippet => snippet.id)).toEqual(['newer', 'older']);
  });

  it('hides incomplete featured articles until completed, without requiring an image', () => {
    const snippets = new BehaviorSubject([
      { id: 'empty-content', title: 'W.', content: '', image: '', featured: true },
      { id: 'empty-title', title: '  ', content: '<p>Text</p>', featured: true },
      { id: 'no-image', title: 'Complete', content: '<p>Text</p>', image: '', featured: true },
    ] as Snippet[]);
    const snippetService = jasmine.createSpyObj<SnippetService>('SnippetService', ['listSnippets']);
    snippetService.listSnippets.and.returnValue(snippets.asObservable());
    spyOn(console, 'warn');
    const service = new HomeHighlightsService(snippetService);
    const emissions: string[][] = [];
    const subscription = service.listHighlights().subscribe(items => emissions.push(items.map(item => item.id)));

    snippets.next(snippets.value.map(item =>
      item.id === 'empty-content' ? { ...item, content: '<p>Completed</p>' } : item));

    expect(emissions).toEqual([['no-image'], ['empty-content', 'no-image']]);
    expect(console.warn).toHaveBeenCalled();
    subscription.unsubscribe();
  });
});
