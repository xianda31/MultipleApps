import { CommonModule } from '@angular/common';
import { Component, DestroyRef, OnInit, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, ActivatedRouteSnapshot } from '@angular/router';
import { PdfViewerComponent } from '../../back/pdf-viewer/pdf-viewer.component';
import { Snippet } from '../../common/interfaces/page_snippet.interface';
import { SnippetService } from '../../common/services/snippet.service';
import { TitleService } from '../title/title.service';

@Component({
  selector: 'app-library-document',
  standalone: true,
  imports: [CommonModule, PdfViewerComponent],
  templateUrl: './library-document.component.html',
  styleUrl: './library-document.component.scss',
})
export class LibraryDocumentComponent implements OnInit {
  issue: Snippet | null = null;
  loading = true;
  error = '';
  private readonly destroyRef = inject(DestroyRef);
  private loadVersion = 0;

  constructor(
    private route: ActivatedRoute,
    private snippetService: SnippetService,
    private titleService: TitleService,
  ) {}

  ngOnInit(): void {
    this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(params => {
      void this.loadIssue(params.get('snippet_id'), this.route.snapshot);
    });
  }

  private async loadIssue(snippetId: string | null, snapshot: ActivatedRouteSnapshot): Promise<void> {
    const version = ++this.loadVersion;
    const pageId = snapshot.data['page_id'];
    this.loading = true;
    this.error = '';
    this.issue = null;
    if (!snippetId || !pageId) {
      this.fail('Le document demandé est introuvable.');
      return;
    }

    try {
      const issue = await this.snippetService.readSnippet(snippetId);
      if (version !== this.loadVersion || this.destroyRef.destroyed) return;
      if (issue.ownerPageId !== pageId || !issue.file) {
        this.fail('Le document demandé est introuvable.');
        return;
      }
      this.issue = issue;
      if (issue.title.trim()) this.titleService.setBreadcrumbLabel(this.route, snapshot, issue.title);
    } catch {
      if (version === this.loadVersion && !this.destroyRef.destroyed) {
        this.fail('Impossible de charger ce document.');
      }
    } finally {
      if (version === this.loadVersion && !this.destroyRef.destroyed) this.loading = false;
    }
  }

  private fail(message: string): void {
    this.error = message;
    this.loading = false;
  }
}
