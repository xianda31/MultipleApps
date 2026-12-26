import { TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';
import { FileService } from '../../common/services/files.service';
import { TitleService } from '../../front/title/title.service';
import { PdfViewerComponent } from './pdf-viewer.component';

describe('PdfViewerComponent title', () => {
    let titleService: jasmine.SpyObj<TitleService>;

    beforeEach(() => {
        titleService = jasmine.createSpyObj<TitleService>('TitleService', ['setTitle']);
        TestBed.configureTestingModule({
            imports: [PdfViewerComponent],
            providers: [
                { provide: ActivatedRoute, useValue: { snapshot: { data: {} } } },
                { provide: FileService, useValue: {} },
                { provide: TitleService, useValue: titleService },
            ],
        });
        spyOn(console, 'warn');
    });

    it('uses the magazine title for a library document', async () => {
        const viewer = TestBed.createComponent(PdfViewerComponent).componentInstance;
        viewer.allowLinearView = true;
        viewer.documentTitle = 'N°541';
        await viewer.ngOnInit();
        expect(titleService.setTitle).toHaveBeenCalledWith('N°541');
    });

    it('preserves the existing title outside the library', async () => {
        const viewer = TestBed.createComponent(PdfViewerComponent).componentInstance;
        await viewer.ngOnInit();
        expect(titleService.setTitle).toHaveBeenCalledWith('Agenda compétitions Midi-Pyrénées ');
    });
});
