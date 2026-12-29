import { toClubMemberList, toCompetitionListFromSearchResponseLegacy, toCompetitionResultStades } from './ffb-api.adapter';

describe('toClubMemberList', () => {
  function payloadWith(flag: Record<string, boolean>) {
    return {
      items: [{
        id: 1,
        ffbId: 123456,
        firstName: 'Jean',
        lastName: 'Abélanet',
        gender: 'M',
        birthdate: '1950-01-01',
        ...flag,
      }],
    };
  }

  it('reads the current licence flag', () => {
    expect(toClubMemberList(payloadWith({ licence: true }))[0].licence).toBeTrue();
  });

  it('accepts the licensee flag returned by newer FFB payloads', () => {
    expect(toClubMemberList(payloadWith({ licensee: true }))[0].licence).toBeTrue();
  });

  it('accepts the clubLicensee flag returned by detailed FFB payloads', () => {
    expect(toClubMemberList(payloadWith({ clubLicensee: true }))[0].licence).toBeTrue();
  });
});

describe('toCompetitionListFromSearchResponseLegacy', () => {
  it('keeps unknown probation state unset for V2 search results', () => {
    const competitions = toCompetitionListFromSearchResponseLegacy({
      items: [{
        id: 4575,
        competition: { id: 13, label: 'Open /4' },
        division: { id: 42, label: 'Performance' },
      }],
    });

    expect(competitions[0].allGroupsProbated).toBeUndefined();
  });

  it('preserves group labels for separate rankings', () => {
    const stades = toCompetitionResultStades({
      stades: [{
        organization: { id: 25, name: 'Pyrénées', type: 'committee' },
        phases: [{
          simultaneous: false,
          groups: [{ id: 19437, label: 'FC Groupe A', resultCount: 2 }],
        }],
      }],
    });

    expect(stades[0].phases[0].groups[0].label).toBe('FC Groupe A');
  });
});