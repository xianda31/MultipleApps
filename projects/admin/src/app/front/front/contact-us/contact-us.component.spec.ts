import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { UIConfiguration } from '../../../common/interfaces/ui-conf.interface';
import { FileService } from '../../../common/services/files.service';
import { SystemDataService } from '../../../common/services/system-data.service';
import { TitleService } from '../../title/title.service';
import { ContactUsComponent } from './contact-us.component';

describe('ContactUsComponent', () => {
  let fixture: ComponentFixture<ContactUsComponent>;
  let settings$: BehaviorSubject<Partial<UIConfiguration>>;
  let files: jasmine.SpyObj<FileService>;

  beforeEach(() => {
    settings$ = new BehaviorSubject<Partial<UIConfiguration>>({
      contact_us: {
        title: 'Bridge Club', subtitle: 'Nous trouver', image: 'images/club.jpg',
        address: '13 boulevard du Libre Echange\nSaint-Orens', email: 'club@example.org',
        phone: '05 00 00 00 00', map_query: '13 boulevard du Libre Echange, Saint-Orens'
      }
    });
    files = jasmine.createSpyObj('FileService', ['getPresignedUrl$']);
    files.getPresignedUrl$.and.returnValue(of('/club.jpg'));
    TestBed.configureTestingModule({
      imports: [ContactUsComponent],
      providers: [
        { provide: SystemDataService, useValue: { get_ui_settings: () => settings$.asObservable() } },
        { provide: FileService, useValue: files },
        { provide: TitleService, useValue: jasmine.createSpyObj('TitleService', ['setTitle']) }
      ]
    });
    fixture = TestBed.createComponent(ContactUsComponent);
    fixture.detectChanges();
  });

  it('displays the configured club, map and external link', () => {
    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelector('h1')?.textContent).toContain('Bridge Club');
    expect(root.querySelector('img')?.getAttribute('src')).toBe('/club.jpg');
    expect(root.querySelector('.contact-address')?.textContent).toContain('Saint-Orens');
    expect(root.querySelector('iframe')?.getAttribute('src')).toContain('output=embed');
    expect(root.querySelector<HTMLAnchorElement>('.contact-map a')?.href)
      .toContain('query=13%20boulevard%20du%20Libre%20Echange%2C%20Saint-Orens');
  });

  it('reacts to settings changes and reports missing map configuration', () => {
    const contact = settings$.value.contact_us!;
    settings$.next({ contact_us: { ...contact, title: 'Nouveau club', image: '', map_query: '' } });
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelector('h1')?.textContent).toContain('Nouveau club');
    expect(root.querySelector('iframe')).toBeNull();
    expect(root.querySelector('.contact-map')?.textContent).toContain("La carte n'est pas configurée");
  });

  it('reports an image load failure without hiding contact details', () => {
    spyOn(console, 'error');
    files.getPresignedUrl$.and.returnValue(throwError(() => new Error('unavailable')));
    settings$.next(settings$.value);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    expect(root.textContent).toContain("L'image du club est indisponible");
    expect(root.querySelector('h1')?.textContent).toContain('Bridge Club');
  });
});
