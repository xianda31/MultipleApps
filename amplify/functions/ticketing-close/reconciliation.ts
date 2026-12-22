export type PhysicalPaymentMode = 'cash' | 'cheque';

export interface PhysicalPayment {
  id: string;
  mode: PhysicalPaymentMode;
  amountCents: number;
  reservationCount: number;
}

export interface PaidReservation {
  id: string;
  paymentId: string;
  amountCents: number;
}

export interface CountedAmounts {
  cash: number;
  cheque: number;
}

export interface ReconciledMode {
  mode: PhysicalPaymentMode;
  expectedCents: number;
  countedCents: number;
  differenceCents: number;
  revenueAccount: string;
  paymentIds: string[];
  reservationIds: string[];
}

export interface ClosureReconciliation {
  modes: ReconciledMode[];
  comment: string;
}

export interface PhysicalDepositEntry {
  season: string;
  date: string;
  tag: string;
  transaction_id: 'dépôt_collecte_espèces' | 'dépôt_collecte_chèques';
  amounts: { bank_in: number };
  operations: Array<{ label: string; values: Record<string, number>; productCodes?: string }>;
}

function assertCents(amount: number, label: string): void {
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new Error(`${label} invalide : un montant positif ou nul en centimes est attendu.`);
  }
}

function addCents(left: number, right: number): number {
  const result = left + right;
  if (!Number.isSafeInteger(result)) throw new Error('Montant total trop élevé.');
  return result;
}

/**
 * Validate a snapshot before producing the cash and cheque reconciliation.
 */
export function reconcilePhysicalPayments(
  payments: PhysicalPayment[],
  reservations: PaidReservation[],
  counted: CountedAmounts,
  comment: string,
  eventRevenueAccount: string,
): ClosureReconciliation {
  assertCents(counted.cash, 'Comptage des espèces');
  assertCents(counted.cheque, 'Comptage des chèques');
  const revenueAccount = eventRevenueAccount.trim();
  if (!revenueAccount) throw new Error('Compte de recette de l’événement manquant.');

  const paymentIds = new Set<string>();
  const reservationIds = new Set<string>();
  for (const payment of payments) {
    if (!payment.id || paymentIds.has(payment.id)) throw new Error('Encaissement manquant ou en double.');
    if (payment.mode !== 'cash' && payment.mode !== 'cheque') throw new Error('Mode de paiement physique invalide.');
    assertCents(payment.amountCents, 'Montant de l’encaissement');
    if (!Number.isSafeInteger(payment.reservationCount) || payment.reservationCount < 1) {
      throw new Error('Nombre de réservations invalide.');
    }
    paymentIds.add(payment.id);
  }
  for (const reservation of reservations) {
    if (!reservation.id || reservationIds.has(reservation.id)) throw new Error('Réservation manquante ou en double.');
    if (!paymentIds.has(reservation.paymentId)) throw new Error('Réservation sans encaissement correspondant.');
    assertCents(reservation.amountCents, 'Montant de la réservation');
    reservationIds.add(reservation.id);
  }

  const modes: ReconciledMode[] = (['cash', 'cheque'] as const).map(mode => {
    const modePayments = payments.filter(payment => payment.mode === mode);
    let expectedCents = 0;
    const modeReservationIds: string[] = [];

    for (const payment of modePayments) {
      const linked = reservations.filter(reservation => reservation.paymentId === payment.id);
      if (linked.length !== payment.reservationCount) throw new Error('Réservations de l’encaissement incomplètes.');
      const linkedTotal = linked.reduce((sum, reservation) => addCents(sum, reservation.amountCents), 0);
      if (linkedTotal !== payment.amountCents) throw new Error('Montant des réservations différent de l’encaissement.');
      expectedCents = addCents(expectedCents, payment.amountCents);
      for (const reservation of linked) {
        modeReservationIds.push(reservation.id);
      }
    }

    return {
      mode,
      expectedCents,
      countedCents: counted[mode],
      differenceCents: counted[mode] - expectedCents,
      revenueAccount,
      paymentIds: modePayments.map(payment => payment.id).sort(),
      reservationIds: modeReservationIds.sort(),
    };
  });

  const trimmedComment = comment.trim();
  if (modes.some(mode => mode.differenceCents !== 0) && !trimmedComment) {
    throw new Error('Un commentaire est requis en cas d’écart de caisse.');
  }
  return { modes, comment: trimmedComment };
}

export function physicalDepositEntries(
  reconciliation: ClosureReconciliation,
  eventTitle: string,
  season: string,
  date: string,
  productCode?: string,
): PhysicalDepositEntry[] {
  if (!eventTitle.trim() || !season.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error('Événement, saison ou date comptable invalide.');
  }
  return reconciliation.modes.filter(mode => mode.countedCents > 0).map(mode => {
    const label = mode.mode === 'cash' ? 'espèces' : 'chèques';
    const difference = mode.differenceCents;
    const differenceText = `${difference > 0 ? '+' : '-'}${(Math.abs(difference) / 100).toFixed(2).replace('.', ',')} €`;
    const amount = mode.countedCents / 100;
    return {
      season,
      date,
      tag: difference === 0 ? eventTitle.trim() : `${eventTitle.trim()} — écart de caisse ${label} ${differenceText}`,
      transaction_id: mode.mode === 'cash' ? 'dépôt_collecte_espèces' : 'dépôt_collecte_chèques',
      amounts: { bank_in: amount },
      operations: [{
        label: `Billetterie : dépôt ${label}`,
        values: { [mode.revenueAccount]: amount },
        ...(productCode?.trim() ? { productCodes: `#${productCode.trim()}` } : {}),
      }],
    };
  });
}
