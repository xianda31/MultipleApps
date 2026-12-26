import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { of } from 'rxjs';
import { PdfViewerComponent } from '../../back/pdf-viewer/pdf-viewer.component';
import { Snippet } from '../../common/interfaces/page_snippet.interface';
import { FileService } from '../../common/services/files.service';
import { SnippetService } from '../../common/services/snippet.service';
import { LibraryDocumentComponent } from './library-document.component';
import { TitleService } from '../title/title.service';

describe('LibraryDocumentComponent', () => {
  let fixture: ComponentFixture<LibraryDocumentComponent>;

  it('gives the PDF reader a visible page-sized rendering area', async () => {
    const issue = {
      id: 'issue-1',
      title: 'N°541',
      ownerPageId: 'library-1',
      file: 'documents/issue.pdf',
    } as Snippet;
    spyOn(PdfViewerComponent.prototype, 'ngOnInit').and.stub();
    await TestBed.configureTestingModule({
      imports: [LibraryDocumentComponent],
      providers: [
        {
          provide: ActivatedRoute,
          useValue: {
            paramMap: of(convertToParamMap({ snippet_id: issue.id })),
            snapshot: { paramMap: convertToParamMap({ snippet_id: issue.id }), data: { page_id: issue.ownerPageId }, pathFromRoot: [] },
          },
        },
        { provide: SnippetService, useValue: { readSnippet: jasmine.createSpy().and.resolveTo(issue) } },
        { provide: FileService, useValue: {} },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(LibraryDocumentComponent);
    fixture.nativeElement.style.height = '500px';
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const viewer = fixture.debugElement.query(By.directive(PdfViewerComponent)).componentInstance as PdfViewerComponent;
    viewer.bookletAvailable = true;
    expect(viewer.pdfSrc).toBe(issue.file);
    expect(viewer.allowLinearView).toBeTrue();
    expect(TestBed.inject(TitleService).getBreadcrumbLabel(TestBed.inject(ActivatedRoute))).toBe(issue.title);
    viewer.pdfDocument = {};
    viewer.presignedUrl = 'https://example.test/issue.pdf';
    viewer.isLoading = false;
    fixture.detectChanges();

    const stage = fixture.nativeElement.querySelector('.pdf-stage') as HTMLElement;
    const booklet = fixture.nativeElement.querySelector('.booklet-wrapper') as HTMLElement;
    const viewerElement = fixture.nativeElement.querySelector('app-pdf-viewer') as HTMLElement;
    const controls = fixture.nativeElement.querySelector('.pdf-floating-controls') as HTMLDetailsElement;
    expect(stage.getBoundingClientRect().height).toBeGreaterThan(150);
    expect(booklet.getBoundingClientRect().width).toBeGreaterThan(100);
    expect(booklet.getBoundingClientRect().height).toBeGreaterThan(100);
    expect(controls.open).toBeFalse();
    expect(getComputedStyle(controls).position).toBe('absolute');
    expect(stage.getBoundingClientRect().height).toBeGreaterThan(viewerElement.getBoundingClientRect().height - 20);
  });

  it('switches to continuous pages and returns to the corresponding booklet spread', async () => {
    const issue = {
      id: 'issue-1', title: 'N°541', ownerPageId: 'library-1', file: 'documents/issue.pdf',
    } as Snippet;
    const params = convertToParamMap({ snippet_id: issue.id });
    spyOn(PdfViewerComponent.prototype, 'ngOnInit').and.stub();
    await TestBed.configureTestingModule({
      imports: [LibraryDocumentComponent],
      providers: [
        { provide: ActivatedRoute, useValue: { paramMap: of(params), snapshot: { paramMap: params, data: { page_id: issue.ownerPageId }, pathFromRoot: [] } } },
        { provide: SnippetService, useValue: { readSnippet: jasmine.createSpy().and.resolveTo(issue) } },
        { provide: FileService, useValue: {} },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(LibraryDocumentComponent);
    fixture.nativeElement.style.height = '500px';
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const viewer = fixture.debugElement.query(By.directive(PdfViewerComponent)).componentInstance as PdfViewerComponent;
    viewer.bookletAvailable = true;
    viewer.pdfDocument = {
      numPages: 12,
      getPage: async () => ({
        getViewport: () => ({ width: 300, height: 400 }),
        render: ({ canvasContext }: { canvasContext: CanvasRenderingContext2D }) => {
          canvasContext.fillRect(0, 0, 300, 400);
          return { promise: Promise.resolve(), cancel: () => undefined };
        },
      }),
    };
    viewer.presignedUrl = 'https://example.test/issue.pdf';
    viewer.isLoading = false;
    viewer.pagePairs = [[2, 3], [4, 5], [6, 7], [8, 9], [10, 11], [12]];
    fixture.detectChanges();
    const controls = fixture.nativeElement.querySelector('.pdf-floating-controls') as HTMLDetailsElement;
    controls.open = true;
    const buttons = fixture.nativeElement.querySelectorAll('.pdf-view-modes button') as NodeListOf<HTMLButtonElement>;
    buttons[1].click();
    fixture.detectChanges();

    const scroller = fixture.nativeElement.querySelector('.linear-scroller') as HTMLElement;
    const pages = fixture.nativeElement.querySelectorAll('.linear-page') as NodeListOf<HTMLElement>;
    expect(pages.length).toBe(12);
    expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight);
    const canvas = pages[0].querySelector('canvas')!;
    for (let attempt = 0; attempt < 20 && canvas.width === 300 && canvas.height === 150; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    expect(canvas.height).toBe(400);

    scroller.scrollTop = pages[4].offsetTop;
    scroller.dispatchEvent(new Event('scroll'));
    fixture.detectChanges();
    expect(viewer.linearPage).toBe(5);
    controls.open = true;
    buttons[0].click();
    fixture.detectChanges();
    expect(viewer.viewMode).toBe('booklet');
    expect(viewer.getCurrentPageLabel()).toBe('Pages 4-5');
  });
});
