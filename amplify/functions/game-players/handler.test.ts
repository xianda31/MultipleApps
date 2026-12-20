import assert from 'node:assert/strict';
import test from 'node:test';
import { GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { documentClient, mutatePlayers } from './handler';
import { decodeGamePlayers, rosterSignature } from '../../../projects/admin/src/app/back/fees/fees-collector/fees-pairs.util';
import type { Gamer, GameCheckIn, GamePlayersAction } from '../../../projects/admin/src/app/back/fees/fees.interface';

process.env['GAME_TABLE_NAME'] = 'Game';
process.env['GAME_CHECK_IN_TABLE_NAME'] = 'GameCheckIn';
process.env['GAME_SETTLEMENT_TABLE_NAME'] = 'GameSettlement';
process.env['NFC_LOCK_TABLE'] = 'NfcLock';

function player(index: number): Gamer {
  return {
    license: String(index + 1).padStart(8, '0'), index, firstname: 'Jean', lastname: 'Test',
    is_member: false, validated: false, enabled: true, in_euro: false,
    game_credits: 0, debt: 0, credit: 0, price: 5, photo_url$: null, member_id: null, my_birthday: null,
  };
}

test('NFC check-in transaction is fenced by its holder while manual check-in does not require the lock', async context => {
  const token = 'b814482e-3c45-4df4-a3ef-b7a4ec0446e7';
  const gamer = player(0);
  const transactions: TransactWriteCommand[] = [];
  context.mock.method(documentClient, 'send', async (command: unknown) => {
    if (command instanceof GetCommand) {
      if (command.input.TableName === 'Game') return { Item: {
        gameId: 'game', season: '2026', fee_rate: 'standard', member_trn_price: 3, non_member_trn_price: 5,
        alphabetic_sort: false, fees_doubled: false, gamers: [gamer], playersVersion: 1,
        createdAt: '2026-11-15T10:00:00.000Z', updatedAt: '2026-11-15T10:00:00.000Z',
      } };
      return {};
    }
    if (command instanceof TransactWriteCommand) { transactions.push(command); return {}; }
    throw new Error('Unexpected database command');
  });
  const checkIn: GamePlayersAction = {
    type: 'check-in', license: gamer.license, mode: 'card', source: 'nfc', expectedVersion: null, lockToken: token,
  };
  await mutatePlayers('game', checkIn, null, 'operator', 'owner');
  const guard = transactions[0].input.TransactItems?.find(item => item.ConditionCheck?.TableName === 'NfcLock')?.ConditionCheck;
  assert.equal(guard?.ExpressionAttributeValues?.[':token'], token);
  assert.equal(guard?.ExpressionAttributeValues?.[':owner'], 'owner');
  assert.equal(guard?.ExpressionAttributeValues?.[':kind'], 'checkin');
  await assert.rejects(mutatePlayers('game', { ...checkIn, lockToken: undefined }, null, 'operator', 'owner'), /verrou/i);
  await mutatePlayers('game', { ...checkIn, source: 'manual', lockToken: undefined }, null, 'operator');
  assert.equal(transactions[1].input.TransactItems?.some(item => item.ConditionCheck?.TableName === 'NfcLock'), false);
});

for (const scenario of ['add', 'remove', 'replace', 'legacy-string', 'closing', 'closing-race', 'stale-roster', 'check-in', 'stale-check-in', 'pointage-race', 'removal-race'] as const) {
  test(`atomic tournament players: ${scenario}`, async context => {
    let players = [player(0), player(1), player(2), player(3)];
    let version = 2;
    const checkIns = new Map<string, GameCheckIn>();
    let committed = 0;
    let attempts = 0;
    let closing = scenario === 'closing';
    let transaction: TransactWriteCommand['input'] | undefined;
    const snapshot = rosterSignature(players);
    const storedGame = () => ({
      gameId: 'game', season: '2026', fee_rate: 'standard', member_trn_price: 3, non_member_trn_price: 5,
      alphabetic_sort: false, fees_doubled: false,
      gamers: scenario === 'legacy-string' ? JSON.stringify(players) : players, playersVersion: version,
      createdAt: '2026-11-15T10:00:00.000Z', updatedAt: '2026-11-15T10:00:01.000Z',
    });
    const pointed: GameCheckIn = {
      gameId: 'game', license: player(0).license, mode: 'euro', source: 'manual',
      updatedBy: 'other', updatedAt: '2026-11-15T10:01:00.000Z',
    };
    if (scenario === 'stale-check-in') checkIns.set(pointed.license, pointed);
    context.mock.method(documentClient, 'send', async (command: unknown) => {
      if (command instanceof GetCommand) {
        assert.equal(command.input.ConsistentRead, true);
        if (command.input.TableName === 'Game') return { Item: storedGame() };
        if (command.input.TableName === 'GameSettlement') return { Item: closing ? { status: 'closing' } : undefined };
        if (command.input.TableName === 'GameCheckIn') return { Item: checkIns.get(String(command.input.Key?.['license'])) };
      }

      if (command instanceof TransactWriteCommand) {
        transaction = command.input;
        attempts++;
        if (attempts === 1 && (scenario === 'pointage-race' || scenario === 'removal-race' || scenario === 'closing-race')) {
          version++;
          if (scenario === 'pointage-race') checkIns.set(pointed.license, pointed);
          else if (scenario === 'closing-race') closing = true;
          else players = players.slice(2);
          const error = new Error('Concurrent update');
          error.name = 'TransactionCanceledException';
          throw error;
        }
        committed++;
        return {};
      }
      throw new Error('Unexpected database command');
    });
    const action: GamePlayersAction = ['check-in', 'stale-check-in', 'removal-race'].includes(scenario)
      ? { type: 'check-in', license: player(0).license, mode: 'card', source: 'manual', expectedVersion: null }
      : scenario === 'add' ? { type: 'add', players: [player(4), player(5)] }
      : scenario === 'replace'
        ? { type: 'replace', license: player(0).license, player: player(8) }
        : { type: 'remove', pairId: 'legacy-0' };
    const run = () => mutatePlayers('game', action, scenario === 'stale-roster' ? 'outdated' : snapshot, 'operator');
    if (scenario === 'closing' || scenario === 'closing-race') await assert.rejects(run, /clôture/);
    else if (scenario === 'stale-roster' || scenario === 'stale-check-in') await assert.rejects(run, /changé/);
    else if (scenario === 'pointage-race') await assert.rejects(run, /pointage a changé/i);
    else if (scenario === 'removal-race') await assert.rejects(run, /plus inscrit/);
    else {
      const saved = await run();
      assert.equal(saved.playersVersion, 3);
      assert.ok(Array.isArray(saved.gamers));
      const savedPlayers = decodeGamePlayers(saved.gamers);
      assert.deepEqual(transaction?.TransactItems?.[1].Update?.ExpressionAttributeValues?.[':players'], saved.gamers);
      if (scenario === 'add') {
        assert.equal(savedPlayers.length, 6);
        assert.equal(savedPlayers[4].pair_id, savedPlayers[5].pair_id);
        assert.notEqual(savedPlayers[4].pair_id, savedPlayers[0].pair_id);
      }
      if (scenario === 'remove' || scenario === 'legacy-string') assert.deepEqual(savedPlayers.map(candidate => candidate.index), [2, 3]);
      if (scenario === 'replace') {
        assert.equal(savedPlayers[0].license, player(8).license);
        assert.equal(savedPlayers[0].pair_id, 'legacy-0');
        assert.equal(savedPlayers[0].validated, false);
      }
      if (scenario === 'check-in') {
        assert.equal(savedPlayers[0].validated, true);
        assert.equal(transaction?.TransactItems?.filter(item => item.Put?.TableName === 'GameCheckIn').length, 1);
      }
      assert.equal(committed, 1);
      assert.equal(transaction?.TransactItems?.[0].ConditionCheck?.TableName, 'GameSettlement');
      assert.equal(transaction?.TransactItems?.[1].Update?.ConditionExpression, 'playersVersion = :previous');
      assert.equal(transaction?.TransactItems?.[1].Update?.ExpressionAttributeValues?.[':previous'], 2);
    }
    if (!['add', 'remove', 'replace', 'legacy-string', 'check-in'].includes(scenario)) assert.equal(committed, 0);
  });
}

test('FFB roster synchronization replaces an untouched stale roster', async context => {
  const stale = [player(0), player(1)];
  const fresh = [player(0), player(1), player(2), player(3)];
  fresh.forEach((candidate, index) => {
    candidate.index = index;
    candidate.pair_id = index < 2 ? 'ffb-10' : 'ffb-11';
  });
  let transaction: TransactWriteCommand['input'] | undefined;
  context.mock.method(documentClient, 'send', async (command: unknown) => {
    if (command instanceof GetCommand) {
      if (command.input.TableName === 'Game') return { Item: {
        gameId: 'game', season: '2026', fee_rate: 'standard', member_trn_price: 3, non_member_trn_price: 5,
        alphabetic_sort: false, fees_doubled: false, gamers: stale, playersVersion: 0,
        createdAt: '2026-11-15T10:00:00.000Z', updatedAt: '2026-11-15T10:00:00.000Z',
      } };
      return {};
    }
    if (command instanceof TransactWriteCommand) {
      transaction = command.input;
      return {};
    }
    throw new Error('Unexpected database command');
  });

  const saved = await mutatePlayers('game', { type: 'sync', players: fresh }, rosterSignature(stale), 'operator');

  assert.equal(decodeGamePlayers(saved.gamers).length, 4);
  assert.equal(saved.playersVersion, 1);
  assert.equal(saved.rosterSource, 'ffb');
  assert.equal(transaction?.TransactItems?.filter(item => item.Put).length, 0);
});

test('FFB roster synchronization refuses to overwrite an active check-in', async context => {
  const stale = [player(0), player(1)];
  const pointed: GameCheckIn = {
    gameId: 'game', license: stale[0].license, mode: 'euro', source: 'manual',
    updatedBy: 'operator', updatedAt: '2026-11-15T10:01:00.000Z',
  };
  context.mock.method(documentClient, 'send', async (command: unknown) => {
    if (!(command instanceof GetCommand)) throw new Error('Unexpected database command');
    if (command.input.TableName === 'Game') return { Item: {
      gameId: 'game', season: '2026', fee_rate: 'standard', member_trn_price: 3, non_member_trn_price: 5,
      alphabetic_sort: false, fees_doubled: false, gamers: stale, playersVersion: 0,
      createdAt: '2026-11-15T10:00:00.000Z', updatedAt: '2026-11-15T10:00:00.000Z',
    } };
    if (command.input.TableName === 'GameCheckIn' && command.input.Key?.['license'] === stale[0].license) {
      return { Item: pointed };
    }
    return {};
  });

  await assert.rejects(
    mutatePlayers('game', { type: 'sync', players: [player(0), player(1), player(2)] },
      rosterSignature(stale), 'operator'),
    /pointage a commencé/i,
  );
});

for (const scenario of ['replace-card', 'remove-cash', 'changed-check-in', 'concurrent-check-in'] as const) {
  test(`checked-in player change: ${scenario}`, async context => {
    const first = player(0);
    const partner = { ...player(1), validated: true, in_euro: true };
    const players = [first, partner];
    const stamp = '2026-11-15T10:01:00.000Z';
    const checkIns = new Map<string, GameCheckIn>([
      [first.license, { gameId: 'game', license: first.license, mode: scenario === 'replace-card' ? 'card' : 'euro',
        source: 'manual', updatedBy: 'operator', updatedAt: stamp }],
      [partner.license, { gameId: 'game', license: partner.license, mode: 'euro',
        source: 'manual', updatedBy: 'operator', updatedAt: stamp }],
    ]);
    let transaction: TransactWriteCommand['input'] | undefined;
    let attempts = 0;
    context.mock.method(documentClient, 'send', async (command: unknown) => {
      if (command instanceof GetCommand) {
        if (command.input.TableName === 'Game') return { Item: {
          gameId: 'game', season: '2026', fee_rate: 'standard', member_trn_price: 3, non_member_trn_price: 5,
          alphabetic_sort: false, fees_doubled: false, gamers: players, playersVersion: 2,
          createdAt: stamp, updatedAt: stamp,
        } };
        if (command.input.TableName === 'GameCheckIn') return { Item: checkIns.get(String(command.input.Key?.['license'])) };
        return {};
      }
      if (command instanceof TransactWriteCommand) {
        transaction = command.input;
        if (scenario === 'concurrent-check-in' && attempts++ === 0) {
          checkIns.set(first.license, { ...checkIns.get(first.license)!, mode: 'card', updatedAt: '2026-11-15T10:02:00.000Z' });
          const error = new Error('Concurrent update');
          error.name = 'TransactionCanceledException';
          throw error;
        }
        return {};
      }
      throw new Error('Unexpected database command');
    });
    const expectedFirst = { license: first.license, mode: scenario === 'replace-card' ? 'card' as const : 'euro' as const,
      updatedAt: scenario === 'changed-check-in' ? null : stamp };
    const action: GamePlayersAction = scenario === 'remove-cash'
      ? { type: 'remove', pairId: 'legacy-0', expectedCheckIns: [
        expectedFirst, { license: partner.license, mode: 'euro', updatedAt: stamp },
      ] }
      : { type: 'replace', license: first.license, player: player(8), expectedCheckIns: [expectedFirst] };
    const run = () => mutatePlayers('game', action, rosterSignature(players), 'operator');
    if (scenario === 'changed-check-in' || scenario === 'concurrent-check-in') {
      await assert.rejects(run, /pointage a changé/i);
      return;
    }
    const saved = await run();
    const cleared = transaction?.TransactItems?.filter(item => item.Put?.TableName === 'GameCheckIn').map(item => item.Put!);
    assert.equal(cleared?.length, scenario === 'remove-cash' ? 2 : 1);
    assert.ok(cleared?.every(item => item.Item?.['mode'] === 'unpointed'
      && item.ConditionExpression === 'updatedAt = :stamp'));
    const savedPlayers = decodeGamePlayers(saved.gamers);
    if (scenario === 'replace-card') {
      assert.equal(savedPlayers[0].validated, false);
      assert.equal(savedPlayers[1].license, partner.license);
      assert.equal(savedPlayers[1].validated, true);
    } else {
      assert.equal(savedPlayers.length, 0);
    }
  });
}
