import { Component, Input, OnInit, OnDestroy, ViewChildren, QueryList } from '@angular/core';
import { BACK_ROUTE_PATHS } from '../routes/back-route-paths';
import { CommonModule, NgIf } from '@angular/common';
import { Router, RouterLink, NavigationEnd } from '@angular/router';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { Group_names, Group_priorities } from '../../common/authentification/group.interface';
import { AuthentificationService } from '../../common/authentification/authentification.service';
import { GroupService } from '../../common/authentification/group.service';
import { environment } from '../../../environments/environment';
import { NgbCollapseModule, NgbDropdown, NgbDropdownModule, NgbModal, NgbTooltipModule } from '@ng-bootstrap/ng-bootstrap';
import { Accreditation } from '../../common/authentification/group.interface';
import { catchError, from, map, Observable, of, switchMap } from 'rxjs';
import { filter } from 'rxjs/operators';
import { Member } from '../../common/interfaces/member.interface';
import { MemberSettingsService } from '../../common/services/member-settings.service';
import { AssistanceRequestService } from '../../common/services/assistance-request.service';
import { NavbarMenu } from './back-navbar.interface';
import { STATIC_MENUS } from './back-navbar.definition';
import { SystemDataService } from '../../common/services/system-data.service';
import { BACK_ROUTE_ABS_PATHS } from '../routes/back-route-paths';
import { BookService } from '../services/book.service';
import { StripeReconciliationHealthService } from '../shop/services/stripe-reconciliation-health.service';
import { FfbAvailabilityService } from '../../common/services/ffb-availability.service';
import { GameCardService } from '../services/game-card.service';
import { MemberEmailDifferencesService } from '../../common/services/member-email-differences.service';
import { MembersService } from '../../common/services/members.service';
import { EmailDifferencesModalComponent } from '../../common/members/email-differences-modal.component';
import { firstValueFrom, take } from 'rxjs';



@Component({
  selector: 'app-back-navbar',
  standalone: true,
  imports: [CommonModule, NgIf, RouterLink, FormsModule, ReactiveFormsModule, NgbDropdownModule, NgbCollapseModule, NgbTooltipModule],
  templateUrl: './back-navbar.component.html',
  styleUrl: './back-navbar.component.scss'
})
export class BackNavbarComponent implements OnInit, OnDestroy {
    navbarMenus: NavbarMenu[] = STATIC_MENUS;
  private compactLandscapeMql: MediaQueryList | null = null;
  private compactLandscapeListener?: (event: MediaQueryListEvent) => void;
  
  @Input() season: string = '';
  @Input() entries_nbr: number = 0;
  @Input() loading: boolean = false;
  today_season: string = '';
  accreditation_level!: number;
  accreditation_levels = Group_priorities;
  production_mode: boolean = false;
  user_accreditation: Accreditation | null = null;
  logged_member$: Observable<Member | null> = new Observable<Member | null>();
  
  avatar$ !: Observable<string>;
  new_assistances_nbr : number = 0;
  in_progress_assistances_nbr : number = 0;
  abandonedCheckoutCount$: Observable<number>;
  stripeWarningCount$: Observable<number>;
  gameCardOrphanCount$: Observable<number>;
  usersWithoutGroupCount$: Observable<number>;
  readonly ffbAvailability$: FfbAvailabilityService['snapshot$'];
  emailDifferenceCount = 0;
//  BACK_ROUTE_PATHS = BACK_ROUTE_PATHS;
  
  // Mobile menu collapse states
  mobileMenus = {
    boutique: false,
    adherents: false,
    finance: false,
    outils: false,
    devtools: false,
    site: false,
    communication: false,
    user: false
  };

  @ViewChildren(NgbDropdown) dropdowns!: QueryList<NgbDropdown>;

  closeAllDropdowns() {
    this.dropdowns?.forEach(dropdown => dropdown.close());
  }

  toggleMobileMenu(menu: keyof typeof this.mobileMenus) {
    this.mobileMenus[menu] = !this.mobileMenus[menu];
  }

  closeAllMobileMenus() {
    Object.keys(this.mobileMenus).forEach(key => {
      this.mobileMenus[key as keyof typeof this.mobileMenus] = false;
    });
  }

  constructor(
    private auth: AuthentificationService,
    private groupService: GroupService,
    private memberSettingsService: MemberSettingsService,
    private assistanceService: AssistanceRequestService,
    private router: Router,
    private systemDataService: SystemDataService,
    private bookService: BookService,
    private stripeReconciliationHealth: StripeReconciliationHealthService,
    private ffbAvailability: FfbAvailabilityService,
    private gameCardService: GameCardService,
    private membersService: MembersService,
    private emailDifferences: MemberEmailDifferencesService,
    private modalService: NgbModal,
  ) { 
    this.abandonedCheckoutCount$ = this.stripeReconciliationHealth.abandonedCheckoutCount$;
    this.stripeWarningCount$ = this.stripeReconciliationHealth.staleAbandonedCheckoutCount$;
    this.usersWithoutGroupCount$ = this.groupService.usersWithoutGroupCount$;
    this.gameCardOrphanCount$ = this.gameCardService.gameCards.pipe(
      switchMap(cards => from(this.gameCardService.findOrphanCards(cards))),
      map(orphanIds => orphanIds.size),
      catchError(error => {
        console.error('Erreur chargement indicateur cartes orphelines:', error);
        return of(0);
      })
    );
    this.ffbAvailability$ = this.ffbAvailability.snapshot$;
  }

  retryFfbConnection(): void {
    void this.ffbAvailability.refresh();
  }

  ngOnDestroy(): void {
    // Nettoyage Bootstrap : l'offcanvas mobile laisse overflow:hidden sur le body lors d'une navigation Angular
    document.body.style.overflow = '';
    document.body.style.removeProperty('padding-right');
    document.body.classList.remove('modal-open');
    document.querySelectorAll('.offcanvas-backdrop').forEach(el => el.remove());
    document.body.classList.remove('force-mobile-navbar');

    if (this.compactLandscapeMql && this.compactLandscapeListener) {
      this.compactLandscapeMql.removeEventListener('change', this.compactLandscapeListener);
    }
  }

  ngOnInit(): void {
    this.today_season = this.systemDataService.get_today_season();

    this.auth.logged_member$
      .pipe(
        switchMap((member) => member ? this.assistanceService.getOpenRequestsCount() : of([0, 0]))
      )
      .subscribe(count => {
        this.new_assistances_nbr = count[0];
        this.in_progress_assistances_nbr = count[1];
      });
    this.bookService.list_book_entries().subscribe(() => {
      this.refreshStripeWarningIfAuthorized();
    });
    // Fermer tous les dropdowns lors de la navigation
    this.router.events.pipe(
      filter(event => event instanceof NavigationEnd)
    ).subscribe(() => {
      this.closeAllDropdowns();
    });
    
    this.logged_member$ = this.auth.logged_member$;
    this.accreditation_level = -1;
    
    let staticMenus = [...this.navbarMenus]; // Copier les menus statiques pour éviter de les modifier directement
    // Filtre DevTools si production
    if (environment.production) {
      staticMenus = staticMenus.filter(menu => menu.label !== 'DevTools');
    }

    this.auth.logged_member$.subscribe(async (member) => {
      // Toujours repartir des menus statiques pour éviter les doublons
      this.navbarMenus = [...staticMenus];
      if (member !== null) {
        this.user_accreditation = await this.groupService.getUserAccreditation();
   
        this.avatar$ = this.memberSettingsService.getAvatarUrl(member);
        this.memberSettingsService.settingsChange$().subscribe(() => {
          this.avatar$ = this.memberSettingsService.getAvatarUrl(member);
        });
        let groups = await this.groupService.getCurrentUserGroups();
        if (groups.length > 0) {
          let group = groups[0] as Group_names;
          this.accreditation_level = Group_priorities[group];
          this.refreshStripeWarningIfAuthorized();
          this.refreshUsersWithoutGroupCountIfAuthorized();
          this.refreshEmailDifferencesIfAuthorized();
        }
        // Ajout dynamique du User menu à la fin
        this.navbarMenus.push({
          label: member.firstname,
          icon: 'bi-person-circle',
          isUser: true,
          subMenus: [
            { label: 'Déconnexion', route: BACK_ROUTE_ABS_PATHS['SignOut'], icon: 'bi-box-arrow-right' }
          ]
        });
      }
    });
    this.production_mode = environment.production;
    this.emailDifferences.differences$.subscribe(differences => {
      this.emailDifferenceCount = differences.length;
    });

    // In compact phone landscape, force the mobile navbar to avoid desktop-width overflow.
    this.compactLandscapeMql = window.matchMedia('(orientation: landscape) and (max-height: 520px) and (max-width: 991.98px)');
    this.applyCompactNavbarMode(this.compactLandscapeMql.matches);
    this.compactLandscapeListener = (event: MediaQueryListEvent) => {
      this.applyCompactNavbarMode(event.matches);
    };
    this.compactLandscapeMql.addEventListener('change', this.compactLandscapeListener);
  }

  private applyCompactNavbarMode(enabled: boolean): void {
    document.body.classList.toggle('force-mobile-navbar', enabled);
  }

  async signOut() {
    try {
      sessionStorage.clear();
      this.accreditation_level = -1;

      await this.auth.signOut();
    } catch (error) {
      console.error('Error signing out:', error);
    }
  }

  go_to_prev_season() {
    this.systemDataService.set_local_season(this.systemDataService.previous_season(this.season));
  }

  go_to_next_season() {
    this.systemDataService.set_local_season(this.systemDataService.next_season(this.season));
  }

  go_to_assistance() {
    this.router.navigate([BACK_ROUTE_ABS_PATHS['Assistance']]);
  }

  go_to_stripe_reconciliation() {
    this.router.navigate([BACK_ROUTE_ABS_PATHS['StripeReconciliation']]);
  }

  go_to_game_cards_editor() {
    this.router.navigate([BACK_ROUTE_ABS_PATHS['GameCardsEditor']]);
  }

  go_to_groups_list() {
    this.router.navigate([BACK_ROUTE_ABS_PATHS['GroupsList']]);
  }

  openEmailDifferences(): void {
    this.modalService.open(EmailDifferencesModalComponent, { centered: true, size: 'lg' });
  }

  refreshEmailDifferences(): void {
    void this.refreshEmailDifferencesIfAuthorized();
  }

  private refreshEmailDifferencesIfAuthorized(): void {
    if (this.accreditation_level < Group_priorities.Administrateur) return;
    void firstValueFrom(this.membersService.listMembers(true).pipe(take(1)))
      .then(members => this.emailDifferences.check(members))
      .catch(error => console.error('Erreur chargement indicateur adresses FFB:', error));
  }

  private refreshStripeWarningIfAuthorized(): void {
    if (
      this.accreditation_level >= Group_priorities.Administrateur &&
      this.bookService.is_book_entries_loaded()
    ) {
      this.stripeReconciliationHealth.refresh().catch(error =>
        console.error('Erreur chargement indicateur Stripe:', error)
      );
    }
  }

  private refreshUsersWithoutGroupCountIfAuthorized(): void {
    if (this.accreditation_level >= Group_priorities.Administrateur) {
      this.groupService.refreshUsersWithoutGroupCount().catch(error =>
        console.error('Erreur chargement indicateur comptes à régulariser:', error)
      );
    }
  }

}