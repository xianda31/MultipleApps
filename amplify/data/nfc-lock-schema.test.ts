import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { App, Stack } from 'aws-cdk-lib';
import { CfnFunctionConfiguration } from 'aws-cdk-lib/aws-appsync';
import { UserPool } from 'aws-cdk-lib/aws-cognito';
import { CfnTable } from 'aws-cdk-lib/aws-dynamodb';
import { Asset } from 'aws-cdk-lib/aws-s3-assets';
import { AmplifyData, AmplifyDataDefinition } from '@aws-amplify/data-construct';
import { schema as definition } from './resource';

test('NFC lock mutations and filtered subscriptions transform with protected relay fields', () => {
  const { schema, jsFunctions } = definition.transform();
  assert.match(schema, /onNfcCollectorPublished\(id: ID!\): NfcReaderSession @aws_subscribe\(mutations: \["publishNfcCollector"\]\)/);
  assert.match(schema, /onNfcVerdictPublished\(sessionId: ID!\): NfcScan @aws_subscribe\(mutations: \["publishNfcVerdict"\]\)/);
  assert.match(schema, /collectorStatus: NfcCollectorStatus @auth\(rules: \[\{allow: groups, operations: \[read\]/);
  assert.match(schema, /result: NfcScanResult @auth\(rules: \[\{allow: groups, operations: \[read, create\]/);
  assert.ok(jsFunctions);
});

test('NFC session creation accepts its explicit ID without exposing collector fields', context => {
  const { schema } = definition.transform();
  const parts = [
    schema.match(/type NfcReaderSession\b[\s\S]*?\n\}/)?.[0],
    schema.match(/enum NfcReaderSessionStatus\b[\s\S]*?\n\}/)?.[0],
    schema.match(/enum NfcCollectorStatus\b[\s\S]*?\n\}/)?.[0],
  ];
  assert.ok(parts.every(Boolean));

  const outdir = mkdtempSync(join(tmpdir(), 'nfc-session-auth-'));
  context.after(() => rmSync(outdir, { recursive: true }));
  const stack = new Stack(new App({ autoSynth: false, outdir }), 'NfcSessionAuthorization');
  new AmplifyData(stack, 'Data', {
    definition: AmplifyDataDefinition.fromString(parts.join('\n')),
    authorizationModes: {
      defaultAuthorizationMode: 'AMAZON_COGNITO_USER_POOLS',
      userPoolConfig: { userPool: UserPool.fromUserPoolId(stack, 'UserPool', 'eu-west-3_example') },
    },
  });
  const createAuth = stack.node.findAll().find(node =>
    node instanceof CfnFunctionConfiguration && node.name === 'MutationcreateNfcReaderSessionauth0Function'
  );
  assert.ok(createAuth instanceof CfnFunctionConfiguration);
  const asset = stack.node.findAll().find(node =>
    node instanceof Asset && node.s3ObjectUrl === createAuth.requestMappingTemplateS3Location
  );
  assert.ok(asset instanceof Asset);
  const template = readFileSync(join(outdir, asset.assetPath), 'utf8');
  for (const group of ['Systeme', 'Administrateur', 'Editeur', 'Contributeur']) {
    const role = template.match(new RegExp(`"entity":"${group}","allowedFields":\\[([^\\]]*)\\]`));
    assert.ok(role, `Missing authorization for ${group}`);
    assert.match(role[1], /"id"/);
    assert.doesNotMatch(role[1], /"collectorStatus"|"collectorTournament"|"collectorMessage"|"collectorUpdatedAt"|"collectorSequence"/);
  }

  const table = stack.node.findAll().find(node => node instanceof CfnTable);
  assert.ok(table instanceof CfnTable);
  assert.deepEqual(stack.resolve(table.keySchema), [{ attributeName: 'id', keyType: 'HASH' }]);
  assert.deepEqual(stack.resolve(table.attributeDefinitions), [{ attributeName: 'id', attributeType: 'S' }]);
});
