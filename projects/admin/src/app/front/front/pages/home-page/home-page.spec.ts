import { Component, Input } from '@angular/core';
import { registerLocaleData } from '@angular/common';
import localeFr from '@angular/common/locales/fr';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { BreakpointObserver } from '@angular/cdk/layout';
import { of, Subject } from 'rxjs';
import { TitleService } from '../../../title/title.service';
import { MembersService } from '../../../../common/services/members.service';
import { MemberSettingsService } from '../../../../common/services/member-settings.service';
import { SystemDataService } from '../../../../common/services/system-data.service';
import { AuthentificationService } from '../../../../common/authentification/authentification.service';
import { FileService } from '../../../../common/services/files.service';
import { HomeHighlightsService } from '../../../../common/services/home-highlights.service';
import { VisualIdentityService } from '../../../../common/services/visual-identity.service';
import { Member } from '../../../../common/interfaces/member.interface';
import { TournamentsComponent } from '../../../../common/tournaments/tournaments/tournaments.component';
import { ALaUneRenderComponent } from '../generic-page/renderers/a-la-une-render/a-la-une-render.component';
import { HomePage } from './home-page';

@Component({ selector: 'app-tournaments', standalone: true, template: '' })
class TournamentsStub {
  @Input() displayTitle = false;
  @Input() showWeekNumbers = false;
  @Input() detailRoutePrefix = '';
}

@Component({ selector: 'app-a-la-une-render', standalone: true, template: '' })
class HighlightsStub {
  @Input() snippets: unknown[] = [];
  @Input() row_cols: unknown;
  @Input() highlightRecent = false;
  @Input() compact = false;
  @Input() imagePreview = false;
}

describe('HomePage birthday avatars', () => {
  let fixture: ComponentFixture<HomePage>;
  let birthdays: Subject<Record<string, Member[]>>;
  let memberSettingsService: jasmine.SpyObj<MemberSettingsService>;
  const member: Member = {
    id: 'with-photo', firstname: 'Test', lastname: 'PHOTO', gender: 'U',
    lifecycleStatus: 'ACTIVE', birthdate: '1960-12-12', license_number: '',
    license_status: 'unregistered', license_taken_at: '', membership_date: '',
    accept_mailing: false, city: '', email: '', phone_one: '',
  };
  const noPhoto = { ...member, id: 'without-photo', lastname: 'SILHOUETTE' };

  beforeEach(async () => {
    registerLocaleData(localeFr, 'fr-FR');
    birthdays = new Subject<Record<string, Member[]>>();
    memberSettingsService = jasmine.createSpyObj('MemberSettingsService', ['getAvatarUrl']);
    memberSettingsService.getAvatarUrl.and.callFake(candidate => of(candidate.id === member.id ? '/portrait-test.png' : ''));
    await TestBed.configureTestingModule({
      imports: [HomePage],
      providers: [
        { provide: TitleService, useValue: jasmine.createSpyObj('TitleService', ['setTitle']) },
        { provide: MembersService, useValue: {
          get_birthdays_this_next_days: () => birthdays.asObservable(),
          listMembers: () => of([]),
          computeStatusCountersFromMembers: () => ({ ffbClubAttached: 0, outsideFfbClub: 0 }),
        } },
        { provide: MemberSettingsService, useValue: memberSettingsService },
        { provide: SystemDataService, useValue: { get_ui_settings: () => of({}) } },
        { provide: AuthentificationService, useValue: { logged_member$: of(member) } },
        { provide: BreakpointObserver, useValue: { observe: () => of({ matches: true }) } },
        { provide: FileService, useValue: { list_files: () => of([]) } },
        { provide: HomeHighlightsService, useValue: { listHighlights: () => of([]) } },
        { provide: VisualIdentityService, useValue: { identity$: of({
          logo: null, bannerDesktop: null, bannerMobile: null, bannerMobileLandscape: null,
        }) } },
      ],
    }).overrideComponent(HomePage, {
      remove: { imports: [TournamentsComponent, ALaUneRenderComponent] },
      add: { imports: [TournamentsStub, HighlightsStub] },
    }).compileComponents();
    fixture = TestBed.createComponent(HomePage);
    fixture.detectChanges();
  });

  it('replaces gifts with the member avatar or a silhouette while keeping names', () => {
    birthdays.next({ '12-12': [member, noPhoto] });
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const rows = page.querySelectorAll('.birthday-member');
    expect(rows.length).toBe(2);
    expect(rows[0].querySelector('img')!.getAttribute('src')).toBe('/portrait-test.png');
    expect(rows[0].textContent).toContain('Test PHOTO');
    expect(rows[1].querySelector('img')).toBeNull();
    expect(rows[1].querySelector('.birthday-avatar--empty')).not.toBeNull();
    expect(rows[1].textContent).toContain('Test SILHOUETTE');
    expect(page.querySelector('.bi-gift-fill')).toBeNull();
    expect(memberSettingsService.getAvatarUrl.calls.allArgs()).toEqual([[member], [noPhoto]]);

    birthdays.next({});
    fixture.detectChanges();
    expect(page.querySelector('.birthday-member')).toBeNull();
    expect(fixture.componentInstance.birthdayAvatars$).toEqual({});
  });

  it('keeps birthday names and avatars hidden for anonymous visitors', () => {
    fixture.componentInstance.logged_member$ = of(null);
    birthdays.next({ '12-12': [member] });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.birthday-member')).toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain('PHOTO');
  });

  it('uses the tournament detail route from the home page', () => {
    const tournaments = fixture.debugElement.query(By.directive(TournamentsStub)).componentInstance as TournamentsStub;
    expect(tournaments.detailRoutePrefix).toBe('tournoi');
  });
});
