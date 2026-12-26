import { TestBed } from '@angular/core/testing';
import { BreakpointObserver, BreakpointState } from '@angular/cdk/layout';
import { ActivatedRoute } from '@angular/router';
import { ReplaySubject } from 'rxjs';
import { FileService } from '../../common/services/files.service';
import { TitleService } from '../../front/title/title.service';
import { PdfViewerComponent } from './pdf-viewer.component';

describe('PdfViewerComponent title', () => {
    let titleService: jasmine.SpyObj<TitleService>;
    let breakpoints: ReplaySubject<BreakpointState>;
    let breakpointObserver: jasmine.SpyObj<BreakpointObserver>;

    beforeEach(() => {
        titleService = jasmine.createSpyObj<TitleService>('TitleService', ['setTitle']);
        breakpoints = new ReplaySubject<BreakpointState>(1);
        breakpointObserver = jasmine.createSpyObj<BreakpointObserver>('BreakpointObserver', ['observe']);
        breakpointObserver.observe.and.returnValue(breakpoints);
        TestBed.configureTestingModule({
            imports: [PdfViewerComponent],
            providers: [
                { provide: ActivatedRoute, useValue: { snapshot: { data: {} } } },
                { provide: FileService, useValue: {} },
                { provide: TitleService, useValue: titleService },
                { provide: BreakpointObserver, useValue: breakpointObserver },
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
        expect(viewer.viewMode).toBe('booklet');
        expect(breakpointObserver.observe).not.toHaveBeenCalled();
    });

    it('starts in continuous mode and offers booklet only on a large viewport', () => {
        breakpoints.next({ matches: true, breakpoints: {} });
        const fixture = TestBed.createComponent(PdfViewerComponent);
        const viewer = fixture.componentInstance;
        viewer.allowLinearView = true;
        viewer.pdfDocument = { numPages: 0 };
        viewer.presignedUrl = 'https://example.test/issue.pdf';
        fixture.detectChanges();

        expect(breakpointObserver.observe).toHaveBeenCalledWith('(min-width: 992px) and (min-height: 600px)');
        expect(viewer.viewMode).toBe('linear');
        expect(fixture.nativeElement.querySelector('.pdf-floating-controls')).not.toBeNull();
        expect(fixture.nativeElement.querySelector('app-pdf-linear-viewer')).not.toBeNull();

        spyOn(viewer, 'renderCurrentPages').and.resolveTo();
        viewer.pagePairs = [[2, 3], [4, 5]];
        viewer.linearPage = 5;
        viewer.setViewMode('booklet');
        expect(viewer.displayIndex).toBe(2);
        viewer.isFlipping = true;
        breakpoints.next({ matches: false, breakpoints: {} });
        fixture.detectChanges();
        expect(viewer.viewMode).toBe('linear');
        expect(viewer.linearPage).toBe(4);
        expect(fixture.nativeElement.querySelector('.pdf-floating-controls')).toBeNull();

        viewer.isFlipping = false;
        viewer.setViewMode('booklet');
        expect(viewer.viewMode).toBe('linear');
        breakpoints.next({ matches: true, breakpoints: {} });
        fixture.detectChanges();
        expect(viewer.viewMode).toBe('linear');
        expect(fixture.nativeElement.querySelector('.pdf-floating-controls')).not.toBeNull();
        fixture.destroy();
        expect(breakpoints.observers.length).toBe(0);
    });

    it('starts in continuous mode without booklet controls on a small viewport', () => {
        breakpoints.next({ matches: false, breakpoints: {} });
        const fixture = TestBed.createComponent(PdfViewerComponent);
        const viewer = fixture.componentInstance;
        viewer.allowLinearView = true;
        viewer.pdfDocument = { numPages: 0 };
        viewer.presignedUrl = 'https://example.test/issue.pdf';
        fixture.detectChanges();

        expect(viewer.viewMode).toBe('linear');
        expect(fixture.nativeElement.querySelector('.pdf-floating-controls')).toBeNull();
        viewer.setViewMode('booklet');
        expect(viewer.viewMode).toBe('linear');
    });
});
