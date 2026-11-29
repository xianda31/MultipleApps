import type {
  NfcCard, NfcMember, CardRequest, ImportRow, ImportCheck,
} from '../../../../../common/nfc-contract';
export type {
  NfcCard, NfcMember, CardRequest, ImportRow, ImportCheck, ImportBatch, NfcHistory,
} from '../../../../../common/nfc-contract';

export class NfcError extends Error {}

export type CardAction = 'REGISTER_WHITE' | 'ASSIGN' | 'DISABLE' | 'RETURN' | 'RESTORE'
  | 'RETIRED' | 'CLASSIFY_WHITE' | 'CLASSIFY_PERSONAL';

export function text(value: unknown, label: string, max = 160): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw new NfcError(`${label} absent ou invalide.`);
  }
  return value.trim();
}

export function normalizeUid(value: unknown): string {
  const uid = text(value, 'UID', 14).toUpperCase();
  if (!/^[0-9A-F]{14}$/.test(uid)) throw new NfcError('UID NTAG213 attendu : 14 caractères hexadécimaux.');
  return uid;
}

export function activeMember(members: NfcMember[], license: string): NfcMember {
  const matches = members.filter(member => member.license_number === license);
  if (matches.length !== 1) throw new NfcError('Licence inconnue ou ambiguë.');
  if (matches[0].lifecycleStatus !== 'ACTIVE') throw new NfcError('Le titulaire doit être explicitement actif.');
  return matches[0];
}

export function activeCardForMember(cards: NfcCard[], license: string, exceptUid: string): NfcCard | undefined {
  return cards.find(card => card.uid !== exceptUid && card.status === 'ACTIVE' && card.licenseNumber === license);
}

export function changeCard(
  action: CardAction, uid: string, previous: NfcCard | undefined, license: string | undefined,
  members: NfcMember[], actor: string, now: string,
): NfcCard {
  const card: NfcCard = previous ? { ...previous, updatedAt: now } : {
    uid, status: 'DISABLED', createdAt: now, updatedAt: now,
  };
  if (action === 'REGISTER_WHITE') {
    if (previous) throw new NfcError('Carte déjà connue : utilisez son dossier.');
    return { ...card, kind: 'WHITE', stockState: 'AVAILABLE' };
  }
  if (action === 'ASSIGN') {
    if (previous && !previous.kind) throw new NfcError('Choisissez d’abord le type de cette carte.');
    const owner = activeMember(members, text(license, 'Licence'));
    if (previous?.stockState === 'LOST' || previous?.stockState === 'RETIRED') {
      throw new NfcError('Carte hors service : attribution interdite.');
    }
    if (previous?.licenseNumber && previous.licenseNumber !== owner.license_number) {
      if (previous.kind === 'WHITE') throw new NfcError('Restituez la carte blanche avant un nouveau prêt.');
      if (previous.status === 'ACTIVE') throw new NfcError('Désactivez la carte avant de la réattribuer.');
    }
    return {
      ...card, kind: card.kind ?? 'PERSONAL', stockState: 'ASSIGNED', status: 'ACTIVE',
      licenseNumber: owner.license_number, assignedAt: now, assignedBy: actor,
    };
  }
  if (!previous) throw new NfcError('Carte inconnue.');
  if (action === 'RESTORE') {
    if (previous.stockState !== 'LOST' && previous.stockState !== 'RETIRED') {
      throw new NfcError('Cette carte n’est pas hors service.');
    }
    return {
      ...card, status: 'DISABLED',
      stockState: previous.kind === 'WHITE' && !previous.licenseNumber ? 'AVAILABLE' : 'ASSIGNED',
    };
  }
  if (action === 'CLASSIFY_WHITE' || action === 'CLASSIFY_PERSONAL') {
    const correctingPersonal = action === 'CLASSIFY_WHITE' && previous.kind === 'PERSONAL'
      && previous.status === 'DISABLED' && previous.stockState !== 'LOST' && previous.stockState !== 'RETIRED';
    if (previous.kind && !correctingPersonal) throw new NfcError('Le type de cette carte ne peut pas être modifié.');
    return { ...card, kind: action === 'CLASSIFY_WHITE' ? 'WHITE' : 'PERSONAL', stockState: previous.stockState ?? 'ASSIGNED' };
  }
  if (action === 'RETURN') {
    if (previous.kind !== 'WHITE' || previous.stockState === 'LOST' || previous.stockState === 'RETIRED'
      || previous.stockState === 'AVAILABLE') throw new NfcError('Cette carte ne peut pas être remise en stock.');
    delete card.licenseNumber;
    delete card.assignedAt;
    delete card.assignedBy;
    return { ...card, stockState: 'AVAILABLE', status: 'DISABLED' };
  }
  if (action === 'DISABLE') {
    if (previous.status !== 'ACTIVE') throw new NfcError('Carte déjà désactivée.');
    return { ...card, status: 'DISABLED' };
  }
  if (action === 'RETIRED') {
    return { ...card, status: 'DISABLED', stockState: 'RETIRED' };
  }
  throw new NfcError('Action carte inconnue.');
}

function sameName(left: string, right: string | null | undefined): boolean {
  const normalize = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase().replace(/[-'’\s]+/g, ' ').trim();
  return normalize(left) === normalize(right ?? '');
}

function importLicense(value: string): string {
  return /^\d+$/.test(value) ? value.replace(/^0+(?=\d)/, '') : value;
}

export function validateImport(
  rows: ImportRow[], members: NfcMember[], cards: NfcCard[],
): ImportCheck[] {
  if (!rows.length || rows.length > 500) {
    throw new NfcError('Le lot doit contenir 1 à 500 cartes.');
  }
  const seen = new Set<string>();
  const seenLicenses = new Set<string>();
  return rows.map((row, index) => {
    const check: ImportCheck = { ...row, line: index + 2, outcome: 'CREATE', message: 'Nouvelle attribution' };
    try {
      check.uid = normalizeUid(row.uid);
      check.licenseNumber = text(row.licenseNumber, 'Licence');
      check.firstname = text(row.firstname, 'Prénom');
      check.lastname = text(row.lastname, 'Nom');
      if (seen.has(check.uid)) throw new NfcError('UID présent plusieurs fois dans le fichier.');
      seen.add(check.uid);
      const matches = members.filter(member =>
        importLicense(member.license_number.trim()) === importLicense(check.licenseNumber));
      if (matches.length !== 1) throw new NfcError('Licence inconnue ou ambiguë.');
      const member = activeMember(members, matches[0].license_number);
      check.licenseNumber = member.license_number;
      if (!sameName(check.firstname, member.firstname) || !sameName(check.lastname, member.lastname)) {
        throw new NfcError('Nom/prénom différents du répertoire : vérifier le fichier.');
      }
      const card = cards.find(card => card.uid === check.uid);
      if (activeCardForMember(cards, check.licenseNumber, check.uid)) {
        throw new NfcError('Cet adhérent possède déjà une autre carte active.');
      }
      if (seenLicenses.has(check.licenseNumber)) throw new NfcError('Cet adhérent apparaît plusieurs fois dans le fichier.');
      if (card) {
        if (card.licenseNumber !== check.licenseNumber || card.status !== 'ACTIVE'
          || card.kind === 'WHITE' || card.stockState === 'LOST' || card.stockState === 'RETIRED') {
          throw new NfcError('Carte déjà connue avec une attribution, un type ou un état incompatible.');
        }
        check.outcome = 'SKIP';
        check.message = 'Carte déjà active pour cet adhérent : aucun changement';
      }
      seenLicenses.add(check.licenseNumber);
    } catch (error) {
      if (!(error instanceof NfcError)) throw error;
      check.outcome = 'ERROR';
      check.message = error.message;
    }
    return check;
  });
}

export function changeRequest(
  previous: CardRequest | undefined, licenseNumber: string, stage: CardRequest['stage'],
  members: NfcMember[], now: string, orderReference?: string, orderQuantity?: number, card?: NfcCard,
): CardRequest {
  const transitions: Record<CardRequest['stage'], CardRequest['stage'][]> = {
    REQUESTED: ['ORDERED', 'CANCELLED'],
    ORDERED: ['RECEIVED', 'CANCELLED'],
    RECEIVED: ['DELIVERED', 'CANCELLED'],
    DELIVERED: ['REQUESTED'],
    CANCELLED: ['REQUESTED'],
  };
  if ((!previous && stage !== 'REQUESTED') || (previous && !transitions[previous.stage].includes(stage))) {
    throw new NfcError('Transition de commande invalide. Actualisez la page.');
  }
  if (stage !== 'CANCELLED') activeMember(members, licenseNumber);
  if (stage === 'REQUESTED') return { licenseNumber, stage, createdAt: previous?.createdAt ?? now, updatedAt: now };
  const next: CardRequest = { ...previous!, licenseNumber, stage, updatedAt: now };
  if (stage === 'ORDERED') {
    next.orderReference = text(orderReference, 'Référence de commande');
    if (!Number.isInteger(orderQuantity) || orderQuantity! < 10) {
      throw new NfcError('La commande fournisseur doit comporter au moins 10 cartes.');
    }
    next.orderQuantity = orderQuantity;
  }
  if (stage === 'RECEIVED' || stage === 'DELIVERED') {
    if (!card || card.licenseNumber !== licenseNumber || card.status !== 'ACTIVE' || card.kind !== 'PERSONAL') {
      throw new NfcError('Une carte nominative active attribuée à cet adhérent est requise.');
    }
    next.uid = card.uid;
  }
  return next;
}
