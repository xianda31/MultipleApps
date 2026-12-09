import { defineFunction } from '@aws-amplify/backend';

export const nfcLock = defineFunction({
  name: 'nfc-lock',
  resourceGroupName: 'data',
  entry: './handler.ts',
  timeoutSeconds: 30,
  memoryMB: 256,
});
