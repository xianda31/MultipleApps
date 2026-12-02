import { AsyncPipe, NgIf } from '@angular/common';
import { Component, inject } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { map, tap } from 'rxjs';
import { CashBoxStatusComponent } from '../cash-box-status/cash-box-status.component';
import { ChequeExplorerComponent } from '../cheque-explorer/cheque-explorer.component';

type CashTab = 'especes' | 'cheques';

@Component({
  selector: 'app-cash-and-cheques',
  standalone: true,
  imports: [AsyncPipe, NgIf, RouterLink, CashBoxStatusComponent, ChequeExplorerComponent],
  templateUrl: './cash-and-cheques.component.html',
  styleUrl: './cash-and-cheques.component.scss',
})
export class CashAndChequesComponent {
  private readonly route = inject(ActivatedRoute);
  cashVisited = false;
  chequesVisited = false;

  readonly activeTab$ = this.route.queryParamMap.pipe(
    map((params): CashTab => {
      const tab = params.get('tab');
      return tab === 'especes' || tab === 'cheques'
        ? tab
        : this.route.snapshot.data['initialTab'] === 'cheques' ? 'cheques' : 'especes';
    }),
    tap(tab => {
      if (tab === 'especes') this.cashVisited = true;
      if (tab === 'cheques') this.chequesVisited = true;
    }),
  );
}
