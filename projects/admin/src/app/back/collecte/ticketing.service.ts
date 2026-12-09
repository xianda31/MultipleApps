import { Injectable } from '@angular/core';
import { generateClient } from 'aws-amplify/data';
import { z } from 'zod';
import type { Schema } from '../../../../../../amplify/data/resource';

export type TicketingReservation = Schema['TicketingReservation']['type'];
export type TicketingPayment = Schema['TicketingPayment']['type'];

export type TicketingPaymentMode = 'cash' | 'cheque' | 'card' | 'other';
export type TicketingPaymentStatus = 'active' | 'cancelled';
export type TicketingReservationStatus = 'reserved' | 'sold' | 'cancelled';

export interface ReservationImportRow {
  memberId?: string;
  memberName: string;
  isMember: boolean;
  expectedProductId?: string;
}

/** Événement de billetterie : identifié par son produit dédié (ex. « Repas de Noël 2026 »). */
export interface TicketingEventContext {
  productId: string;
  eventTitle: string;
  date: string;
  season: string;
  source?: string;
}

interface TicketingResult<T> {
  data?: T | null;
  errors?: ReadonlyArray<{ message: string }>;
  nextToken?: string | null;
}

const closureModeSchema = z.object({
  mode: z.enum(['cash', 'cheque']),
  expectedCents: z.number().int().nonnegative(),
  countedCents: z.number().int().nonnegative(),
  differenceCents: z.number().int(),
  revenueAccount: z.string(),
  paymentIds: z.array(z.string()),
  reservationIds: z.array(z.string()),
});
const closureSchema = z.object({
  id: z.string(), eventId: z.string(), eventTitle: z.string(), date: z.string(),
  createdAt: z.string(), entryIds: z.array(z.string()),
  reconciliation: z.object({ modes: z.array(closureModeSchema), comment: z.string() }),
  unpaidReservations: z.array(z.object({
    id: z.string(), memberName: z.string(), isMember: z.boolean(), memberId: z.string().optional(),
    amountCents: z.number().int().nonnegative(),
  })).nullable().optional(),
});
export type TicketingClosure = z.infer<typeof closureSchema>;
export type TicketingClosureMode = z.infer<typeof closureModeSchema>;
export interface TicketingClosureState {
  closure: TicketingClosure | null;
  reports: TicketingClosure[];
}

@Injectable({
  providedIn: 'root',
})
export class TicketingService {
  private get client() {
    return generateClient<Schema>();
  }

  private get models() {
    return (generateClient<Schema>() as any).models;
  }

  private requireData<T>(result: TicketingResult<T>, action: string): T {
    if (result.errors?.length) {
      throw new Error(`${action} : ${result.errors.map(error => error.message).join(' ; ')}`);
    }
    if (result.data == null) {
      throw new Error(`${action} : aucune donnée retournée.`);
    }
    return result.data;
  }

  private async listAll<T>(
    model: { list: (options: { limit: number; nextToken?: string }) => Promise<TicketingResult<Array<T | null>>> },
    action: string,
  ): Promise<T[]> {
    const entries: T[] = [];
    const seenTokens = new Set<string>();
    let nextToken: string | undefined;
    do {
      const result = await model.list({ limit: 1000, ...(nextToken ? { nextToken } : {}) });
      for (const entry of this.requireData(result, action)) {
        if (entry === null) throw new Error(`${action} : résultat incomplet.`);
        entries.push(entry);
      }
      nextToken = result.nextToken ?? undefined;
      if (nextToken && seenTokens.has(nextToken)) throw new Error(`${action} : pagination incohérente.`);
      if (nextToken) seenTokens.add(nextToken);
    } while (nextToken);
    return entries;
  }

  private async invokeClosure(input: object): Promise<unknown> {
    const client = this.client;
    if (typeof client.mutations.ticketingClose !== 'function') {
      throw new Error('Clôture indisponible : la configuration Amplify de cet environnement doit être mise à jour.');
    }
    const { data, errors } = await client.mutations.ticketingClose({ input: JSON.stringify(input) });
    if (errors?.length) throw new Error(errors.map(error => error.message).join(' ; '));
    if (data == null) throw new Error('La clôture n’a retourné aucune réponse.');
    let response: unknown = data;
    for (let i = 0; i < 2 && typeof response === 'string'; i++) {
      response = JSON.parse(response);
    }
    return response;
  }

  async getEventClosure(eventId: string): Promise<TicketingClosure | null> {
    return (await this.getEventClosureState(eventId)).closure;
  }

  async getEventClosureState(eventId: string): Promise<TicketingClosureState> {
    return z.object({ closure: closureSchema.nullable(), reports: z.array(closureSchema) }).refine(
      state => state.reports.every(report => report.eventId === eventId)
        && (!state.closure || state.closure.id === state.reports[state.reports.length - 1]?.id),
      'Historique des clôtures incohérent.',
    ).parse(
      await this.invokeClosure({ action: 'state', eventId }),
    );
  }

  async previewClosure(eventId: string): Promise<{ expectedCashCents: number; expectedChequeCents: number; sequence: number }> {
    return z.object({
      expectedCashCents: z.number().int().nonnegative(),
      expectedChequeCents: z.number().int().nonnegative(),
      sequence: z.number().int().positive(),
    }).parse(await this.invokeClosure({ action: 'preview', eventId }));
  }

  async reopenEvent(eventId: string, sequence: number): Promise<void> {
    z.object({ reopened: z.literal(true) }).parse(await this.invokeClosure({ action: 'reopen', eventId, sequence }));
  }

  async closeEvent(input: {
    eventId: string; sequence: number; expectedCashCents: number; expectedChequeCents: number;
    countedCashCents: number; countedChequeCents: number; comment: string; date: string;
  }): Promise<void> {
    await this.invokeClosure({ action: 'close', ...input });
  }

  /** Toutes les réservations de l'événement, quelle que soit la date d'import ou de paiement. */
  async listEventReservations(productId: string): Promise<TicketingReservation[]> {
    const entries = await this.listAll<TicketingReservation>(this.models.TicketingReservation, 'Lecture des réservations');
    return entries.filter(entry => entry.expectedProductId === productId);
  }

  /** Paiements saisis en billetterie pour l'événement. */
  async listEventPayments(productId: string): Promise<TicketingPayment[]> {
    const entries = await this.listAll<TicketingPayment>(this.models.TicketingPayment, 'Lecture des encaissements');
    return entries.filter(entry => entry.productId === productId);
  }

  async importReservations(
    rows: ReservationImportRow[],
    ctx: TicketingEventContext,
  ): Promise<{ created: number; updated: number }> {
    const existing = await this.listEventReservations(ctx.productId);
    const byKey = new Map(existing.map((entry) => [entry.reservationKey, entry]));

    let created = 0;
    let updated = 0;

    for (const row of rows) {
      const reservationKey = this.buildReservationKey(row.memberName, row.memberId);
      const previous = byKey.get(reservationKey);
      if (!previous) {
        this.requireData(await this.models.TicketingReservation.create({
          season: ctx.season,
          date: ctx.date,
          eventTitle: ctx.eventTitle.trim(),
          reservationKey,
          memberId: row.memberId,
          memberName: row.memberName.trim(),
          isMember: row.isMember,
          expectedProductId: ctx.productId,
          reservationStatus: 'reserved',
          source: ctx.source ?? 'csv',
        }), 'Création de la réservation');
        created += 1;
        continue;
      }

      if (previous.reservationStatus === 'sold') {
        continue;
      }

      this.requireData(await this.models.TicketingReservation.update({
        id: previous.id,
        memberId: row.memberId,
        memberName: row.memberName.trim(),
        isMember: row.isMember,
        source: ctx.source ?? previous.source ?? 'csv',
      }), 'Actualisation de la réservation');
      updated += 1;
    }

    return { created, updated };
  }

  async createPayment(input: {
    season: string;
    date: string;
    eventTitle: string;
    productId: string;
    paymentMode: TicketingPaymentMode;
    totalAmount: number;
    reservationCount: number;
  }): Promise<TicketingPayment> {
    return this.requireData<TicketingPayment>(
      await this.models.TicketingPayment.create({ ...input, status: 'active' }), 'Création de l’encaissement',
    );
  }

  async cancelPayment(payment: TicketingPayment): Promise<void> {
    if (payment.accountedAt) {
      throw new Error('Paiement déjà comptabilisé : annulation interdite.');
    }
    if (payment.status === 'cancelled') {
      return;
    }

    const reservations = payment.productId ? await this.listEventReservations(payment.productId) : [];
    const linkedReservations = reservations.filter((reservation) => reservation.paymentId === payment.id);

    await Promise.all([
      ...linkedReservations.map(async (reservation) => this.requireData(await this.models.TicketingReservation.update({
        id: reservation.id,
        reservationStatus: 'reserved',
        paymentId: null,
        paymentMode: null,
        paidAmount: null,
        paidAccount: null,
        paidProductId: null,
        paidChannel: null,
        paidAt: null,
        accountedAt: null,
      }), 'Libération de la réservation')),
      (async () => this.requireData(
        await this.models.TicketingPayment.update({ id: payment.id, status: 'cancelled' }),
        'Annulation de l’encaissement',
      ))(),
    ]);
  }

  async markReservationsSold(input: {
    reservationIds: string[];
    paymentId: string;
    paymentMode: TicketingPaymentMode;
    paidByReservationId: Record<string, { amount: number; account: string; productId: string }>;
  }): Promise<void> {
    const paidAt = new Date().toISOString();
    await Promise.all(
      input.reservationIds.map(async (id) => {
        const row = input.paidByReservationId[id];
        return this.requireData(await this.models.TicketingReservation.update({
          id,
          reservationStatus: 'sold',
          paymentId: input.paymentId,
          paymentMode: input.paymentMode,
          paidAmount: row.amount,
          paidAccount: row.account,
          paidProductId: row.productId,
          paidChannel: 'billetterie',
          paidAt,
        }), 'Enregistrement du règlement de la réservation');
      }),
    );
  }

  async markAccounted(input: {
    reservationIds: string[];
    paymentIds: string[];
    bookEntryIdByReservationId?: Record<string, string>;
  }): Promise<void> {
    const accountedAt = new Date().toISOString();
    await Promise.all([
      ...input.reservationIds.map(async (id) => this.requireData(await this.models.TicketingReservation.update({
        id, accountedAt, ...(input.bookEntryIdByReservationId?.[id] ? { bookEntryId: input.bookEntryIdByReservationId[id] } : {}),
      }), 'Comptabilisation de la réservation')),
      ...input.paymentIds.map(async (id) => this.requireData(
        await this.models.TicketingPayment.update({ id, accountedAt }), 'Comptabilisation de l’encaissement',
      )),
    ]);
  }

  /** Réservations réglées par une écriture comptable (vente caisse/en ligne, ou encaissements billetterie comptabilisés). */
  async listReservationsOfBookEntry(bookEntryId: string): Promise<TicketingReservation[]> {
    const entries = await this.listAll<TicketingReservation>(this.models.TicketingReservation, 'Lecture des réservations');
    return entries.filter(entry => entry.bookEntryId === bookEntryId && entry.reservationStatus === 'sold');
  }

  /**
   * L'écriture qui avait réglé ces réservations est supprimée ou intégralement remboursée :
   * elles redeviennent « réservées » (à payer) et les encaissements billetterie correspondants sont annulés.
   * Retourne les noms des personnes concernées.
   */
  async releaseReservationsOfBookEntry(bookEntryId: string): Promise<string[]> {
    const reservations = await this.listReservationsOfBookEntry(bookEntryId);
    const paymentIds = [...new Set(reservations.map((reservation) => reservation.paymentId).filter((id): id is string => !!id))];
    await Promise.all([
      ...reservations.map(async (reservation) => this.requireData(await this.models.TicketingReservation.update({
        id: reservation.id,
        reservationStatus: 'reserved',
        paymentId: null,
        paymentMode: null,
        paidAmount: null,
        paidAccount: null,
        paidProductId: null,
        paidChannel: null,
        paidAt: null,
        accountedAt: null,
        bookEntryId: null,
      }), 'Libération de la réservation')),
      ...paymentIds.map(async (id) => this.requireData(
        await this.models.TicketingPayment.update({ id, status: 'cancelled' }), 'Annulation de l’encaissement',
      )),
    ]);
    return reservations.map((reservation) => reservation.memberName);
  }

  buildReservationKey(memberName: string, memberId?: string): string {
    return memberId ? `member:${memberId}` : this.normalizeMemberName(memberName);
  }

  private normalizeMemberName(name: string): string {
    return (name ?? '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }
}
