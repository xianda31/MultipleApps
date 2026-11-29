import { CommonModule } from '@angular/common';
import { Component, OnDestroy, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { firstValueFrom, Subscription } from 'rxjs';
import { TabletNfcBridgeService } from '../../common/services/tablet-nfc-bridge.service';
import { ToastService } from '../../common/services/toast.service';
import { NfcWorkspaceService } from '../../common/services/nfc-workspace.service';
import {
  activeCardForMember, type CardAction, type ImportBatch, type ImportCheck, type ImportRow,
  type NfcCard, type NfcHistory, type NfcMember,
} from './nfc-domain';
import type { NfcSnapshot } from '../../../../../common/nfc-contract';
import { cardLabel } from './nfc-labels';
import { csvReport, readImportFile } from './nfc-import';
import { MembersService } from '../../common/services/members.service';
import { MemberSettingsService } from '../../common/services/member-settings.service';

@Component({
  selector: 'app-nfc-workspace',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './nfc-workspace.component.html',
})
export class NfcWorkspaceComponent implements OnInit, OnDestroy {
  readonly cardLabel = cardLabel;
  showWhiteCards = true;
  showPersonalCards = false;
  data: NfcSnapshot = { cards: [], members: [], requests: [], batches: [] };
  loaded = false;
  busy = false;
  acquiring = false;
  importing = false;
  stopImport = false;
  error = '';
  errorInCard = false;
  query = '';
  license = '';
  selectedUid = '';
  identified = false;
  history: NfcHistory[] = [];
  filename = '';
  fileRows: ImportRow[] = [];
  checks: ImportCheck[] = [];
  reportBatch: ImportBatch | null = null;
  private abort?: AbortController;
  private routeSubscription?: Subscription;
  private destroyed = false;

  constructor(
    private readonly service: NfcWorkspaceService,
    private readonly route: ActivatedRoute,
    private readonly membersService: MembersService,
    private readonly memberSettings: MemberSettingsService,
    private readonly tablet: TabletNfcBridgeService,
    private readonly toast: ToastService,
  ) {}

  ngOnInit(): void {
    this.routeSubscription = this.route.queryParamMap.subscribe(params => {
      this.license = params.get('license') ?? '';
      this.query = this.license;
      if (this.query) this.showPersonalCards = true;
    });
    void this.refresh();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.stopImport = true;
    this.abort?.abort();
    this.routeSubscription?.unsubscribe();
  }

  get selectedCard(): NfcCard | undefined { return this.data.cards.find(card => card.uid === this.selectedUid); }
  get conflictingCard(): NfcCard | undefined {
    return this.license ? activeCardForMember(this.data.cards, this.license, this.selectedUid) : undefined;
  }
  get selectedMember(): NfcMember | undefined {
    return this.data.members.find(member => member.license_number === this.selectedCard?.licenseNumber);
  }
  get filteredCards(): NfcCard[] {
    const search = this.query.trim().toLocaleLowerCase('fr');
    return this.data.cards.filter(card =>
      `${card.uid} ${card.licenseNumber ?? ''} ${this.owner(card.licenseNumber)} ${this.owner(card.licenseNumber, true)}`
        .toLocaleLowerCase('fr').includes(search));
  }
  get whiteCards(): NfcCard[] { return this.filteredCards.filter(card => card.kind === 'WHITE'); }
  get unclassifiedCards(): NfcCard[] { return this.filteredCards.filter(card => !card.kind); }
  get personalCards(): NfcCard[] {
    const options = { sensitivity: 'base' } as const;
    return this.filteredCards.filter(card => card.kind === 'PERSONAL').sort((left, right) => {
      const leftMember = this.memberForLicense(left.licenseNumber);
      const rightMember = this.memberForLicense(right.licenseNumber);
      if (!leftMember || !rightMember) return Number(!leftMember) - Number(!rightMember) || left.uid.localeCompare(right.uid);
      return (leftMember.lastname ?? '').localeCompare(rightMember.lastname ?? '', 'fr', options)
        || (leftMember.firstname ?? '').localeCompare(rightMember.firstname ?? '', 'fr', options)
        || left.uid.localeCompare(right.uid);
    });
  }
  get activeMembers(): NfcMember[] { return this.data.members.filter(member => member.lifecycleStatus === 'ACTIVE'); }
  get activeMembersByName(): NfcMember[] {
    const options = { sensitivity: 'base' } as const;
    return this.activeMembers.sort((left, right) =>
      (left.lastname ?? '').localeCompare(right.lastname ?? '', 'fr', options)
      || (left.firstname ?? '').localeCompare(right.firstname ?? '', 'fr', options)
      || left.license_number.localeCompare(right.license_number));
  }
  get canImport(): boolean {
    return this.checks.length > 0 && this.fileRows.length === this.checks.length && !this.checks.some(row => row.outcome === 'ERROR');
  }
  get importSummary(): { create: number; skip: number; error: number } {
    return this.checks.reduce((summary, row) => {
      if (row.outcome === 'CREATE') summary.create++;
      else if (row.outcome === 'SKIP') summary.skip++;
      else summary.error++;
      return summary;
    }, { create: 0, skip: 0, error: 0 });
  }
  get importErrors(): ImportCheck[] { return this.checks.filter(row => row.outcome === 'ERROR'); }
  private memberForLicense(license?: string | null): NfcMember | undefined {
    if (!license) return undefined;
    const matches = this.data.members.filter(member => member.license_number === license);
    return matches.length === 1 ? matches[0] : undefined;
  }

  owner(license?: string | null, surnameFirst = false): string {
    if (!license) return 'Sans titulaire';
    const matches = this.data.members.filter(member => member.license_number === license);
    if (matches.length !== 1) return matches.length ? 'Licence ambiguë' : 'Titulaire absent du répertoire';
    const { firstname, lastname } = matches[0];
    return surnameFirst ? `${lastname ?? ''} ${firstname ?? ''}`.trim() : `${firstname ?? ''} ${lastname ?? ''}`.trim();
  }

  stockCount(state: NfcCard['stockState']): number {
    return this.data.cards.filter(card => card.kind === 'WHITE' && card.stockState === state).length;
  }

  searchCards(query: string): void {
    this.query = query;
    if (query.trim() && this.personalCards.length) this.showPersonalCards = true;
  }

  async openMember(): Promise<void> {
    if (this.busy || !this.selectedMember) return;
    const id = this.selectedMember.id;
    await this.run(async () => {
      const members = await firstValueFrom(this.membersService.listMembers(true));
      const member = members.find(candidate => candidate.id === id);
      if (!member) throw new Error('Adhérent introuvable. Actualisez le répertoire.');
      await firstValueFrom(this.memberSettings.access_settings(member));
      await this.load();
    });
  }

  async refresh(): Promise<void> {
    if (this.busy) return;
    await this.run(async () => { await this.load(); });
  }

  private async load(): Promise<void> {
    this.loaded = false;
    this.data = await this.service.snapshot();
    this.loaded = true;
  }

  async selectCard(uid: string): Promise<void> {
    if (this.busy) return;
    this.selectedUid = uid;
    this.identified = true;
    this.history = [];
    await this.run(async () => { this.history = await this.service.history(`card:${uid}`); });
  }

  async readCard(): Promise<void> {
    if (this.busy) return;
    this.identified = false;
    this.selectedUid = '';
    this.history = [];
    this.acquiring = true;
    const abort = new AbortController();
    this.abort = abort;
    const timeout = window.setTimeout(() => abort.abort('timeout'), 35000);
    await this.run(async () => {
      const uid = await this.tablet.readOnce(abort.signal, 'Espace NFC — identification d’une carte',
        'Carte lue par l’espace NFC : aucun pointage.');
      if (abort.signal.aborted || this.destroyed) return;
      await this.load();
      this.selectedUid = uid;
      this.identified = true;
      this.history = await this.service.history(`card:${uid}`);
      this.toast.showInfo('Espace NFC', 'Lecture terminée : aucun pointage ni changement d’attribution.');
    }, abort);
    window.clearTimeout(timeout);
    this.acquiring = false;
    this.abort = undefined;
  }

  cancelRead(): void { this.abort?.abort('cancelled'); }

  async cardAction(action: CardAction): Promise<void> {
    if (this.busy || !this.loaded) return;
    const description: Record<CardAction, string> = {
      REGISTER_WHITE: 'Enregistrer cette carte blanche dans le stock disponible',
      ASSIGN: this.selectedCard
        ? `Activer cette carte pour ${this.owner(this.license)} (licence ${this.license})`
        : `Enregistrer cette carte comme nominative et l’attribuer à ${this.owner(this.license)} (licence ${this.license})`,
      DISABLE: 'Désactiver cette carte sans la remettre en stock',
      RETURN: 'Confirmer la restitution physique, retirer le titulaire et remettre cette carte blanche en stock',
      RESTORE: this.selectedCard?.kind === 'WHITE' && !this.selectedCard.licenseNumber
        ? 'Remettre cette carte blanche en stock disponible'
        : 'Remettre cette carte en service en conservant son titulaire ; elle restera désactivée',
      RETIRED: 'Mettre cette carte hors service',
      CLASSIFY_WHITE: 'Confirmer que cette carte est une carte blanche réutilisable',
      CLASSIFY_PERSONAL: 'Identifier cette carte existante comme carte nominative',
    };
    if (!window.confirm(`${description[action]} (${this.selectedUid}) ?`)) return;
    await this.run(async () => {
      await this.service.card(action, this.selectedUid, this.data, this.license);
      await this.load();
      this.history = await this.service.history(`card:${this.selectedUid}`);
      const message = action === 'ASSIGN' ? 'Attribution de la carte enregistrée.'
        : action === 'RESTORE' && this.selectedCard?.stockState === 'ASSIGNED'
          ? 'Carte remise en service mais encore désactivée. Vous pouvez la réactiver ou, si elle est blanche, la restituer au stock.'
          : 'Modification enregistrée.';
      this.toast.showInfo('Espace NFC', message);
    });
  }

  async readFile(event: Event): Promise<void> {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.files?.[0] || this.busy) return;
    const file = input.files[0];
    this.fileRows = [];
    this.checks = [];
    this.reportBatch = null;
    this.filename = '';
    await this.run(async () => {
      this.fileRows = await readImportFile(file);
      this.filename = file.name;
      await this.verifyFile();
    });
  }

  async preview(): Promise<void> {
    if (this.busy || !this.fileRows.length) return;
    this.checks = [];
    await this.run(() => this.verifyFile());
  }

  private async verifyFile(): Promise<void> {
    await this.load();
    this.checks = this.service.preview(this.fileRows, this.data);
  }

  async startImport(): Promise<void> {
    if (this.busy || !this.canImport) return;
    const summary = this.importSummary;
    const cards = summary.create > 1 ? 'cartes' : 'carte';
    const skipped = summary.skip
      ? `\n${summary.skip} ${summary.skip > 1 ? 'cartes déjà enregistrées seront ignorées' : 'carte déjà enregistrée sera ignorée'}.`
      : '';
    if (!window.confirm(`Importer ${summary.create} ${cards} du fichier ${this.filename} ?${skipped}`)) return;
    await this.run(async () => {
      this.reportBatch = await this.service.createBatch(this.filename, this.fileRows);
      await this.processImport(this.reportBatch);
    });
  }

  async resumeImport(batch: ImportBatch): Promise<void> {
    if (this.busy) return;
    await this.run(async () => {
      await this.load();
      const fresh = this.data.batches.find(candidate => candidate.id === batch.id);
      if (!fresh) throw new Error('Lot introuvable.');
      await this.processImport(fresh);
    });
  }

  private async processImport(batch: ImportBatch): Promise<void> {
    this.importing = true;
    this.stopImport = false;
    this.reportBatch = batch;
    try {
      await this.load();
      while (this.reportBatch.cursor < this.reportBatch.rows.length && !this.stopImport && !this.destroyed) {
        this.reportBatch = await this.service.importNext(this.reportBatch, this.data);
        const result = this.reportBatch.results[this.reportBatch.cursor - 1];
        if (result.outcome === 'CREATE') {
          // Reload after writes so subsequent checks include cards created by this import.
          await this.load();
        }
      }
      const message = this.stopImport ? 'Import suspendu. La progression est enregistrée.'
        : `Import terminé : ${this.reportBatch.results.filter(row => row.outcome === 'ERROR').length} erreur(s). Consultez le rapport.`;
      await this.load();
      this.toast.showInfo('Espace NFC', message);
    } finally { this.importing = false; }
  }

  downloadReport(batch?: ImportBatch): void {
    const results = batch?.results ?? this.checks;
    const csv = csvReport([
      ['ligne', 'prenom', 'nom', 'licence', 'uid', 'resultat', 'detail'],
      ...results.map(row => [row.line, row.firstname, row.lastname, row.licenseNumber, row.uid, row.outcome, row.message]),
    ]);
    this.download(csv, `nfc-${batch?.id ?? 'prevalidation'}.csv`);
  }

  downloadTemplate(): void {
    this.download(csvReport([['prenom', 'nom', 'licence', 'uid']]), 'modele-cartes-nfc.csv');
  }

  private download(content: string, filename: string): void {
    const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url; anchor.download = filename; anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  private async run(operation: () => Promise<void>, abort?: AbortController): Promise<void> {
    this.busy = true;
    this.error = '';
    this.errorInCard = !!abort;
    try { await operation(); }
    catch (error) {
      if (abort?.signal.reason !== 'cancelled' && !this.destroyed) {
        console.error('[Espace NFC]', error);
        this.error = abort?.signal.reason === 'timeout'
          ? 'Délai dépassé. Vérifiez la tablette et ppBCSTO ou ppTPE, puis réessayez.'
          : error instanceof Error ? error.message : 'Opération NFC impossible.';
      }
    } finally { this.busy = false; }
  }
}
