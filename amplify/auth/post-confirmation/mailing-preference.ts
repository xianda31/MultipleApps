import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';

export const lambda = new LambdaClient({});

export async function enableConfirmedAccountMailing(
  triggerSource: string, userPoolId: string, email: string | undefined,
): Promise<void> {
  if (triggerSource !== 'PostConfirmation_ConfirmSignUp') return;
  if (!email) throw new Error('Confirmed account has no email');
  const result = await lambda.send(new InvokeCommand({
    FunctionName: `account-mailing-${userPoolId}`,
    Payload: Buffer.from(JSON.stringify({ email })),
  }));
  if (result.FunctionError) {
    throw new Error('Could not activate mailing for the confirmed account');
  }
}
