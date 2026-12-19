import { Injectable } from '@angular/core';
import { map, Observable } from 'rxjs';

import { Snippet } from '../interfaces/page_snippet.interface';
import { SnippetService } from './snippet.service';

@Injectable({ providedIn: 'root' })
export class HomeHighlightsService {
  constructor(private snippetService: SnippetService) {}

  listHighlights(): Observable<Snippet[]> {
    return this.snippetService.listSnippets().pipe(
      map(snippets => {
        const featured = snippets.filter(snippet => snippet.featured);
        const incomplete = featured.filter(snippet => !snippet.title?.trim() || !snippet.content?.trim());
        if (incomplete.length) {
          console.warn('[HomeHighlights] Articles à la une incomplets masqués :', incomplete.map(snippet => snippet.id));
        }
        return featured
          .filter(snippet => !!snippet.title?.trim() && !!snippet.content?.trim())
          .sort((left, right) => (right.publishedAt ?? '').localeCompare(left.publishedAt ?? ''));
      }),
    );
  }
}
