import { enableMailingForEmail } from './mailing-preference';

export async function handler(event: { email?: unknown }): Promise<void> {
  if (typeof event.email !== 'string') throw new Error('Missing account email');
  await enableMailingForEmail(event.email);
}
