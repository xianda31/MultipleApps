import { AsyncPipe, NgIf } from '@angular/common';
import { Component, Input, OnChanges, OnDestroy } from '@angular/core';
import { DBhandler } from '../../../common/services/graphQL.service';
import { Game } from '../fees.interface';
import { TournamentCashierPresenceMonitor } from './tournament-cashier-presence.service';

@Component({
  selector: 'app-tournament-cashier-conflict',
  standalone: true,
  imports: [AsyncPipe, NgIf],
  providers: [TournamentCashierPresenceMonitor],
  template: `
    <div *ngIf="(presence.state$ | async) === 'checking'" class="alert alert-info m-2" role="status">
      Vérification de la caisse sur les autres postes…
    </div>
    <div *ngIf="(presence.state$ | async) === 'conflict'" class="alert alert-danger m-2" role="alert">
      <strong>⚠ Caisse active sur les deux postes</strong><br>
      Choisissez un seul poste pour encaisser le tournoi.
    </div>
    <div *ngIf="!cashierView && (presence.state$ | async) === 'unknown'" class="alert alert-warning m-2" role="status">
      Impossible de vérifier la caisse sur les autres postes. Vérifiez la connexion et coordonnez-vous avant d’encaisser.
    </div>
  `,
})
export class TournamentCashierConflictComponent implements OnChanges, OnDestroy {
  @Input({ required: true }) game!: Game;
  @Input() cashierView = false;
  @Input() claimsCashier = false;

  constructor(readonly presence: TournamentCashierPresenceMonitor, private db: DBhandler) {}

  ngOnChanges(): void {
    if (!this.claimsCashier || !this.game?.season || !this.game.tournament) {
      this.presence.stop();
      return;
    }
    this.presence.start(this.db.create_custom_key(this.game.season, this.game.tournament.id),
      this.cashierView ? 'boutique' : 'pointage');
  }

  ngOnDestroy(): void {
    this.presence.stop();
  }
}
