import type { PostConfirmationTriggerHandler } from 'aws-lambda';
import {
  CognitoIdentityProviderClient,
  AdminAddUserToGroupCommand
} from '@aws-sdk/client-cognito-identity-provider';
import { env } from '$amplify/env/post-confirmation';
import { enableConfirmedAccountMailing } from './mailing-preference';

const client = new CognitoIdentityProviderClient();

// add user to group
export const handler: PostConfirmationTriggerHandler = async (event) => {
  const command = new AdminAddUserToGroupCommand({
    GroupName: env.TARGET_GROUP,
    Username: event.userName,
    UserPoolId: event.userPoolId
  });
  await client.send(command);
  await enableConfirmedAccountMailing(event.triggerSource, event.userPoolId, event.request.userAttributes.email);
  return event;
};