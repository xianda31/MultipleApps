import { defineFunction } from '@aws-amplify/backend';

export const accountInvitationAdmin = defineFunction({
  name: 'account-invitation-admin',
  resourceGroupName: 'data',
  entry: './admin.ts',
  timeoutSeconds: 30,
});

export const accountInvitationPublic = defineFunction({
  name: 'account-invitation-public',
  resourceGroupName: 'data',
  entry: './public.ts',
  timeoutSeconds: 30,
});

export const accountMailingPreference = defineFunction({
  name: 'account-mailing-preference',
  resourceGroupName: 'data',
  entry: './mailing-preference-handler.ts',
  timeoutSeconds: 20,
});
