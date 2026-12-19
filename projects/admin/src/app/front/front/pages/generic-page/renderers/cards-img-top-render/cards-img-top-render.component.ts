import { Component, Input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Snippet } from '../../../../../../common/interfaces/page_snippet.interface';
import { BreakpointsSettings } from '../../../../../../common/interfaces/ui-conf.interface';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { formatRowColsClasses } from '../../../../../../common/utils/ui-utils';

@Component({
  selector: 'app-cards-img-top-render',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './cards-img-top-render.component.html',
  styleUrls: ['./cards-img-top-render.component.scss']
})
export class CardsImgTopRenderComponent {
  @Input() snippets: Snippet[] = [];
  @Input() row_cols: BreakpointsSettings = { SM: 1, MD: 2, LG: 3, XL: 4 };
  private readonly safeContent = new WeakMap<Snippet, { content: string; html: SafeHtml }>();

  constructor(private sanitizer: DomSanitizer) { }

  trackById(index: number, item: any) {
    return item.id;
  }

  stringToSafeHtml(snippet: Snippet): SafeHtml {
    let cached = this.safeContent.get(snippet);
    if (!cached || cached.content !== snippet.content) {
      cached = { content: snippet.content, html: this.sanitizer.bypassSecurityTrustHtml(snippet.content) };
      this.safeContent.set(snippet, cached);
    }
    return cached.html;
  }

    rowCols(): string[] {
      return formatRowColsClasses(this.row_cols);
    }
}
