import { AsyncPipe, NgIf } from '@angular/common';
import { Component } from '@angular/core';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { catchError, map, Observable, of, switchMap } from 'rxjs';
import { ContactUsSettings } from '../../../common/interfaces/ui-conf.interface';
import { FileService } from '../../../common/services/files.service';
import { SystemDataService } from '../../../common/services/system-data.service';
import { TitleService } from '../../title/title.service';

interface ContactUsView {
  settings: ContactUsSettings | undefined;
  imageUrl: string | null;
  imageError: boolean;
  mapUrl: SafeResourceUrl | null;
  mapsLink: string | null;
}

@Component({
  selector: 'app-contact-us',
  standalone: true,
  imports: [AsyncPipe, NgIf],
  templateUrl: './contact-us.component.html',
  styleUrl: './contact-us.component.scss'
})
export class ContactUsComponent {
  readonly contact$: Observable<ContactUsView>;

  constructor(
    private readonly systemDataService: SystemDataService,
    private readonly fileService: FileService,
    private readonly sanitizer: DomSanitizer,
    titleService: TitleService
  ) {
    titleService.setTitle('Nous contacter');
    this.contact$ = this.systemDataService.get_ui_settings().pipe(
      switchMap(ui => {
        const settings = ui.contact_us;
        const query = settings?.map_query?.trim();
        const mapsLink = query ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}` : null;
        const mapUrl = query
          ? this.sanitizer.bypassSecurityTrustResourceUrl(`https://www.google.com/maps?q=${encodeURIComponent(query)}&output=embed`)
          : null;
        const image$ = settings?.image?.trim()
          ? this.fileService.getPresignedUrl$(settings.image.trim()).pipe(
              map(imageUrl => ({ imageUrl, imageError: false })),
              catchError(error => {
                console.error('Impossible de charger l’image de la page contact :', error);
                return of({ imageUrl: null, imageError: true });
              })
            )
          : of({ imageUrl: null, imageError: false });

        return image$.pipe(map(({ imageUrl, imageError }): ContactUsView => ({
          settings, imageUrl, imageError, mapUrl, mapsLink
        })));
      })
    );
  }
}
