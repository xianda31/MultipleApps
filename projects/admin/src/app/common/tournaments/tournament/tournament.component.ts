import { Component, OnInit } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { ToastService } from '../../services/toast.service';
import { AuthentificationService } from '../../authentification/authentification.service';
import { FFBPlayer, RegisteredTeam } from '../../ffb/interface/tournament.interface';
import { Member } from '../../interfaces/member.interface';
import { ClubMember } from '../../ffb/interface/club-member.interface';
import { PlayerEntry } from '../../ffb/interface/isolated-players.interface';
import { FormControl, Validators, FormsModule, ReactiveFormsModule, ValidationErrors, AbstractControl, FormBuilder } from '@angular/forms';
import { CommonModule, Location, UpperCasePipe } from '@angular/common';
import { TournamentService } from '../../services/tournament.service';
import { InputPlayerComponent } from '../../ffb/input-licensee/input-player.component';
import { NgbTooltipModule } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom, Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { TitleService } from '../../../front/title/title.service';

@Component({
  selector: 'app-tournament',
  standalone: true,
  imports: [UpperCasePipe, InputPlayerComponent, CommonModule, FormsModule, ReactiveFormsModule, NgbTooltipModule],
  templateUrl: './tournament.component.html',
  styleUrl: './tournament.component.scss'
})
export class TournamentComponent implements OnInit {


  tteam_tournament_id!: string;
  tournament_name = '';
  tournament_date = '';
  isolated_player_count = 0;
  isolatedPlayers: PlayerEntry[] = [];
  teams: RegisteredTeam[] = [];
  whoAmI: Member | null = null;
  already_subscribed = false;
  is_member$!: Observable<boolean>;
  player2!: FormControl<ClubMember | null>;
  registeringTeam = false;
  registrationError = '';

  constructor(
    private TournamentService: TournamentService,
    private toastService: ToastService,
    private auth: AuthentificationService,
    private fb: FormBuilder,
    private route: ActivatedRoute,
    private location: Location,
    private titleService: TitleService) { }
  ngOnInit(): void {
    this.player2 = this.fb.control<ClubMember | null>(null, [Validators.required, this.player2_validator]);

    this.route.paramMap.subscribe(params => {
      const snapshot = this.route.snapshot;
      this.tteam_tournament_id = params.get('tournament_id') || '';
      const tournamentId = this.tteam_tournament_id;
      this.TournamentService.getTournamentTeams(tournamentId)
        .subscribe((tteams) => {
          if (this.tteam_tournament_id !== tournamentId) return;
          this.teams = Array.isArray(tteams.items) ? tteams.items : [];
          this.tournament_date = tteams.tournament.date;
          this.tournament_name = tteams.tournament.title;
          if (this.tournament_name.trim()) {
            this.titleService.setBreadcrumbLabel(this.route, snapshot, this.tournament_name);
          }
          this.already_subscribed = this.has_subscribed(this.whoAmI?.person_id);
          this.player2.updateValueAndValidity();
        });

      this.TournamentService.getIsolatedPlayers(this.tteam_tournament_id)
        .subscribe({
          next: (response) => this.applyIsolatedPlayers(response),
          error: (error) => console.warn('[TournamentComponent] Impossible de charger les joueurs isolés', error)
        });
    });


    this.auth.logged_member$.subscribe((member) => {
      this.whoAmI = member;
      this.already_subscribed = this.has_subscribed(this.whoAmI?.person_id);
    });

    this.is_member$ = this.auth.logged_member$.pipe(
      map((member) => { return member !== null; })
    );

  }

  player2_validator = (control: AbstractControl): ValidationErrors | null => {
    if (!control.value) return null; // Allow empty (not yet selected)
    const clubMember = control.value as ClubMember;
    const personId = clubMember.id;
    if (this.has_subscribed(personId)) {
      return { 'already_engaged': true };
    }
    return null;
  }

  has_subscribed(person_id: number | null | undefined): boolean {
    if (person_id === undefined || person_id === null) {
      return false;
    }
    if (this.teams === undefined) {
      return false;
    }

    for (let team of this.teams) {
      const player1PersonId = team.players[0]?.id;
      const player2PersonId = team.players[1]?.id;
      if ((player1PersonId === person_id) || (player2PersonId === person_id)) {
        return true;
      }
    }
    return false;
  }


    i_am_in_team(team: RegisteredTeam): boolean {
    const person_id = this.whoAmI?.person_id;
      if (person_id === undefined || person_id === null) return false;
    const player1PersonId = team.players[0]?.id;
    const player2PersonId = team.players[1]?.id;
    return (player1PersonId === person_id) || (player2PersonId === person_id);
  }

  i_am_isolated_player(isolatedPlayer: PlayerEntry): boolean {
    return this.whoAmI?.person_id === isolatedPlayer.person.id;
  }

  get am_i_isolated_player(): boolean {
    return this.isolatedPlayers.some((isolatedPlayer) => this.i_am_isolated_player(isolatedPlayer));
  }

  get canCreateIsolatedPlayer(): boolean {
    const personId = this.whoAmI?.person_id;
    return typeof personId === 'number' && Number.isInteger(personId) && personId > 0;
  }

  // completeTeam(player: FFBPlayer) {
  //   const me = this.whoAmI?.person_id;
  //   if (me === undefined) return;
  //   const player_pair: number[] = [player.id, me];
  //   this.createTeam(player_pair);
  // }
  subscribeWithPlayer2() {
    if (this.registeringTeam) return;
    this.registrationError = '';
    const me = this.whoAmI?.person_id;
    if (typeof me !== 'number' || !Number.isInteger(me) || me <= 0) {
      this.registrationError = 'Identifiant FFB introuvable. Veuillez contacter le club pour compléter votre fiche membre.';
      return;
    }
    this.player2.updateValueAndValidity();
    this.player2.markAsTouched();
    const partner = this.player2.value;
    if (!partner?.id) {
      this.registrationError = 'Merci de sélectionner un partenaire.';
      return;
    }
    if (this.player2.invalid) {
      this.registrationError = 'Ce joueur est déjà inscrit.';
      return;
    }
    const player_pair: number[] = [me, partner.id];
    this.createTeam(player_pair);
  }

  createTeam(player_pair: number[]) {
    this.registrationError = '';
    this.registeringTeam = true;
    this.TournamentService.createTeam(this.tteam_tournament_id.toString(), player_pair)
      .then((created) => {
        if (!created) {
          this.registrationError = "L'inscription de l'équipe a été refusée";
          return;
        }

        this.player2.reset();
        this.toastService.showSuccess("tournoi du " + this.tournament_date, "vous êtes inscrit(e) en équipe");

        this.TournamentService.getTournamentTeams(this.tteam_tournament_id, { refresh: true }).subscribe({
          next: (tteams) => {
            this.teams = Array.isArray(tteams.items) ? tteams.items : [];
            this.already_subscribed = this.has_subscribed(this.whoAmI?.person_id);
            this.player2.updateValueAndValidity();
          },
          error: (error) => {
            console.warn('[TournamentComponent] Équipe créée, mais actualisation impossible', error);
            this.toastService.showWarning('tournoi', "Inscription enregistrée, mais la liste n'a pas pu être actualisée");
          }
        });
      })
      .catch((error: unknown) => {
        console.error('[TournamentComponent] Inscription équipe impossible', error);
        const reason = error instanceof Error ? error.message.trim()
          : typeof error === 'string' ? error.trim() : '';
        const uniqueReasons = [...new Set(reason.split(/\r?\n/)
          .map(line => line.replace(/^\s*\d+\s*:\s*/, '').trim())
          .filter(line => line.length > 0))].join(' ');
        this.registrationError = uniqueReasons
          ? `L'inscription de l'équipe a échoué : ${uniqueReasons}`
          : "L'inscription de l'équipe a échoué";
      })
      .finally(() => {
        this.registeringTeam = false;
      });
  }

  createIsolatedPlayer() {
    if (!this.canCreateIsolatedPlayer) {
      return;
    }

    const personId = this.whoAmI?.person_id;
    if (personId === undefined || personId === null) {
      this.toastService.showError('tournoi', 'Identifiant FFB introuvable');
      return;
    }

    this.TournamentService.createIsolatedPlayer(this.tteam_tournament_id, personId)
      .then(async (created) => {
        if (!created) {
          this.toastService.showError('tournoi', "L'inscription comme joueur isolé a été refusée");
          return;
        }

        const response = await firstValueFrom(this.TournamentService.getIsolatedPlayers(this.tteam_tournament_id));
        this.applyIsolatedPlayers(response);
        this.toastService.showSuccess('tournoi', 'vous êtes inscrit(e) comme joueur isolé');
      })
      .catch((error) => {
        console.error('[TournamentComponent] Impossible de rafraîchir les joueurs isolés', error);
        this.toastService.showWarning('tournoi', "Inscription envoyée, mais la liste n'a pas pu être actualisée");
      });
  }

  deleteTeam(team: RegisteredTeam) {
    const tournamentRegistrationId = team.tournamentRegistrationId;
    if (!tournamentRegistrationId) {
      this.toastService.showError("tournoi", "inscription d'équipe introuvable");
      return;
    }

    this.TournamentService.deleteTeam(
      this.tteam_tournament_id.toString(),
      tournamentRegistrationId.toString()
    )
      .then((deleted) => {
        if (deleted) {
          this.teams = this.teams.filter(
            (registeredTeam) => registeredTeam.tournamentRegistrationId !== tournamentRegistrationId
          );
          this.already_subscribed = this.has_subscribed(this.whoAmI?.person_id);
          this.player2.updateValueAndValidity();
          this.toastService.showSuccess("tournoi", "vous êtes désinscrit(s) !");
        } else {
          this.toastService.showError("tournoi", "la désinscription a été refusée");
        }
      })
      .catch((error) => {
        console.error('[TournamentComponent] Désinscription équipe impossible', error);
        this.toastService.showError('tournoi', 'la désinscription a échoué');
      });
  }

  deleteIsolatedPlayer(isolatedPlayer: PlayerEntry) {
    this.TournamentService.deleteIsolatedPlayer(this.tteam_tournament_id, isolatedPlayer.id)
      .then((deleted) => {
        if (deleted) {
          this.isolatedPlayers = this.isolatedPlayers.filter((entry) => entry.id !== isolatedPlayer.id);
          this.isolated_player_count = this.isolatedPlayers.length;
          this.toastService.showSuccess('tournoi', 'vous êtes désinscrit(e) !');
        } else {
          this.toastService.showError('tournoi', 'la désinscription a été refusée');
        }
      });
  }

  private applyIsolatedPlayers(response: { items: PlayerEntry[]; pagination: { total_items: number } }) {
    this.isolatedPlayers = Array.isArray(response.items) ? response.items : [];
    this.isolated_player_count = Math.max(
      this.isolatedPlayers.length,
      Number(response.pagination?.total_items) || 0,
    );
  }

  exit() {
    this.location.back();
  }



}