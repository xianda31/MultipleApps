import { CommonModule } from '@angular/common';
import { Component, Input } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Snippet } from '../../../../../../common/interfaces/page_snippet.interface';

@Component({
  selector: 'app-library-render',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './library-render.component.html',
  styleUrl: './library-render.component.scss',
})
export class LibraryRenderComponent {
  @Input() snippets: Snippet[] = [];

  constructor(
    private router: Router,
    private route: ActivatedRoute,
  ) {}

  openIssue(snippet: Snippet): void {
    this.router.navigate([snippet.id], { relativeTo: this.route });
  }
}
