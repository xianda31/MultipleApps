import { TestBed } from '@angular/core/testing';
import { Snippet } from '../../../../../../common/interfaces/page_snippet.interface';
import { CardsImgTopRenderComponent } from './cards-img-top-render.component';

describe('CardsImgTopRenderComponent', () => {
  it('keeps content links in the DOM across change detection and updates changed content', () => {
    const fixture = TestBed.createComponent(CardsImgTopRenderComponent);
    const snippet = {
      id: 'contact', title: 'Contact', subtitle: '', content: '<a href="https://example.org">ici</a>',
      public: true, image: '', image_url: '', file: '', folder: '', featured: false, ownerPageId: 'contact',
    } satisfies Snippet;
    fixture.componentInstance.snippets = [snippet];
    fixture.detectChanges();

    const link: HTMLAnchorElement = fixture.nativeElement.querySelector('.card-text a');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.card-text a')).toBe(link);

    snippet.content = '<a href="https://example.org/new">carte</a>';
    fixture.detectChanges();
    const updatedLink: HTMLAnchorElement = fixture.nativeElement.querySelector('.card-text a');
    expect(updatedLink.textContent).toBe('carte');
    expect(updatedLink.getAttribute('href')).toBe('https://example.org/new');
  });
});
