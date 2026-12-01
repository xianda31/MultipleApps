import { extensions, util } from '@aws-appsync/utils';

export function request() {
  return { payload: null };
}

export function response(ctx) {
  const filter = ctx.args.id
    ? { id: { eq: ctx.args.id } }
    : { sessionId: { eq: ctx.args.sessionId } };
  extensions.setSubscriptionFilter(util.transform.toSubscriptionFilter(filter));
  return null;
}
