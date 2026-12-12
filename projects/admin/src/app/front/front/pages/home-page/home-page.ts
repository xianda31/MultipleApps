import { Component } from '@angular/core';
import { TitleService } from '../../../title/title.service';
import { TournamentsComponent } from '../../../../common/tournaments/tournaments/tournaments.component';
import { Snippet } from '../../../../common/interfaces/page_snippet.interface';
import { MembersService } from '../../../../common/services/members.service';
import { SystemDataService } from '../../../../common/services/system-data.service';
import { BreakpointsSettings, UIConfiguration } from '../../../../common/interfaces/ui-conf.interface';
import { combineLatest, map, Observable, switchMap, tap, interval, Subscription, catchError, of } from 'rxjs';
import { Member } from '../../../../common/interfaces/member.interface';
import { AuthentificationService } from '../../../../common/authentification/authentification.service';
import { CommonModule } from '@angular/common';
import { BreakpointObserver, Breakpoints } from '@angular/cdk/layout';
import { FileService } from '../../../../common/services/files.service';
import { ALaUneRenderComponent } from '../generic-page/renderers/a-la-une-render/a-la-une-render.component';
import { HomeHighlightsService } from '../../../../common/services/home-highlights.service';
import { VisualIdentityService } from '../../../../common/services/visual-identity.service';
import { MemberSettingsService } from '../../../../common/services/member-settings.service';

@Component({
  selector: 'app-home-page',
  standalone: true,
  imports: [CommonModule, ALaUneRenderComponent, TournamentsComponent],
  templateUrl: './home-page.html',
  styleUrl: './home-page.scss'
})
export class HomePage {
  readonly defaultHomepageIntro = '<p>Son école de Bridge vous permettra de consolider votre technique, selon votre niveau.</p>';
  homepageIntro = this.defaultHomepageIntro;
  highlights$!: Observable<Snippet[]>;
  licensee_nbr = 0;
  student_nbr = 0;
  logged_member$: Observable<Member | null> = new Observable<Member | null>();
  isMdOrAbove: boolean = false;
  home_folder: string = 'images/_ACCUEIL_';
  photos: string[] = ['/marcaissonne.jpg'];
  photo_index: number = 0;
  // Holds the upcoming index used for the top layers during transition to avoid flash
  next_index: number = 0;
  photo_count: number = 1;
  readonly ROTATION_TIME = 8000; // ms between rotations
  readonly FADE_OUT_MS = 1500;      // sequential fade-out duration
  // readonly FADE_IN_MS = 1500;       // sequential fade-in duration
  private rotationSub?: Subscription;
  private countersSub?: Subscription;
  private identitySub?: Subscription;
  private birthdaysSub?: Subscription;
  birthdayAvatars$: Record<string, Observable<string>> = {};
  transitioning = false; // legacy flag (unused in sequential fade)
  opacity = 1;           // controls sequential fade opacity
  news_row_cols: BreakpointsSettings = { SM: 1, MD: 2, LG: 3, XL: 2 };
  home_layout_ratio!: number;
  tournamentsColClass: string = 'col-12 col-md-8';
  newsColClass: string = 'col-12 col-md-4';
  logoPreview: string | null = null;
  logoClubUrl: string | null = null;
  imageClubUrl: string | null = null;
  imageClubMobileUrl: string | null = null;
  imageClubMobileLandscapeUrl: string | null = null;

  constructor(
    private titleService: TitleService,
    private membersService: MembersService,
    private systemDataService: SystemDataService,
    private auth: AuthentificationService,
    private breakpointObserver: BreakpointObserver,
    private fileService: FileService,
    private homeHighlightsService: HomeHighlightsService,
    private visualIdentityService: VisualIdentityService,
    private memberSettingsService: MemberSettingsService,
  ) {
    this.breakpointObserver.observe([Breakpoints.Medium, Breakpoints.Large, Breakpoints.XLarge])
      .subscribe(result => {
        this.isMdOrAbove = result.matches;
      });
  }
  ngOnInit(): void {

    this.getNextBirthdays();
    this.logged_member$ = this.auth.logged_member$;
    this.highlights$ = this.homeHighlightsService.listHighlights();
    this.identitySub = this.visualIdentityService.identity$.subscribe(identity => {
      this.logoClubUrl = identity.logo;
      this.imageClubUrl = identity.bannerDesktop;
      this.imageClubMobileUrl = identity.bannerMobile;
      this.imageClubMobileLandscapeUrl = identity.bannerMobileLandscape;
    });

    this.titleService.setTitle('Les actualités et les prochains tournois de régularité');
    
    this.countersSub = this.membersService.listMembers().subscribe((members) => {
      const counters = this.membersService.computeStatusCountersFromMembers();
      this.licensee_nbr = counters.ffbClubAttached;
      this.student_nbr = counters.outsideFfbClub;
    });

    this.fileService.list_files(this.home_folder + '/').pipe(
      map((S3items) => S3items.filter(item => item.size !== 0)),
      tap((items) => { if (items.length === 0) {/* ... */} }),
      switchMap((S3items) => {
        if (!S3items || S3items.length === 0) return of([] as string[]);
        const urlObservables = S3items.map(item =>
          this.fileService.getPresignedUrl$((item.path)).pipe(
            catchError(err => {
              // ...
              return of(null);
            })
          )
        );
        return combineLatest(urlObservables);
      }),
      catchError(err => {
        // ...
        return of([] as (string | null)[]);
      })
    ).subscribe((items) => {
      const urls = (items || []).filter((u: string | null) => !!u) as string[];
      if (urls.length > 0) {
        this.photos.push(...urls);
        this.photo_count = this.photos.length;
        // prepare next index once photos are known
        this.next_index = (this.photo_index + 1) % this.photo_count;
      }
    });

    // start slideshow rotation with sequential fade (out then in)
    this.rotationSub = interval(this.ROTATION_TIME).subscribe(() => {
      if (this.photo_count <= 1) return;
      // compute and preload next image
      const next = (this.photo_index + 1) % this.photo_count;
      this.next_index = next;
      try {
        const img = new Image();
        img.decoding = 'async';
        img.loading = 'eager' as any;
        img.src = this.photos[next];
      } catch { }
      // fade out current image
      this.opacity = 0;
      setTimeout(() => {
        // swap image when fully transparent
        this.photo_index = next;
        // fade back in on next frame to ensure src swap is applied
        requestAnimationFrame(() => {
          this.opacity = 1;
        });
      }, this.FADE_OUT_MS);
    });

    // Read UI settings from dedicated UI settings file to control homepage and layout
    this.systemDataService.get_ui_settings().subscribe((ui: UIConfiguration) => {
      const conf: UIConfiguration = ui || {} as UIConfiguration;
      // breakpoints stored under `homepage` by contract; use defaults when missing
      this.news_row_cols = (conf && conf.homepage && conf.homepage.news_row_cols) ? conf.homepage.news_row_cols : this.news_row_cols;
      this.home_layout_ratio = (conf && conf.homepage && conf.homepage.home_layout_ratio !== undefined)
        ? conf.homepage.home_layout_ratio
        : this.home_layout_ratio;
      this.homepageIntro = conf.homepage_intro || this.defaultHomepageIntro;
      this.updateColClasses();
    });

  }

  private updateColClasses() {
    switch (this.home_layout_ratio) {
      case 0:
        this.tournamentsColClass = 'col-12 col-md-4';
        this.newsColClass = 'col-12 col-md-8';
        return;
      case 1:
        this.tournamentsColClass = 'col-12 col-md-6';
        this.newsColClass = 'col-12 col-md-6';
        return;
      case 2:
        this.tournamentsColClass = 'col-12 col-md-8';
        this.newsColClass = 'col-12 col-md-4';
        return;
    }
  }


  // onTournamentSelected(tournamentId: number) {
  //   this.router.navigate(['/front/les_tournois/regularite', tournamentId],
  //     { relativeTo: this.route });
  // }

  ngOnDestroy(): void {
    this.rotationSub?.unsubscribe();
    this.countersSub?.unsubscribe();
    this.identitySub?.unsubscribe();
    this.birthdaysSub?.unsubscribe();
  }

  next_birthdays: { day: string; members: Member[]; }[] = [];
  getNextBirthdays() {
    this.birthdaysSub = this.membersService.get_birthdays_this_next_days(7)
      .subscribe((result: { [day: string]: Member[]; }) => {
        this.birthdayAvatars$ = Object.fromEntries(
          Object.values(result ?? {}).flat().map(member => [member.id, this.memberSettingsService.getAvatarUrl(member)])
        );
        const currentYear = new Date().getFullYear();
        this.next_birthdays = result ? Object.keys(result).sort().map(mmdd => {
          // Convert MM-DD to full date for display
          const [month, day] = mmdd.split('-').map(Number);
          const fullDate = new Date(currentYear, month - 1, day);
          return {
            day: fullDate.toISOString(),
            members: result[mmdd]
          };
        }) : [];
      });
  }

}
