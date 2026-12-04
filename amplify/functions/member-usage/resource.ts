import { defineFunction } from '@aws-amplify/backend';

export const memberUsage = defineFunction({
  name: 'member-usage',
  resourceGroupName: 'data',
  entry: './handler.ts',
  timeoutSeconds: 15,
});
