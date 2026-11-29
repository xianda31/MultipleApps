import { changeCard, changeRequest, validateImport, type NfcMember } from './nfc-domain';
import { importRows, parseCsv, csvReport, readImportFile } from './nfc-import';

describe('NFC workflows', () => {
  const uid = '04E50142E37384', now = '2026-11-14T10:00:00.000Z';
  const members: NfcMember[] = [
    { id: 'one', license_number: '00123456', firstname: 'Alex', lastname: 'Exemple', lifecycleStatus: 'ACTIVE' },
    { id: 'two', license_number: '00876543', firstname: 'Camille', lastname: 'Autre', lifecycleStatus: 'ACTIVE' },
  ];
  const row = { uid, licenseNumber: '00123456', firstname: 'Alex', lastname: 'Exemple' };

  it('recycles white cards only after explicit return and preserves disabled loans', () => {
    const stock = changeCard('REGISTER_WHITE', uid, undefined, undefined, members, 'operator', now);
    const loan = changeCard('ASSIGN', uid, stock, members[0].license_number, members, 'operator', now);
    const disabled = changeCard('DISABLE', uid, loan, undefined, members, 'operator', now);
    expect(disabled.stockState).toBe('ASSIGNED');
    expect(disabled.licenseNumber).toBe(members[0].license_number);
    expect(() => changeCard('ASSIGN', uid, disabled, members[1].license_number, members, 'operator', now))
      .toThrowError(/Restituez/);
    const returned = changeCard('RETURN', uid, disabled, undefined, members, 'operator', now);
    expect(returned.stockState).toBe('AVAILABLE');
    expect(returned.licenseNumber).toBeUndefined();
    expect(changeCard('ASSIGN', uid, returned, members[1].license_number, members, 'operator', now).licenseNumber)
      .toBe(members[1].license_number);
  });

  it('corrects a disabled personal card to white before returning it to stock', () => {
    const personal = changeCard('ASSIGN', uid, undefined, row.licenseNumber, members, 'operator', now);
    expect(() => changeCard('CLASSIFY_WHITE', uid, personal, undefined, members, 'operator', now)).toThrow();
    const disabled = changeCard('DISABLE', uid, personal, undefined, members, 'operator', now);
    const corrected = changeCard('CLASSIFY_WHITE', uid, disabled, undefined, members, 'operator', now);
    expect(corrected.kind).toBe('WHITE');
    expect(corrected.licenseNumber).toBe(row.licenseNumber);
    const returned = changeCard('RETURN', uid, corrected, undefined, members, 'operator', now);
    expect(returned.stockState).toBe('AVAILABLE');
    expect(returned.licenseNumber).toBeUndefined();
    for (const stockState of ['LOST', 'RETIRED'] as const) {
      expect(() => changeCard('CLASSIFY_WHITE', uid, { ...disabled, stockState }, undefined, members, 'operator', now)).toThrow();
    }
  });

  it('blocks inactive holders, active transfers and lost/retired cards', () => {
    const card = changeCard('ASSIGN', uid, undefined, row.licenseNumber, members, 'operator', now);
    expect(() => changeCard('ASSIGN', uid, { ...card, kind: undefined }, row.licenseNumber, members, 'operator', now))
      .toThrowError(/type/);
    expect(() => changeCard('ASSIGN', uid, card, members[1].license_number, members, 'operator', now)).toThrowError(/Désactivez/);
    for (const lifecycleStatus of ['ARCHIVED', 'BANNED', null]) {
      expect(() => changeCard('ASSIGN', uid, undefined, row.licenseNumber,
        [{ ...members[0], lifecycleStatus }], 'operator', now)).toThrowError(/actif/);
    }
    for (const stockState of ['LOST', 'RETIRED'] as const) {
      const unavailable = { ...card, status: 'DISABLED' as const, stockState };
      expect(() => changeCard('ASSIGN', uid, unavailable, row.licenseNumber, members, 'operator', now)).toThrowError(/interdite/);
    }
  });

  it('restores lost and retired cards without implicitly reactivating or transferring them', () => {
    for (const kind of ['WHITE', 'PERSONAL'] as const) {
      for (const stockState of ['LOST', 'RETIRED'] as const) {
        const assigned = { ...changeCard('ASSIGN', uid, undefined, row.licenseNumber, members, 'operator', now), kind };
        const unavailable = { ...assigned, status: 'DISABLED' as const, stockState };
        const restored = changeCard('RESTORE', uid, unavailable, undefined, members, 'operator', now);
        expect(restored.status).toBe('DISABLED');
        expect(restored.stockState).toBe('ASSIGNED');
        expect(restored.licenseNumber).toBe(row.licenseNumber);
        expect(changeCard('ASSIGN', uid, restored, row.licenseNumber, members, 'operator', now).status).toBe('ACTIVE');
      }
    }
    const stock = changeCard('REGISTER_WHITE', uid, undefined, undefined, members, 'operator', now);
    for (const stockState of ['LOST', 'RETIRED'] as const) {
      const restored = changeCard('RESTORE', uid, { ...stock, stockState },
        undefined, members, 'operator', now);
      expect(restored.stockState).toBe('AVAILABLE');
      expect(restored.licenseNumber).toBeUndefined();
      expect(() => changeCard('RETURN', uid, { ...stock, stockState }, undefined, members, 'operator', now)).toThrow();
    }
    expect(() => changeCard('RESTORE', uid, stock, undefined, members, 'operator', now)).toThrow();
  });

  it('prevalidates batch size, duplicate UIDs, names, licences and existing assignments', () => {
    expect(() => validateImport([], members, [])).toThrowError(/1 à 500/);
    expect(() => validateImport(Array(501).fill(row), members, [])).toThrowError(/1 à 500/);
    expect(validateImport([row, row], members, [])[1].outcome).toBe('ERROR');
    expect(validateImport([{ ...row, licenseNumber: 'unknown' }], members, [])[0].outcome).toBe('ERROR');
    expect(validateImport([{ ...row, firstname: 'Wrong' }], members, [])[0].outcome).toBe('ERROR');
    const card = changeCard('ASSIGN', uid, undefined, row.licenseNumber, members, 'operator', now);
    expect(validateImport([row], members, [card])[0].outcome).toBe('SKIP');
    expect(validateImport([row], members, [{ ...card, status: 'DISABLED' }])[0].outcome).toBe('ERROR');
  });

  it('rejects another active card and duplicate recipients in a CSV, but skips the same active card', () => {
    const active = changeCard('ASSIGN', uid, undefined, row.licenseNumber, members, 'operator', now);
    const other = { ...row, uid: '04E50142E37385', licenseNumber: '123456' };
    expect(validateImport([other], members, [active])[0].message).toContain('autre carte active');
    expect(validateImport([row], members, [active])[0].outcome).toBe('SKIP');
    expect(validateImport([row, other], members, [])[1].message).toContain('plusieurs fois');
    expect(validateImport([other], members, [{ ...active, status: 'DISABLED' }])[0].outcome).toBe('CREATE');
  });

  it('matches numeric supplier licences without leading zeros to the stored member licence', () => {
    const supplierRow = { ...row, licenseNumber: '123456' };
    const check = validateImport([supplierRow], members, [])[0];
    expect(check.outcome).toBe('CREATE');
    expect(check.licenseNumber).toBe('00123456');
    expect(validateImport([{ ...row, licenseNumber: '000000123456' }], members, [])[0].outcome)
      .toBe('CREATE');
    const card = changeCard('ASSIGN', uid, undefined, check.licenseNumber, members, 'operator', now);
    expect(validateImport([supplierRow], members, [card])[0].outcome).toBe('SKIP');
    expect(validateImport([supplierRow], [...members, {
      ...members[0], id: 'duplicate', license_number: '123456',
    }], [])[0].message).toContain('ambiguë');
    expect(validateImport([supplierRow], [{ ...members[0], lifecycleStatus: 'ARCHIVED' }], [])[0].outcome)
      .toBe('ERROR');
  });

  it('tracks ordering with a minimum of ten and delivery without returning the white card', () => {
    const requested = changeRequest(undefined, row.licenseNumber, 'REQUESTED', members, now);
    expect(() => changeRequest(requested, row.licenseNumber, 'ORDERED', members, now, 'C-1', 9)).toThrowError(/10/);
    const ordered = changeRequest(requested, row.licenseNumber, 'ORDERED', members, now, 'C-1', 10);
    expect(() => changeRequest(ordered, row.licenseNumber, 'RECEIVED', members, now)).toThrowError(/nominative/);
    const card = changeCard('ASSIGN', uid, undefined, row.licenseNumber, members, 'operator', now);
    const received = changeRequest(ordered, row.licenseNumber, 'RECEIVED', members, now, undefined, undefined, card);
    expect(changeRequest(received, row.licenseNumber, 'DELIVERED', members, now, undefined, undefined, card).uid).toBe(uid);
    expect(() => changeRequest(requested, row.licenseNumber, 'DELIVERED', members, now)).toThrowError(/Transition/);
  });

  it('parses quoted CSVs without destroying leading zeros and refuses numeric spreadsheet identifiers', () => {
    const parsed = importRows(parseCsv('\uFEFFprenom;nom;licence;uid\r\n"Alex";"Exem;ple";"00123456";"04E50142E37384"\r\n'));
    expect(parsed[0].licenseNumber).toBe('00123456');
    expect(parsed[0].lastname).toBe('Exem;ple');
    expect(() => parseCsv('prenom;nom\n"unclosed')).toThrowError(/fermé/);
    expect(() => importRows([['prenom', 'nom', 'licence', 'uid'], ['Alex', 'Exemple', 123456, uid]])).toThrowError(/texte/);
    expect(csvReport([['=1+1']])).toContain("'=1+1");
  });

  it('rejects spreadsheet files in the supplier import', async () => {
    await expectAsync(readImportFile(new File([''], 'cards.xlsx'))).toBeRejectedWithError('Sélectionnez un fichier CSV.');
  });
});
