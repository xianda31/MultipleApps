import { defineFunction } from '@aws-amplify/backend';

export const ticketingClose = defineFunction({
  name: 'ticketing-close',
  resourceGroupName: 'data',
  entry: './handler.ts',
  timeoutSeconds: 30,
  memoryMB: 256,
});
