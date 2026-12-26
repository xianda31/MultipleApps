import { ChangeDetectorRef, Component, DestroyRef, Input, OnInit, ViewChild, ElementRef, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { BreakpointObserver } from '@angular/cdk/layout';
import { ActivatedRoute } from '@angular/router';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { FileService, S3_ROOT_FOLDERS } from '../../common/services/files.service';
import { firstValueFrom } from 'rxjs';
import * as pdfjsLib from 'pdfjs-dist';
import { TitleService } from '../../front/title/title.service';
import { PdfLinearViewerComponent } from './pdf-linear-viewer.component';

// Configure PDF.js worker with local version (v4.x compatible)
// Use the bundled worker from pdfjs-dist package (ES module .mjs)
if (typeof window !== 'undefined') {
    const pdfjsWorkerSrc = `/assets/pdf.worker.min.mjs`;
    try {
        (pdfjsLib as any).GlobalWorkerOptions.workerSrc = pdfjsWorkerSrc;
    } catch (e) {
        console.warn('[PdfViewerComponent] Failed to set PDF.js worker source:', e);
    }
}

@Component({
    selector: 'app-pdf-viewer',
    standalone: true,
    imports: [CommonModule, FormsModule, PdfLinearViewerComponent],
    templateUrl: './pdf-viewer.component.html',
    styleUrls: ['./pdf-viewer.component.scss']
})
export class PdfViewerComponent implements OnInit {
    readonly activeModal = inject(NgbActiveModal, { optional: true });
    @Input() pdfSrc!: string;
    @Input() documentTitle = '';
    @Input() hideRange: boolean = false;
    @Input() allowLinearView = false;
    @ViewChild('leftCanvas', { static: false }) leftCanvas?: ElementRef<HTMLCanvasElement>;
    @ViewChild('rightCanvas', { static: false }) rightCanvas?: ElementRef<HTMLCanvasElement>;
    @ViewChild('nextCanvas', { static: false }) nextCanvas?: ElementRef<HTMLCanvasElement>;
    @ViewChild('prevCanvas', { static: false }) prevCanvas?: ElementRef<HTMLCanvasElement>;
    @ViewChild('nextLeftCanvas', { static: false }) nextLeftCanvas?: ElementRef<HTMLCanvasElement>;
    
    pages: number[] = [];
    pagePairs: [number, number?][] = [];
    pdfError: string | null = null;
    presignedUrl: string | null = null;
    currentIndex: number = 0;
    isFlipping: boolean = false;
    flipDirection: 'left' | 'right' | null = null;
    displayIndex: number = 0;
    isLoading = true;
    bookletAspectRatio = 1.414;
    viewMode: 'booklet' | 'linear' = 'booklet';
    linearPage = 1;
    bookletAvailable = false;
    
    pdfDocument: any = null;
    private renderScale = 1.5;
    private renderTasks = new Map<HTMLCanvasElement, any>();

    constructor(
        private route: ActivatedRoute,
        private fileService: FileService,
        private titleService: TitleService,
        private changeDetector: ChangeDetectorRef,
        private breakpointObserver: BreakpointObserver,
        private destroyRef: DestroyRef,
    ) { }

    async ngOnInit(): Promise<void> {

        if (this.allowLinearView) {
            this.viewMode = 'linear';
            this.breakpointObserver.observe('(min-width: 992px) and (min-height: 600px)')
                .pipe(takeUntilDestroyed(this.destroyRef))
                .subscribe(state => {
                    this.bookletAvailable = state.matches;
                    if (!this.bookletAvailable && this.viewMode === 'booklet') {
                        this.setViewMode('linear');
                    }
                });
        }
        this.titleService.setTitle(this.allowLinearView ? this.pdfDisplayTitle : 'Agenda compétitions Midi-Pyrénées ');
        // this.pdfSrc = 'Agenda_2025_26.pdf'; // Valeur par défaut
        if (!this.pdfSrc) {
            const dataSrc = this.route.snapshot.data['pdf_src'];
            if (dataSrc) {
                this.pdfSrc = dataSrc;
                console.log('[PdfBookletViewer] pdf_src from route:', this.pdfSrc);
            } else {
                console.warn('[PdfBookletViewer] pdf_src not found in route data');
                this.pdfError = 'Aucun fichier PDF configuré.';
                this.isLoading = false;
            }
        }

        let s3Key = this.pdfSrc;
        if (this.pdfSrc && !this.pdfSrc.startsWith(S3_ROOT_FOLDERS.DOCUMENTS + '/')) {
            s3Key = S3_ROOT_FOLDERS.DOCUMENTS + '/' + this.pdfSrc;
        }
        if (s3Key) {
            try {
                this.presignedUrl = await firstValueFrom(this.fileService.getPresignedUrl$(s3Key, true));
                await this.loadPdf();
            } catch (err) {
                this.pdfError = "Impossible de récupérer l'URL du PDF depuis S3.";
                this.isLoading = false;
                console.error('[PdfBookletViewer] Erreur getPresignedUrl$:', err);
            }
        }
    }

    closeModal(): void {
        this.activeModal?.dismiss();
    }

    get pdfFileName(): string {
        const fileName = (this.pdfSrc || '').split(/[?#]/)[0].split('/').pop() || 'Document PDF';
        try {
            return decodeURIComponent(fileName);
        } catch {
            return fileName;
        }
    }

    get pdfDisplayTitle(): string {
        return this.documentTitle.trim() || this.pdfFileName;
    }

    setViewMode(mode: 'booklet' | 'linear'): void {
        if (mode === this.viewMode
            || (mode === 'booklet' && this.allowLinearView && !this.bookletAvailable)
            || (this.isFlipping && !(this.allowLinearView && mode === 'linear' && !this.bookletAvailable))) return;
        if (mode === 'linear') {
            this.linearPage = this.displayIndex === 0 ? 1 : this.pagePairs[this.displayIndex - 1][0];
        } else {
            this.displayIndex = this.linearPage <= 1 ? 0 : Math.floor(this.linearPage / 2);
            this.currentIndex = this.displayIndex;
        }
        this.viewMode = mode;
        if (mode === 'booklet') void this.renderCurrentPages();
    }

    async loadPdf(): Promise<void> {
        if (!this.presignedUrl) {
            this.isLoading = false;
            return;
        }
        
        try {
            const loadingTask = pdfjsLib.getDocument({
                url: this.presignedUrl,
                disableStream: true,
                disableAutoFetch: true,
            });
            this.pdfDocument = await loadingTask.promise;
            const numPages = this.pdfDocument.numPages;
            const firstPage = await this.pdfDocument.getPage(1);
            const viewport = firstPage.getViewport({ scale: 1 });
            this.bookletAspectRatio = 2 * viewport.width / viewport.height;
            
            this.pages = Array.from({ length: numPages }, (_, i) => i + 1);
            this.pagePairs = [];
            
            for (let i = 2; i <= this.pages.length; i += 2) {
                const pair: [number, number?] = [i];
                if (i + 1 <= this.pages.length) {
                    pair.push(i + 1);
                }
                this.pagePairs.push(pair);
            }
            
            this.pdfError = null;
            this.changeDetector.detectChanges();
            await this.renderCurrentPages(false);
        } catch (error) {
            console.error('[PdfBookletViewer] Error loading PDF:', error);
            this.pdfError = 'Impossible de charger le PDF.';
        } finally {
            this.isLoading = false;
        }
    }

    async renderCurrentPages(preloadNext: boolean = true): Promise<void> {
        if (!this.pdfDocument) return;

        if (this.displayIndex === 0) {
            // Page 1 à gauche
            await this.renderPage(1, this.leftCanvas?.nativeElement);
            
            // Page vide à droite (fond blanc)
            if (this.rightCanvas?.nativeElement) {
                const canvas = this.rightCanvas.nativeElement;
                const ctx = canvas.getContext('2d');
                if (ctx) {
                    // Obtenir les dimensions de la page 1 pour uniformité
                    const page1 = await this.pdfDocument.getPage(1);
                    const viewport = page1.getViewport({ scale: this.renderScale });
                    canvas.width = viewport.width;
                    canvas.height = viewport.height;
                    
                    // Remplir avec du blanc
                    ctx.fillStyle = '#ffffff';
                    ctx.fillRect(0, 0, canvas.width, canvas.height);
                }
            }
            
            // Pré-charger la page suivante (page 2) sur nextCanvas
            if (this.pagePairs.length > 0) {
                const nextPair = this.pagePairs[0];
                // On pré-charge la page de DROITE de la paire suivante (celle qui sera révélée)
                const pageToPreload = nextPair[1] || nextPair[0];
                const preload = this.renderPage(pageToPreload, this.nextCanvas?.nativeElement);
                if (preloadNext) {
                    await preload;
                }
            }
        } else {
            const pair = this.pagePairs[this.displayIndex - 1];
            if (pair) {
                await this.renderPage(pair[0], this.leftCanvas?.nativeElement);
                if (pair[1]) {
                    await this.renderPage(pair[1], this.rightCanvas?.nativeElement);
                } else {
                    if (this.rightCanvas?.nativeElement) {
                        const ctx = this.rightCanvas.nativeElement.getContext('2d');
                        if (ctx) {
                            ctx.clearRect(0, 0, this.rightCanvas.nativeElement.width, this.rightCanvas.nativeElement.height);
                        }
                    }
                }
            }
            
            // Pré-charger la page suivante sur nextCanvas
            if (this.displayIndex < this.pagePairs.length) {
                const nextPair = this.pagePairs[this.displayIndex];
                if (nextPair) {
                    // On pré-charge la page de DROITE de la paire suivante (celle qui sera révélée)
                    const pageToPreload = nextPair[1] || nextPair[0];
                    const preload = this.renderPage(pageToPreload, this.nextCanvas?.nativeElement);
                    if (preloadNext) {
                        await preload;
                    }
                }
            }
        }
    }

    async renderPage(pageNum: number, canvas: HTMLCanvasElement | undefined): Promise<void> {
        if (!canvas || !this.pdfDocument) return;

        // Annuler le rendu en cours sur ce canvas s'il existe
        const existingTask = this.renderTasks.get(canvas);
        if (existingTask) {
            try {
                await existingTask.cancel();
            } catch (e) {
                // Ignorer les erreurs d'annulation
            }
            this.renderTasks.delete(canvas);
        }

        try {
            const page = await this.pdfDocument.getPage(pageNum);
            const viewport = page.getViewport({ scale: this.renderScale });
            
            const context = canvas.getContext('2d');
            if (!context) return;

            canvas.height = viewport.height;
            canvas.width = viewport.width;

            const renderContext = {
                canvasContext: context,
                viewport: viewport
            };

            const renderTask = page.render(renderContext);
            this.renderTasks.set(canvas, renderTask);
            
            await renderTask.promise;
            
            this.renderTasks.delete(canvas);
        } catch (error: any) {
            this.renderTasks.delete(canvas);
            // Ignorer les erreurs d'annulation (RenderingCancelledException)
            if (error?.name !== 'RenderingCancelledException') {
                console.error('[PdfBookletViewer] Error rendering page', pageNum, error);
            }
        }
    }

    getCurrentPageLabel(): string {
        if (this.displayIndex === 0) {
            return 'Page 1';
        }
        const pair = this.pagePairs[this.displayIndex - 1];
        if (!pair) return 'Page 1';
        return pair[1] ? `Pages ${pair[0]}-${pair[1]}` : `Page ${pair[0]}`;
    }

    async prevPage(): Promise<void> {
        if (this.currentIndex > 0 && !this.isFlipping) {
            const prevDisplayIndex = this.displayIndex - 1;
            
            // Pré-charger les pages de la paire précédente
            if (prevDisplayIndex === 0) {
                // Retour à la page 1
                if (this.prevCanvas?.nativeElement && this.pdfDocument) {
                    const canvas = this.prevCanvas.nativeElement;
                    const ctx = canvas.getContext('2d');
                    if (ctx) {
                        const page1 = await this.pdfDocument.getPage(1);
                        const viewport = page1.getViewport({ scale: this.renderScale });
                        canvas.width = viewport.width;
                        canvas.height = viewport.height;
                        ctx.fillStyle = '#ffffff';
                        ctx.fillRect(0, 0, canvas.width, canvas.height);
                    }
                }
                // Page de gauche = page 1
                await this.renderPage(1, this.nextLeftCanvas?.nativeElement);
            } else {
                const prevPair = this.pagePairs[prevDisplayIndex - 1];
                if (prevPair) {
                    // Page de DROITE (qui revient)
                    const pageToPreload = prevPair[1] || prevPair[0];
                    await this.renderPage(pageToPreload, this.prevCanvas?.nativeElement);
                    
                    // Page de GAUCHE
                    await this.renderPage(prevPair[0], this.nextLeftCanvas?.nativeElement);
                }
            }
            
            // Lancer l'animation
            this.isFlipping = true;
            this.flipDirection = 'left';
            
            // À mi-parcours, swapper la page de gauche
            setTimeout(() => {
                if (this.leftCanvas?.nativeElement && this.nextLeftCanvas?.nativeElement) {
                    const leftCtx = this.leftCanvas.nativeElement.getContext('2d');
                    if (leftCtx) {
                        this.leftCanvas.nativeElement.width = this.nextLeftCanvas.nativeElement.width;
                        this.leftCanvas.nativeElement.height = this.nextLeftCanvas.nativeElement.height;
                        leftCtx.drawImage(this.nextLeftCanvas.nativeElement, 0, 0);
                    }
                }
            }, 700);
            
            // Copier rightCanvas juste AVANT la fin de l'animation
            setTimeout(async () => {
                // D'ABORD copier prevCanvas vers rightCanvas
                if (this.rightCanvas?.nativeElement && this.prevCanvas?.nativeElement) {
                    const rightCtx = this.rightCanvas.nativeElement.getContext('2d');
                    if (rightCtx) {
                        this.rightCanvas.nativeElement.width = this.prevCanvas.nativeElement.width;
                        this.rightCanvas.nativeElement.height = this.prevCanvas.nativeElement.height;
                        rightCtx.drawImage(this.prevCanvas.nativeElement, 0, 0);
                    }
                }
            }, 1350);
            
            // Arrêter l'animation, mettre à jour les indices et pré-charger APRÈS
            setTimeout(async () => {
                // Mettre à jour les indices ET arrêter l'animation en même temps
                this.displayIndex--;
                this.currentIndex--;
                this.isFlipping = false;
                this.flipDirection = null;
                
                // MAINTENANT pré-charger pour la prochaine navigation (l'animation est terminée)
                if (this.currentIndex > 0) {
                    const prevPrevDisplayIndex = this.displayIndex - 1;
                    if (prevPrevDisplayIndex === 0) {
                        // Page vide
                        if (this.prevCanvas?.nativeElement && this.pdfDocument) {
                            const canvas = this.prevCanvas.nativeElement;
                            const ctx = canvas.getContext('2d');
                            if (ctx) {
                                const page1 = await this.pdfDocument.getPage(1);
                                const viewport = page1.getViewport({ scale: this.renderScale });
                                canvas.width = viewport.width;
                                canvas.height = viewport.height;
                                ctx.fillStyle = '#ffffff';
                                ctx.fillRect(0, 0, canvas.width, canvas.height);
                            }
                        }
                    } else if (prevPrevDisplayIndex > 0) {
                        const prevPrevPair = this.pagePairs[prevPrevDisplayIndex - 1];
                        if (prevPrevPair) {
                            const pageToPreload = prevPrevPair[1] || prevPrevPair[0];
                            await this.renderPage(pageToPreload, this.prevCanvas?.nativeElement);
                        }
                    }
                }
            }, 1400);
        }
    }

    async nextPage(): Promise<void> {
        if (this.currentIndex < this.pagePairs.length && !this.isFlipping) {
            const nextDisplayIndex = this.displayIndex + 1;
            
            // Pré-charger les pages de la paire suivante
            if (nextDisplayIndex > 0 && nextDisplayIndex <= this.pagePairs.length) {
                const nextPair = this.pagePairs[nextDisplayIndex - 1];
                if (nextPair) {
                    // Page de DROITE (révélée pendant l'animation)
                    const rightPageToPreload = nextPair[1] || nextPair[0];
                    await this.renderPage(rightPageToPreload, this.nextCanvas?.nativeElement);
                    
                    // Page de GAUCHE (qui apparaîtra à la fin)
                    await this.renderPage(nextPair[0], this.nextLeftCanvas?.nativeElement);
                }
            }
            
            // Lancer l'animation
            this.isFlipping = true;
            this.flipDirection = 'right';
            
            // À mi-parcours de l'animation, swapper la page de gauche en douceur
            setTimeout(() => {
                if (this.leftCanvas?.nativeElement && this.nextLeftCanvas?.nativeElement) {
                    const leftCtx = this.leftCanvas.nativeElement.getContext('2d');
                    const nextLeftCtx = this.nextLeftCanvas.nativeElement.getContext('2d');
                    if (leftCtx && nextLeftCtx) {
                        // Copier nextLeftCanvas vers leftCanvas
                        this.leftCanvas.nativeElement.width = this.nextLeftCanvas.nativeElement.width;
                        this.leftCanvas.nativeElement.height = this.nextLeftCanvas.nativeElement.height;
                        leftCtx.drawImage(this.nextLeftCanvas.nativeElement, 0, 0);
                    }
                }
            }, 700); // À mi-parcours de l'animation
            
            // Copier rightCanvas juste AVANT la fin de l'animation
            setTimeout(async () => {
                // D'ABORD copier nextCanvas vers rightCanvas
                if (this.rightCanvas?.nativeElement && this.nextCanvas?.nativeElement) {
                    const rightCtx = this.rightCanvas.nativeElement.getContext('2d');
                    if (rightCtx) {
                        this.rightCanvas.nativeElement.width = this.nextCanvas.nativeElement.width;
                        this.rightCanvas.nativeElement.height = this.nextCanvas.nativeElement.height;
                        rightCtx.drawImage(this.nextCanvas.nativeElement, 0, 0);
                    }
                }
            }, 1350);
            
            // Arrêter l'animation, mettre à jour les indices et pré-charger APRÈS
            setTimeout(async () => {
                // Mettre à jour les indices ET arrêter l'animation en même temps
                this.displayIndex++;
                this.currentIndex++;
                this.isFlipping = false;
                this.flipDirection = null;
                
                // MAINTENANT pré-charger pour la prochaine navigation (l'animation est terminée)
                if (this.displayIndex < this.pagePairs.length) {
                    const nextNextPair = this.pagePairs[this.displayIndex];
                    if (nextNextPair) {
                        const pageToPreload = nextNextPair[1] || nextNextPair[0];
                        await this.renderPage(pageToPreload, this.nextCanvas?.nativeElement);
                    }
                }
            }, 1400);
        }
    }

    get isFirst(): boolean {
        return this.currentIndex === 0;
    }

    get isLast(): boolean {
        return this.currentIndex === this.pagePairs.length;
    }

    get showRightPage(): boolean {
        return true; // Afficher toujours la page de droite (vide pour la page 1)
    }

    private goToPageTimeout: any = null;

    async goToPage(newIndex: number): Promise<void> {
        if (this.isFlipping || newIndex < 0 || newIndex > this.pagePairs.length || newIndex === this.currentIndex) {
            return;
        }

        // Débouncer les changements rapides (throttle de 50ms)
        if (this.goToPageTimeout) {
            clearTimeout(this.goToPageTimeout);
        }

        this.goToPageTimeout = setTimeout(async () => {
            // Navigation directe sans animation
            this.displayIndex = newIndex;
            this.currentIndex = newIndex;
            await this.renderCurrentPages();
        }, 50);
    }
}
