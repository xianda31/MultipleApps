import { Snippet } from '../../../../../../common/interfaces/page_snippet.interface';
import { ALaUneRenderComponent, findRecentHighlightIds } from './a-la-une-render.component';
import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { Router } from '@angular/router';
import { NgbPopoverConfig } from '@ng-bootstrap/ng-bootstrap';
import { of } from 'rxjs';
import { SystemDataService } from '../../../../../../common/services/system-data.service';
import { InternalLinkRoutingService } from '../../../../../../common/services/internal-link-routing.service';

describe('Homepage news image preview', () => {
  let fixture: ComponentFixture<ALaUneRenderComponent>;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [ALaUneRenderComponent],
      providers: [
        { provide: Router, useValue: {} },
        { provide: SystemDataService, useValue: { get_ui_settings: () => of({}) } },
        { provide: InternalLinkRoutingService, useValue: { attachGlobalPointerHandler: () => undefined } },
      ],
    });
    TestBed.inject(NgbPopoverConfig).animation = false;
    fixture = TestBed.createComponent(ALaUneRenderComponent);
    fixture.componentRef.setInput('snippets', [{
      id: 'news', title: 'Une actualité', subtitle: '', content: '',
      public: true, image: '', image_url: '/test-news.png',
      file: '', folder: '', featured: true, ownerPageId: 'news',
    } satisfies Snippet]);
  });

  it('keeps the existing image display when preview is not enabled', fakeAsync(() => {
    fixture.detectChanges();
    tick();

    expect(fixture.nativeElement.querySelector('.image-preview-trigger')).toBeNull();
    expect(fixture.nativeElement.querySelector('.inline-image-frame img').getAttribute('src')).toBe('/test-news.png');
  }));

  it('opens the full image outside the card on hover and closes when leaving', fakeAsync(() => {
    fixture.componentRef.setInput('imagePreview', true);
    fixture.detectChanges();
    const trigger: HTMLButtonElement = fixture.nativeElement.querySelector('.image-preview-trigger');
    trigger.dispatchEvent(new MouseEvent('mouseenter'));
    tick(200);
    fixture.detectChanges();

    const image = document.body.querySelector<HTMLImageElement>('.news-image-popover .news-image-preview');
    expect(image?.getAttribute('src')).toBe('/test-news.png');
    expect(image?.alt).toBe('Une actualité');
    expect(fixture.nativeElement.querySelector('.news-image-popover')).toBeNull();

    trigger.dispatchEvent(new MouseEvent('mouseleave'));
    tick(150);
    expect(document.body.querySelector('.news-image-popover')).toBeNull();
  }));

  it('supports touch clicks and keyboard focus without opening an article', fakeAsync(() => {
    fixture.componentRef.setInput('imagePreview', true);
    fixture.detectChanges();
    const trigger: HTMLButtonElement = fixture.nativeElement.querySelector('.image-preview-trigger');

    trigger.dispatchEvent(new FocusEvent('focusin'));
    tick(200);
    expect(document.body.querySelector('.news-image-popover')).not.toBeNull();
    trigger.dispatchEvent(new FocusEvent('focusout'));
    tick(150);
    expect(document.body.querySelector('.news-image-popover')).toBeNull();

    trigger.click();
    tick();
    expect(document.body.querySelector('.news-image-popover')).not.toBeNull();
    fixture.destroy();
    tick();
    expect(document.body.querySelector('.news-image-popover')).toBeNull();
  }));
});

describe('findRecentHighlightIds', () => {
  const now = Date.parse('2026-10-20T12:00:00.000Z');

  it('returns every publication from the last seven days', () => {
    const snippets = [
      snippet('older', '2026-10-15T08:00:00.000Z'),
      snippet('newest', '2026-10-19T18:00:00.000Z'),
      snippet('middle', '2026-10-18T08:00:00.000Z'),
    ];

    expect(Array.from(findRecentHighlightIds(snippets, now))).toEqual([
      'older',
      'newest',
      'middle',
    ]);
  });

  it('returns an empty set when every publication is older than seven days', () => {
    expect(findRecentHighlightIds([
      snippet('old', '2026-10-12T11:59:59.000Z'),
    ], now).size).toBe(0);
  });

  it('ignores invalid and future publication dates', () => {
    expect(findRecentHighlightIds([
      snippet('invalid', 'not-a-date'),
      snippet('future', '2026-10-21T08:00:00.000Z'),
    ], now).size).toBe(0);
  });

  function snippet(id: string, publishedAt: string): Snippet {
    return {
      id,
      publishedAt,
      title: id,
      subtitle: '',
      content: '',
      public: true,
      image: '',
      file: '',
      folder: '',
      featured: true,
      ownerPageId: 'news',
    };
  }
});
