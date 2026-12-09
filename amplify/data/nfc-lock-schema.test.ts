import assert from 'node:assert/strict';
import test from 'node:test';
import { schema as definition } from './resource';

test('NFC lock mutations and filtered subscriptions transform with protected relay fields', () => {
  const { schema, jsFunctions } = definition.transform();
  assert.match(schema, /onNfcCollectorPublished\(id: ID!\): NfcReaderSession @aws_subscribe\(mutations: \["publishNfcCollector"\]\)/);
  assert.match(schema, /onNfcVerdictPublished\(sessionId: ID!\): NfcScan @aws_subscribe\(mutations: \["publishNfcVerdict"\]\)/);
  assert.match(schema, /collectorStatus: NfcCollectorStatus @auth\(rules: \[\{allow: groups, operations: \[read\]/);
  assert.match(schema, /result: NfcScanResult @auth\(rules: \[\{allow: groups, operations: \[read, create\]/);
  assert.ok(jsFunctions);
});
