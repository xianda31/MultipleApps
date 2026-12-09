import assert from 'node:assert/strict';
import test from 'node:test';
import { GetCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { client, controlLock, handler, lockCondition, publishCollector, publishVerdict } from './handler';

process.env['NFC_LOCK_TABLE'] = 'NfcLock';
process.env['NfcReaderSession_TABLE'] = 'NfcReaderSession';
process.env['NfcScan_TABLE'] = 'NfcScan';

test('dispatches the Amplify resolver event to each NFC operation', async context => {
  const token = 'b814482e-3c45-4df4-a3ef-b7a4ec0446e7';
  context.mock.method(client, 'send', async (command: unknown) => {
    if (command instanceof TransactWriteCommand) return {};
    if (command instanceof GetCommand) return command.input.TableName === 'NfcLock'
      ? {} : { Item: { id: command.input.Key?.['id'] } };
    throw new Error('Unexpected database command');
  });
  const event: Parameters<typeof handler>[0] = {
    typeName: 'Mutation', fieldName: 'controlNfcLock',
    arguments: { input: JSON.stringify({ action: 'status' }) },
    identity: { sub: 'owner', issuer: 'issuer', claims: {} },
    source: {}, request: { headers: {}, domainName: null }, prev: null,
  };
  assert.deepEqual(JSON.parse(await handler(event) as string), { occupied: false });
  assert.deepEqual(await handler({
    ...event, fieldName: 'publishNfcCollector',
    arguments: { input: JSON.stringify({ token, sessionId: 'tablet', generation: 1, status: 'active', tournament: '', message: '' }) },
  }), { id: 'tablet' });
  assert.deepEqual(await handler({
    ...event, fieldName: 'publishNfcVerdict',
    arguments: { input: JSON.stringify({ token, sessionId: 'tablet', scanId: 'scan', result: 'accepted', message: '' }) },
  }), { id: 'scan' });
  await assert.rejects(handler({ ...event, fieldName: 'unknown' }), /Opération NFC inconnue/);
});

test('exclusive NFC leases fence expired owners and prioritize waiting check-in', async context => {
  let now = 1_000_000;
  context.mock.method(Date, 'now', () => now);
  const record: Record<string, unknown> = {};
  const conditional = () => {
    const error = new Error('Conditional check failed');
    error.name = 'ConditionalCheckFailedException';
    throw error;
  };
  context.mock.method(client, 'send', async (command: unknown) => {
    if (command instanceof GetCommand) return { Item: { ...record } };
    if (!(command instanceof UpdateCommand)) throw new Error('Unexpected database command');
    const values = command.input.ExpressionAttributeValues ?? {};
    if (command.input.UpdateExpression?.startsWith('SET #owner')) {
      if (typeof record['expiresAt'] === 'number' && record['expiresAt'] > Number(values[':now'])) conditional();
      if (values[':kind'] === 'workspace' && typeof record['priorityUntil'] === 'number'
        && record['priorityUntil'] > Number(values[':now'])) conditional();
      Object.assign(record, { owner: values[':owner'], token: values[':token'], kind: values[':kind'],
        label: values[':label'], expiresAt: values[':expires'] });
      delete record['priorityUntil'];
    } else if (command.input.UpdateExpression === 'SET priorityUntil = :priority') {
      if (record['kind'] !== 'workspace' || Number(record['expiresAt']) <= Number(values[':now'])) conditional();
      record['priorityUntil'] = values[':priority'];
    } else {
      if (record['token'] !== values[':token'] || record['owner'] !== values[':owner']
        || Number(record['expiresAt']) <= Number(values[':now'])) conditional();
      if (command.input.UpdateExpression === 'SET expiresAt = :expires') record['expiresAt'] = values[':expires'];
      else for (const key of ['owner', 'token', 'kind', 'label', 'expiresAt']) delete record[key];
    }
    return {};
  });

  const workspace = await controlLock({ action: 'acquire', kind: 'workspace', label: 'Gestion des cartes' }, 'admin') as {
    acquired: boolean; token: string;
  };
  assert.equal(workspace.acquired, true);
  assert.deepEqual(await controlLock({ action: 'acquire', kind: 'checkin', label: 'Tournoi' }, 'operator'), {
    acquired: false, occupied: true, kind: 'workspace', label: 'Gestion des cartes', expiresAt: now + 45_000,
  });
  assert.deepEqual(await controlLock({ action: 'release', token: workspace.token }, 'admin'), { released: true });
  assert.deepEqual(await controlLock({ action: 'acquire', kind: 'workspace', label: '' }, 'admin'), {
    acquired: false, occupied: false,
  });
  const checkin = await controlLock({ action: 'acquire', kind: 'checkin', label: 'Tournoi' }, 'operator') as {
    acquired: boolean; token: string;
  };
  assert.equal(checkin.acquired, true);
  assert.notEqual(checkin.token, workspace.token);
  await assert.rejects(controlLock({ action: 'renew', token: workspace.token }, 'admin'), /expiré/);
  await assert.rejects(controlLock({ action: 'release', token: checkin.token }, 'admin'), /autre poste/);
  const condition = lockCondition(checkin.token, 'operator', 'checkin');
  assert.equal(condition.ExpressionAttributeValues[':token'], checkin.token);
  assert.equal(condition.ExpressionAttributeValues[':owner'], 'operator');
  assert.equal(condition.ExpressionAttributeValues[':kind'], 'checkin');
  now += 45_001;
  const successor = await controlLock({ action: 'acquire', kind: 'workspace', label: '' }, 'admin') as {
    acquired: boolean; token: string;
  };
  assert.equal(successor.acquired, true);
  await assert.rejects(controlLock({ action: 'renew', token: checkin.token }, 'operator'), /expiré/);
});

test('lock does not hide database errors', async context => {
  context.mock.method(client, 'send', async () => { throw new Error('DynamoDB unavailable'); });
  await assert.rejects(controlLock({ action: 'acquire', kind: 'workspace', label: '' }, 'admin'), /DynamoDB unavailable/);
});

test('collector state and verdict are written only in a transaction guarded by the current owner', async context => {
  const token = 'b814482e-3c45-4df4-a3ef-b7a4ec0446e7';
  const transactions: TransactWriteCommand[] = [];
  context.mock.method(client, 'send', async (command: unknown) => {
    if (command instanceof TransactWriteCommand) { transactions.push(command); return {}; }
    if (command instanceof GetCommand) return { Item: { id: command.input.Key?.['id'] } };
    throw new Error('Unexpected database command');
  });
  await publishCollector({ token, sessionId: 'tablet', generation: 1, status: 'active', tournament: 'Tournoi', message: '' }, 'owner');
  await publishVerdict({ token, sessionId: 'tablet', scanId: 'scan', result: 'accepted', message: 'Oui' }, 'owner');
  for (const command of transactions) {
    const condition = command.input.TransactItems?.[0].ConditionCheck;
    assert.equal(condition?.TableName, 'NfcLock');
    assert.equal(condition?.ExpressionAttributeValues?.[':token'], token);
    assert.equal(condition?.ExpressionAttributeValues?.[':owner'], 'owner');
  }
  assert.equal(transactions[0].input.TransactItems?.[1].Update?.TableName, 'NfcReaderSession');
  assert.match(transactions[0].input.TransactItems?.[1].Update?.ConditionExpression ?? '', /collectorGeneration < :generation/);
  assert.equal(transactions[0].input.TransactItems?.[1].Update?.ExpressionAttributeValues?.[':generation'], 1);
  const scan = transactions[1].input.TransactItems?.[1].Update;
  assert.equal(scan?.TableName, 'NfcScan');
  assert.equal(scan?.ExpressionAttributeValues?.[':pending'], 'pending');
  assert.equal(scan?.ExpressionAttributeValues?.[':session'], 'tablet');
  assert.equal(transactions[1].input.TransactItems?.[0].ConditionCheck?.ExpressionAttributeValues?.[':kind'], 'checkin');
});

test('a replaced holder and an older state publication cannot overwrite a successor', async context => {
  const first = 'b814482e-3c45-4df4-a3ef-b7a4ec0446e7';
  const second = '37bab49e-0094-41db-8f02-d3ab10690bce';
  let current = first;
  let sequence = 0;
  let lastLease = '';
  let generation = 0;
  let status = '';
  context.mock.method(client, 'send', async (command: unknown) => {
    if (command instanceof GetCommand) return { Item: { id: 'tablet', collectorStatus: status, collectorSequence: sequence } };
    if (!(command instanceof TransactWriteCommand)) throw new Error('Unexpected database command');
    const guard = command.input.TransactItems?.[0].ConditionCheck?.ExpressionAttributeValues;
    const update = command.input.TransactItems?.[1].Update;
    const values = update?.ExpressionAttributeValues;
    const lease = String(values?.[':lease'] ?? '');
    if (guard?.[':token'] !== current
      || (update?.TableName === 'NfcReaderSession' && lease === lastLease && Number(values?.[':generation']) <= generation)) {
      const error = new Error('Condition failed');
      error.name = 'TransactionCanceledException';
      throw error;
    }
    if (update?.TableName === 'NfcReaderSession') {
      lastLease = lease;
      generation = Number(values?.[':generation']);
      status = String(values?.[':status']);
      sequence++;
    }
    return {};
  });
  const state = (token: string, generation: number, status: 'active' | 'stopped') =>
    publishCollector({ token, sessionId: 'tablet', generation, status, tournament: '', message: '' }, 'owner');
  await state(first, 2, 'stopped');
  await assert.rejects(state(first, 1, 'active'), /Condition failed/);
  current = second;
  await state(second, 1, 'active');
  await assert.rejects(state(first, 3, 'stopped'), /Condition failed/);
  await assert.rejects(publishVerdict({
    token: first, sessionId: 'tablet', scanId: 'scan', result: 'accepted', message: '',
  }, 'owner'), /Condition failed/);
  assert.equal(status, 'active');
  assert.equal(sequence, 2);
});
