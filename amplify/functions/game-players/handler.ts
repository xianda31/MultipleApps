import { randomUUID } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import type { Schema } from '../../data/resource';
import type { Gamer, GameCheckIn, GamePlayersAction } from '../../../projects/admin/src/app/back/fees/fees.interface';
import { changePairPlayers, decodeGamePlayers, expectedPlayerCheckIn, gamerPairs, rosterSignature, isStoredGamer } from '../../../projects/admin/src/app/back/fees/fees-collector/fees-pairs.util';
import { lockCondition } from '../nfc-lock/handler';
import { z } from 'zod';

export const documentClient = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPlayer(value: unknown): value is Gamer {
  return isStoredGamer(value);
}

function validExpectedCheckIns(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.every(item =>
    isRecord(item) && typeof item['license'] === 'string'
    && ['card', 'euro', 'none', 'unpointed'].includes(String(item['mode']))
    && (item['updatedAt'] === null || typeof item['updatedAt'] === 'string')));
}

function isGame(value: Record<string, unknown>): value is Schema['Game']['type'] {
  return ['gameId', 'season', 'fee_rate', 'createdAt', 'updatedAt'].every(key => typeof value[key] === 'string')
    && typeof value['member_trn_price'] === 'number' && typeof value['non_member_trn_price'] === 'number'
    && typeof value['fees_doubled'] === 'boolean' && typeof value['alphabetic_sort'] === 'boolean'
    && (value['rosterSource'] == null || value['rosterSource'] === 'ffb' || value['rosterSource'] === 'manual')
    && (value['playersVersion'] == null || (Number.isInteger(value['playersVersion']) && Number(value['playersVersion']) >= 0));
}

function isAction(value: unknown): value is GamePlayersAction {
  if (!isRecord(value)) return false;
  switch (value['type']) {
    case 'add': return Array.isArray(value['players']) && value['players'].every(isPlayer);
    case 'sync': return Array.isArray(value['players']) && value['players'].every(isPlayer);
    case 'remove': return typeof value['pairId'] === 'string' && validExpectedCheckIns(value['expectedCheckIns']);
    case 'replace': return typeof value['license'] === 'string' && isPlayer(value['player'])
      && validExpectedCheckIns(value['expectedCheckIns']);
    case 'check-in': return typeof value['license'] === 'string'
      && ['card', 'euro', 'none', 'unpointed'].includes(String(value['mode']))
      && ['manual', 'nfc'].includes(String(value['source']))
      && (value['source'] !== 'nfc' || z.string().uuid().safeParse(value['lockToken']).success)
      && (value['expectedVersion'] === null || typeof value['expectedVersion'] === 'string');
    default: return false;
  }
}

export const handler: Schema['mutateGamePlayers']['functionHandler'] = async event => {
  const action: unknown = typeof event.arguments.action === 'string'
    ? JSON.parse(event.arguments.action) : event.arguments.action;
  if (!isAction(action)) throw new Error('Modification de liste invalide.');
  const user = event.identity && 'username' in event.identity ? event.identity.username : 'unknown';
  const owner = event.identity && 'sub' in event.identity ? event.identity.sub : undefined;
  return mutatePlayers(event.arguments.gameId, action, event.arguments.expectedRoster, user, owner);
};

export async function mutatePlayers(
  gameId: string, action: GamePlayersAction, expectedRoster: string | null | undefined, user: string, owner?: string,
): Promise<Schema['Game']['type']> {
  const gameTable = process.env['GAME_TABLE_NAME'];
  const checkInTable = process.env['GAME_CHECK_IN_TABLE_NAME'];
  const settlementTable = process.env['GAME_SETTLEMENT_TABLE_NAME'];
  if (!gameTable || !checkInTable || !settlementTable) throw new Error('Tournament tables are not configured.');

  for (let attempt = 0; attempt < 3; attempt++) {
    const { Item: stored } = await documentClient.send(new GetCommand({
      TableName: gameTable, Key: { gameId }, ConsistentRead: true,
    }));
    if (!stored) throw new Error('La liste du tournoi doit être enregistrée avant modification.');
    if (!isGame(stored)) throw new Error('La configuration enregistrée du tournoi est invalide.');
    let players = decodeGamePlayers(stored['gamers']);
    const { Item: settlement } = await documentClient.send(new GetCommand({
      TableName: settlementTable, Key: { gameId }, ConsistentRead: true,
    }));
    if (settlement) throw new Error('Le tournoi est en cours de clôture ou déjà clôturé.');
    if (action.type !== 'check-in' && expectedRoster !== rosterSignature(players)) {
      throw new Error('La liste a changé sur un autre poste. Actualisez-la puis réessayez.');
    }
    const affected = action.type === 'remove'
      ? gamerPairs(players).find(pair => pair.id === action.pairId)?.players.map(player => player.license) ?? []
      : action.type === 'add' ? action.players.map(player => player.license)
        : action.type === 'replace' ? [action.license, action.player.license]
          : action.type === 'sync' ? [...players.map(player => player.license), ...action.players.map(player => player.license)]
            : [action.license];
    const affectedLicenses = [...new Set(affected)];
    const checkIns = new Map<string, GameCheckIn | undefined>();
    const checkInCreationDates = new Map<string, string>();
    for (const license of affectedLicenses) {
      const { Item } = await documentClient.send(new GetCommand({
        TableName: checkInTable, Key: { gameId, license }, ConsistentRead: true,
      }));
      let checkIn: GameCheckIn | undefined;
      if (Item) {
        const mode: unknown = Item['mode'];
        const source: unknown = Item['source'];
        if ((mode !== 'card' && mode !== 'euro' && mode !== 'none' && mode !== 'unpointed')
          || (source !== 'manual' && source !== 'nfc') || typeof Item['updatedAt'] !== 'string'
          || typeof Item['updatedBy'] !== 'string') throw new Error('Le pointage enregistré est invalide.');
        checkIn = { gameId, license, mode, source, updatedBy: Item['updatedBy'], updatedAt: Item['updatedAt'] };
        if (typeof Item['createdAt'] === 'string') checkInCreationDates.set(license, Item['createdAt']);
      }
      checkIns.set(license, checkIn);
      if (checkIn) players = players.map(player => player.license === license
        ? { ...player, validated: checkIn.mode !== 'unpointed', enabled: checkIn.mode !== 'none',
          in_euro: checkIn.mode === 'euro', check_in_updated_at: checkIn.updatedAt } : player);
    }
    const now = new Date(Math.max(Date.now(),
      ...[...checkIns.values()].map(item => item?.updatedAt ? Date.parse(item.updatedAt) + 1 : 0))).toISOString();
    let checkIn: GameCheckIn | undefined;
    if (action.type === 'check-in') {
      const player = players.find(candidate => candidate.license === action.license);
      if (!player) throw new Error('Ce joueur n’est plus inscrit dans ce tournoi.');
      const previous = checkIns.get(action.license);
      if ((previous?.updatedAt ?? null) !== action.expectedVersion) throw new Error('Le pointage a changé sur un autre poste.');
      if (action.source === 'nfc' && (action.mode !== 'card'
        || (player.validated && previous?.source === 'manual' && previous.mode !== 'card'))) {
        throw new Error('Le pointage NFC ne peut pas remplacer ce règlement manuel.');
      }
      checkIn = { gameId, license: action.license, mode: action.mode, source: action.source, updatedBy: user, updatedAt: now };
      players = players.map(candidate => candidate.license === action.license ? {
        ...candidate, validated: action.mode !== 'unpointed', enabled: action.mode !== 'none',
        in_euro: action.mode === 'euro', check_in_source: action.source,
        check_in_updated_by: user, check_in_updated_at: now,
      } : candidate);
    } else {
      if (action.type === 'sync') {
        if ([...checkIns.values()].some(checkIn => checkIn && checkIn.mode !== 'unpointed')) {
          throw new Error('Le pointage a commencé. La liste FFB ne peut plus remplacer la liste du tournoi.');
        }
        gamerPairs(action.players);
        players = action.players;
      } else {
      const departing = action.type === 'remove'
        ? gamerPairs(players).find(pair => pair.id === action.pairId)?.players ?? []
        : action.type === 'replace' ? players.filter(player => player.license === action.license) : [];
      if (action.type !== 'add') {
        const expected = action.expectedCheckIns;
        if (expected) {
          if (expected.length !== departing.length || departing.some(player => {
            const snapshot = expected.find(item => item.license === player.license);
            const current = expectedPlayerCheckIn(player);
            current.updatedAt = checkIns.get(player.license)?.updatedAt ?? null;
            return !snapshot || snapshot.mode !== current.mode || snapshot.updatedAt !== current.updatedAt;
          })) throw new Error('Le pointage a changé sur un autre poste. Vérifiez-le puis réessayez.');
        } else if (departing.some(player => player.validated)) {
          throw new Error('Le pointage a changé ou cette application doit être actualisée.');
        }
      }
      const incoming = action.type === 'add' ? action.players.map(player => player.license)
        : action.type === 'replace' ? [action.player.license] : [];
      if (incoming.some(license => {
        const previous = checkIns.get(license);
        return previous && previous.mode !== 'unpointed';
      })) {
        throw new Error('Un nouveau joueur possède déjà un pointage. Vérifiez la liste avant de continuer.');
      }
      players = changePairPlayers(players, action, randomUUID());
      players = players.map(player => {
        const previous = checkIns.get(player.license);
        return previous ? { ...player, check_in_updated_at: previous.updatedAt,
          check_in_source: previous.source, check_in_updated_by: previous.updatedBy } : player;
      });
      }
    }
    const version: number = stored['playersVersion'] ?? 0;
    const rosterSource = action.type === 'sync' ? 'ffb'
      : action.type === 'check-in' ? (stored['rosterSource'] ?? 'ffb') : 'manual';
    const next = { ...stored, gamers: players.map(player => ({ ...player, photo_url$: null })),
      playersVersion: version + 1, rosterSource, updatedAt: now };
    const items: NonNullable<ConstructorParameters<typeof TransactWriteCommand>[0]['TransactItems']> = [
      { ConditionCheck: { TableName: settlementTable, Key: { gameId }, ConditionExpression: 'attribute_not_exists(gameId)' } },
      { Update: {
        TableName: gameTable, Key: { gameId },
        UpdateExpression: 'SET gamers = :players, playersVersion = :next, rosterSource = :source, updatedAt = :now',
        ConditionExpression: stored['playersVersion'] == null ? 'attribute_not_exists(playersVersion)' : 'playersVersion = :previous',
        ExpressionAttributeValues: { ':players': next.gamers, ':next': next.playersVersion, ':source': rosterSource, ':now': now,
          ...(stored['playersVersion'] == null ? {} : { ':previous': version }) },
      } },
    ];
    if (action.type === 'check-in' && action.source === 'nfc') {
      if (!owner || !action.lockToken || !z.string().uuid().safeParse(action.lockToken).success) {
        throw new Error('Verrou de pointage NFC requis.');
      }
      items.push({ ConditionCheck: lockCondition(action.lockToken, owner, 'checkin') });
    }
    for (const [license, previous] of checkIns) {
      const condition = previous ? 'updatedAt = :stamp' : 'attribute_not_exists(gameId)';
      const values = previous ? { ':stamp': previous.updatedAt } : undefined;
      if (checkIn && license === checkIn.license) {
        items.push({ Put: {
          TableName: checkInTable, Item: { ...checkIn, createdAt: checkInCreationDates.get(license) ?? now, __typename: 'GameCheckIn' },
          ConditionExpression: condition, ExpressionAttributeValues: values,
        } });
      } else if (action.type !== 'check-in' && action.type !== 'add' && action.type !== 'sync'
        && (action.type === 'replace' ? license === action.license : !players.some(player => player.license === license))
        && previous && previous.mode !== 'unpointed') {
        items.push({ Put: {
          TableName: checkInTable,
          Item: { gameId, license, mode: 'unpointed', source: 'manual', updatedBy: user, updatedAt: now,
            createdAt: checkInCreationDates.get(license) ?? now, __typename: 'GameCheckIn' },
          ConditionExpression: condition, ExpressionAttributeValues: values,
        } });
      } else {
        items.push({ ConditionCheck: {
          TableName: checkInTable, Key: { gameId, license },
          ConditionExpression: condition, ExpressionAttributeValues: values,
        } });
      }
    }
    try {
      await documentClient.send(new TransactWriteCommand({ TransactItems: items }));
      return next;
    } catch (error) {
      if (!(error instanceof Error) || error.name !== 'TransactionCanceledException' || attempt === 2) throw error;
    }
  }
  throw new Error('La liste a changé pendant la modification. Réessayez.');
}
