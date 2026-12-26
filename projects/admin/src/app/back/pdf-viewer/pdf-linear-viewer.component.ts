import { AfterViewInit, Component, ElementRef, EventEmitter, Input, OnDestroy, Output, QueryList, ViewChild, ViewChildren } from '@angular/core';
import { CommonModule } from '@angular/common';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';

interface PageRender {
  visible: boolean;
  task?: RenderTask;
}

@Component({
  selector: 'app-pdf-linear-viewer',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './pdf-linear-viewer.component.html',
  styleUrl: './pdf-linear-viewer.component.scss',
})
export class PdfLinearViewerComponent implements AfterViewInit, OnDestroy {
  @Input({ required: true }) pdfDocument!: PDFDocumentProxy;
  @Input() initialPage = 1;
  @Input() pageAspectRatio = 0.707;
  @Output() pageChange = new EventEmitter<number>();
  @ViewChild('scroller', { static: true }) scroller!: ElementRef<HTMLElement>;
  @ViewChildren('page') pages!: QueryList<ElementRef<HTMLElement>>;

  error = '';
  private observer?: IntersectionObserver;
  private readonly renders = new Map<HTMLElement, PageRender>();
  private destroyed = false;
  private currentPage = 0;

  get pageNumbers(): number[] {
    return Array.from({ length: this.pdfDocument.numPages }, (_, index) => index + 1);
  }

  ngAfterViewInit(): void {
    const scroller = this.scroller.nativeElement;
    const pageElements = this.pages.toArray().map(page => page.nativeElement);
    const initial = pageElements[this.initialPage - 1];
    if (initial) scroller.scrollTop = initial.offsetTop;
    this.currentPage = this.initialPage;
    this.observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const element = entry.target as HTMLElement;
        const render = this.renders.get(element);
        if (entry.isIntersecting) {
          if (render) {
            render.visible = true;
          } else {
            const state: PageRender = { visible: true };
            this.renders.set(element, state);
            void this.renderPage(element, state);
          }
        } else if (render) {
          render.visible = false;
          if (!render.task) this.releasePage(element, render);
        }
      }
    }, { root: scroller, rootMargin: '100% 0px' });
    pageElements.forEach(page => this.observer?.observe(page));
  }

  onScroll(): void {
    const scroller = this.scroller.nativeElement;
    const position = scroller.scrollTop + scroller.clientHeight / 3;
    let pageNumber = 1;
    for (const page of this.pages) {
      if (page.nativeElement.offsetTop > position) break;
      pageNumber = Number(page.nativeElement.dataset['page']);
    }
    if (pageNumber !== this.currentPage) {
      this.currentPage = pageNumber;
      this.pageChange.emit(pageNumber);
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.observer?.disconnect();
    this.renders.forEach(render => render.task?.cancel());
    this.renders.clear();
  }

  private async renderPage(element: HTMLElement, state: PageRender): Promise<void> {
    const canvas = element.querySelector('canvas');
    if (!canvas) return;
    try {
      const page = await this.pdfDocument.getPage(Number(element.dataset['page']));
      if (this.destroyed || this.renders.get(element) !== state) return;
      if (!state.visible) {
        this.releasePage(element, state);
        return;
      }
      const viewport = page.getViewport({ scale: 1.5 });
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Canvas 2D indisponible');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      element.style.aspectRatio = `${viewport.width} / ${viewport.height}`;
      state.task = page.render({ canvasContext: context, viewport });
      await state.task.promise;
    } catch (error) {
      if (!this.destroyed && !(error instanceof Error && error.name === 'RenderingCancelledException')) {
        console.error('[PdfLinearViewer] Erreur de rendu PDF', error);
        this.error = 'Impossible d’afficher une page du document.';
      }
    } finally {
      state.task = undefined;
      if (!state.visible) this.releasePage(element, state);
    }
  }

  private releasePage(element: HTMLElement, state: PageRender): void {
    if (this.renders.get(element) !== state) return;
    const canvas = element.querySelector('canvas');
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
    this.renders.delete(element);
  }
}
