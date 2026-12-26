import { BehaviorSubject, firstValueFrom, of } from 'rxjs';
import { Snippet } from '../interfaces/page_snippet.interface';
import { SnippetService } from './snippet.service';

function snippet(id: string, isPublic: boolean): Snippet {
  return {
    id,
    title: id,
    subtitle: '',
    content: '',
    public: isPublic,
    featured: false,
    image: '',
    file: '',
    folder: '',
    ownerPageId: 'documents',
  };
}

describe('SnippetService visibility', () => {
  it('removes private snippets when the member logs out', async () => {
    const loggedMember$ = new BehaviorSubject<any>({ id: 'member-1' });
    const service = new SnippetService(
      { logged_member$: loggedMember$ } as any,
      {} as any,
      {} as any,
      { listSnippets: () => of([snippet('public', true), snippet('private', false)]) } as any,
    );
    let visibleSnippets: Snippet[] = [];

    service.listSnippets().subscribe(snippets => {
      visibleSnippets = snippets;
    });
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(visibleSnippets.map(item => item.id)).toEqual(['public', 'private']);

    loggedMember$.next(null);

    expect(visibleSnippets.map(item => item.id)).toEqual(['public']);
  });

  it('updates without removing the image preview from the caller’s snippet', async () => {
    const source = {
      ...snippet('issue', false),
      image: 'images/cover.webp',
      image_url: 'https://example.test/cover.webp',
      pageId: 'Bridgerama',
      file: 'documents/issue.pdf',
    };
    const updateSnippet = jasmine.createSpy().and.callFake(async (input: Snippet) => input);
    const service = new SnippetService(
      { logged_member$: new BehaviorSubject({ id: 'member-1' }) } as any,
      { getPresignedUrl$: () => of('https://example.test/cover.webp') } as any,
      {} as any,
      { listSnippets: () => of([source]), updateSnippet } as any,
    );
    await firstValueFrom(service.listSnippets());

    await service.updateSnippet(source);

    expect(source.image_url).toBe('https://example.test/cover.webp');
    expect(source.pageId).toBe('Bridgerama');
    expect(updateSnippet).toHaveBeenCalledOnceWith(jasmine.objectContaining({ file: 'documents/issue.pdf' }));
    expect(updateSnippet.calls.mostRecent().args[0].image_url).toBeUndefined();
    expect(updateSnippet.calls.mostRecent().args[0].pageId).toBeUndefined();
  });
});
