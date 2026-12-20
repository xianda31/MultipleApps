import { Injectable } from '@angular/core';
import { generateClient } from 'aws-amplify/api';
import { catchError, defer, from, lastValueFrom, map, merge, Observable, of, switchMap, tap, filter } from 'rxjs';
import { safeGetCurrentUser$ } from '../authentification/safe-auth';
import { Member, Member_input } from '../interfaces/member.interface';
import { BookEntry, Operation } from '../interfaces/accounting.interface';
import { Schema } from '../../../../../../amplify/data/resource';
import { Product, Product_input } from '../../back/products/product.interface';
import { StripeProduct, StripeProductInput } from '../../back/products/stripe-product.interface';
import { PlayBook, PlayBook_input } from '../../back/game-cards/game-card.interface';
import { Page, Page_input, Snippet, Snippet_input } from '../interfaces/page_snippet.interface';
import {
  FEE_RATE,
  Game,
  GamePlayersAction,
  GameCheckIn,
  GameFeeConfiguration,
  Game_input,
  GameSettlement,
  GameSettlementAcquisition,
  GameSettlementContext,
  GameSettlementPhase,
} from '../../back/fees/fees.interface';
import { NavItem, NavItem_input } from '../interfaces/navitem.interface';
import { AssistanceRequest, AssistanceRequestInput } from '../interfaces/assistance-request.interface';
import { MailingList, MailingListInput } from '../../back/mailing/mailing-list.interface';
import { classifyMemberLookupError, sanitizeGraphqlErrors } from '../authentification/member-lookup-diagnostics';
import { collectStripeTransactionPages } from './stripe-transaction-pagination';
import { canResumeGameSettlement } from '../../back/fees/fees-collector/fees-settlement.util';
import { decodeGamePlayers } from '../../back/fees/fees-collector/fees-pairs.util';
import { GameCardAdvanceRequest, GameCardAdvanceResult, PreviousGameCardAdvance } from '../../../../../common/game-card-advance';
import outputs from '../../../../../../amplify_outputs.json';

@Injectable({
  providedIn: 'root'
})
export class DBhandler {
  private readonly legacySnippetSelectionSet = [
    'id',
    'title',
    'subtitle',
    'content',
    'public',
    'featured',
    'image',
    'file',
    'folder',
    'ownerPageId',
    'publishedAt',
    'createdAt',
    'updatedAt',
  ] as const;

  private readonly snippetSelectionSet = [
    ...this.legacySnippetSelectionSet,
    'documentPath',
  ] as const;

  private snippetDocumentPathSupported: boolean | undefined;

  constructor(
  ) { }

  private sanitizeSaleItemInput(product: Partial<Product>): any {
    const {
      productCode,
      fulfillmentParameters,
      createdAt,
      updatedAt,
      ...rest
    } = product as any;

    const normalizedCode = productCode ?? null;

    return {
      ...rest,
      productCode: normalizedCode,
      fulfillmentParameters: fulfillmentParameters == null
        ? null
        : typeof fulfillmentParameters === 'string'
          ? fulfillmentParameters
          : JSON.stringify(fulfillmentParameters),
    };
  }


  private _authMode(): Observable<'userPool' | 'identityPool'> {
    return safeGetCurrentUser$().pipe(
      map((user) => { return user !== null ? 'userPool' : 'identityPool' }),
      catchError(() => of('identityPool' as const))
    );
  }

  private isUnauthorizedGraphQLError(error: unknown): boolean {
    const entries = Array.isArray(error) ? error : [error];
    return entries.some((entry: any) => {
      const message = String(entry?.message ?? '').toLowerCase();
      const errorType = String(entry?.errorType ?? entry?.extensions?.errorType ?? '').toLowerCase();
      return (
        message.includes('unauthorized') ||
        message.includes('not authorized') ||
        errorType.includes('unauthorized')
      );
    });
  }

  private isUndefinedDocumentPathError(error: unknown): boolean {
    const entries = Array.isArray(error) ? error : [error];
    return entries.some((entry: any) => {
      const message = String(entry?.message ?? '').toLowerCase();
      const errorType = String(entry?.errorType ?? entry?.extensions?.errorType ?? '').toLowerCase();
      return (
        message.includes('documentpath') &&
        (message.includes('undefined') || errorType.includes('fieldundefined'))
      );
    });
  }

  private snippetWriteInput<T extends { documentPath?: string | null }>(
    snippet: T,
    clearDocumentPathWhenSupported = false,
  ): T | Omit<T, 'documentPath'> {
    if (snippet.documentPath?.trim()) {
      return snippet;
    }
    if (clearDocumentPathWhenSupported && this.snippetDocumentPathSupported === true) {
      return { ...snippet, documentPath: null };
    }
    const { documentPath, ...legacyInput } = snippet;
    return legacyInput;
  }

  private async listSnippetPage(
    client: any,
    limit: number,
    nextToken?: string,
  ): Promise<{ data: unknown[]; errors?: readonly unknown[]; nextToken?: string | null }> {
    const useLegacySelection = this.snippetDocumentPathSupported === false;
    let response = await client.models.Snippet.list({
      limit,
      nextToken,
      selectionSet: useLegacySelection ? this.legacySnippetSelectionSet : this.snippetSelectionSet,
    });

    if (!useLegacySelection && response.errors?.length && this.isUndefinedDocumentPathError(response.errors)) {
      this.snippetDocumentPathSupported = false;
      console.info('[Snippet] documentPath is not deployed yet; using the legacy schema.');
      response = await client.models.Snippet.list({
        limit,
        nextToken,
        selectionSet: this.legacySnippetSelectionSet,
      });
    } else if (!response.errors?.length && !useLegacySelection) {
      this.snippetDocumentPathSupported = true;
    }

    return response;
  }



  // PAGE SERVICE

  // PAGE CREATE PROMISE
  async createPage(page: Page_input): Promise<Page> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const { data: pageData, errors } = await client.models.Page.create(page);
    if (errors) throw errors;
    return pageData as unknown as Page;
  }

  // PAGE READ (single) PROMISE
  async readPage(id: string): Promise<Page> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const { data: pageData, errors } = await client.models.Page.get({ id });
    if (errors) throw errors;
    return pageData as unknown as Page;
  }

  // PAGE UPDATE PROMISE
  async updatePage(page: Page): Promise<Page> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const { data: updatedPage, errors } = await client.models.Page.update(page);
    if (errors) throw errors;
    return updatedPage as unknown as Page;
  }

  // PAGE DELETE PROMISE
  async deletePage(id: string): Promise<boolean> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const { errors } = await client.models.Page.delete({ id });
    if (errors) throw errors;
    return true;
  }

  // PAGE LIST (all) OBSERVABLE
  listPages(): Observable<Page[]> {
    return this._authMode().pipe(
      switchMap((authMode) => {
        const client = generateClient<Schema>({ authMode: authMode });
        return from(
          client.models.Page.list({ limit: 300 })
            .then(({ data, errors }) => {
              if (errors) {
                console.error('Page.list error', errors);
                return [];
              }
              return data as unknown as Page[];
            })
        );
      })
    );
  }


  // MENU SERVICE

  // NAVITEM LIST (all) OBSERVABLE
  listNavItems(): Observable<NavItem[]> {
    return this._authMode().pipe(
      switchMap((authMode) => {
        const client = generateClient<Schema>({ authMode: authMode });
        return from(
          client.models.NavItem.list({ limit: 300 })
            .then(({ data, errors }) => {
              if (errors) {
                console.error('NavItem.list error', errors);
                return [];
              }
              return data as unknown as NavItem[];
            })
        );
      })
    );
  }

  // NAVITEM CREATE PROMISE
  async createNavItem(navItem: NavItem_input): Promise<NavItem> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const { data: navItemData, errors } = await client.models.NavItem.create(navItem);
    if (errors) throw errors;
    return navItemData as unknown as NavItem;
  }

  // NAVITEM READ (single) PROMISE
  async readNavItem(id: string): Promise<NavItem> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const { data: navItemData, errors } = await client.models.NavItem.get({ id });
    if (errors) throw errors;
    return navItemData as unknown as NavItem;
  }

  // NAVITEM UPDATE PROMISE
  async updateNavItem(navItem: NavItem): Promise<NavItem> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const { data: updatedNavItem, errors } = await client.models.NavItem.update(navItem);
    if (errors) throw errors;
    return updatedNavItem as unknown as NavItem;
  }

  // NAVITEM DELETE PROMISE
  async deleteNavItem(id: string): Promise<boolean> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const { errors } = await client.models.NavItem.delete({ id });
    if (errors) throw errors;
    return true;
  }


  // Members Service

  private readonly memberSelectionSet = [
    'id',
    'license_number',
    'email',
    'gender',
    'firstname',
    'lastname',
    'birthdate',
    'city',
    'phone_one',
    'orga_license_name',
    'is_sympathisant',
    'license_status',
    'license_taken_at',
    'register_date',
    'accept_mailing',
    'membership_date',
    'person_id',
    'memberStatus',
    'lifecycleStatus',
    'lifecycleChangedAt',
    'lifecycleChangedBy',
    'lifecycleReason',
    'iv',
    'iv_code',
    'createdAt',
    'updatedAt',
  ] as const;

  private normalizeMemberEmail<T extends { email?: string | null }>(member: T): T {
    if (!member || typeof member.email !== 'string') {
      return member;
    }
    return {
      ...member,
      email: member.email.trim().toLowerCase(),
    };
  }

  // MEMBER CREATE PROMISE
  async createMember(member: Member_input): Promise<Member> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const normalizedMember = this.normalizeMemberEmail(member);
    const { data, errors } = await client.models.Member.create(normalizedMember, {
      selectionSet: this.memberSelectionSet,
    });
    if (errors) throw errors;
    return data as unknown as Member;
  }

  // MEMBER READ (single) PROMISE
  async readMember(id: string): Promise<Member | null> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const { data, errors } = await client.models.Member.get({ id }, {
      selectionSet: this.memberSelectionSet,
    });
    if (errors) throw errors;
    return data as unknown as Member;
  }

  // MEMBER UPDATE PROMISE
  async updateMember(member: Member): Promise<Member> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const normalizedMember = this.normalizeMemberEmail(member);
    const { data, errors } = await client.models.Member.update(normalizedMember, {
      selectionSet: this.memberSelectionSet,
    });
    if (errors) throw errors;
    return data as unknown as Member;
  }

  // MEMBER DELETE
  async deleteMember(id: string): Promise<boolean> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const { errors } = await client.models.Member.delete({ id });
    if (errors) throw errors;
    return true;
  }

  // MEMBER LIST (all) OBSERVABLE
  listMembers(): Observable<Member[]> {
    return this._authMode().pipe(
      switchMap((authMode) => {
        const client = generateClient<Schema>({ authMode: authMode });
        return from((async () => {
          const members: Member[] = [];
          let nextToken: string | null | undefined;

          do {
            const page = await client.models.Member.list({
              limit: 300,
              nextToken: nextToken || undefined,
              selectionSet: this.memberSelectionSet,
            });
            if (page.errors) {
              console.error('Member.list error', page.errors);
              throw page.errors;
            }
            members.push(...(page.data as unknown as Member[]));
            nextToken = page.nextToken;
          } while (nextToken);

          return members;
        })());
      })
    )
  }

  // MAILING LIST SERVICE

  async createMailingList(mailingList: MailingListInput): Promise<MailingList> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { data, errors } = await client.models.MailingList.create(mailingList);
    if (errors) throw errors;
    return data as unknown as MailingList;
  }

  async readMailingList(id: string): Promise<MailingList | null> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { data, errors } = await client.models.MailingList.get({ id });
    if (errors) throw errors;
    return data as unknown as MailingList | null;
  }

  async updateMailingList(mailingList: MailingList): Promise<MailingList> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { data, errors } = await client.models.MailingList.update(mailingList);
    if (errors) throw errors;
    return data as unknown as MailingList;
  }

  async deleteMailingList(id: string): Promise<boolean> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { errors } = await client.models.MailingList.delete({ id });
    if (errors) throw errors;
    return true;
  }

  listMailingLists(): Observable<MailingList[]> {
    return this._authMode().pipe(
      switchMap((authMode) => {
        const client = generateClient<Schema>({ authMode });
        return from(
          client.models.MailingList.list({ limit: 300 })
            .then(({ data, errors }) => {
              if (errors) throw errors;
              return (data as unknown as MailingList[])
                .sort((left, right) => left.title.localeCompare(right.title, 'fr', { sensitivity: 'base' }));
            })
        );
      })
    );
  }

  // MEMBER SEARCH BY LICENSE NUMBER
  async searchMemberByLicense(license_number: string): Promise<Member | null> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const { data, errors } = await client.models.Member.list({
      filter: { license_number: { eq: license_number } },
      limit: 300
    });
    if (errors) {
      console.error(errors);
      return null;
    }
    return data[0] as unknown as Member;   // array of only one element, hopefully !!!
  }

  // MEMBER SEARCH BY EMAIL
  async searchMemberByEmail(email: string): Promise<Member | null> {
    const normalizedEmail = email.trim().toLowerCase();
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    
    let nextToken: string | null | undefined = undefined;
    do {
      let page: any;
      try {
        page = await client.models.Member.list({
          filter: { email: { eq: normalizedEmail } },
          limit: 300,
          nextToken: nextToken || undefined,
        } as any);
      } catch (error) {
        throw this.createMemberLookupError('MemberSearchByEmailQueryFailed', authMode, 'filtered', error);
      }

      if (page.errors) {
        console.error(page.errors);
        throw this.createMemberLookupError('MemberSearchByEmailQueryFailed', authMode, 'filtered', page.errors);
      }

      if (Array.isArray(page.data) && page.data.length > 0) {
        return page.data[0] as unknown as Member;
      }

      nextToken = page.nextToken;
    } while (nextToken);

    // Fallback pour données héritage non-normalisées : recherche case-insensitive
    nextToken = undefined;
    do {
      let page: any;
      try {
        page = await client.models.Member.list({
          limit: 300,
          nextToken: nextToken || undefined,
        } as any);
      } catch (error) {
        throw this.createMemberLookupError('MemberSearchByEmailFallbackFailed', authMode, 'case-insensitive-fallback', error);
      }

      if (page.errors) {
        console.error(page.errors);
        throw this.createMemberLookupError('MemberSearchByEmailFallbackFailed', authMode, 'case-insensitive-fallback', page.errors);
      }

      const member = ((page.data as unknown as Member[]) || []).find((m) =>
        String(m?.email || '').trim().toLowerCase() === normalizedEmail
      );

      if (member) {
        console.warn('[DB] Member found via case-insensitive fallback', { 
          storedEmail: member.email, 
          searchedEmail: normalizedEmail 
        });
        return member;
      }

      nextToken = page.nextToken;
    } while (nextToken);

    return null;
  }

  private createMemberLookupError(
    name: string,
    authMode: 'userPool' | 'identityPool',
    phase: string,
    cause: unknown,
  ): Error {
    const error: any = new Error(name);
    error.name = name;
    error.details = {
      operation: 'Member.list',
      phase,
      authMode,
      category: classifyMemberLookupError(cause),
      errors: sanitizeGraphqlErrors(cause),
    };
    return error;
  }


  // ASSISTANCE REQUESTS SERVICE

  // CREATE
  async createAssistanceRequest(input: AssistanceRequestInput): Promise<AssistanceRequest> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { data, errors } = await client.models.AssistanceRequest.create(input);
    if (errors) throw errors;
    return data as unknown as AssistanceRequest;
  }

  // READ (single)
  async readAssistanceRequest(id: string): Promise<AssistanceRequest> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { data, errors } = await client.models.AssistanceRequest.get({ id });
    if (errors) throw errors;
    return data as unknown as AssistanceRequest;
  }

  // UPDATE
  async updateAssistanceRequest(request: AssistanceRequest): Promise<AssistanceRequest> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { data, errors } = await client.models.AssistanceRequest.update(request);
    if (errors) throw errors;
    return data as unknown as AssistanceRequest;
  }

  // DELETE
  async deleteAssistanceRequest(id: string): Promise<boolean> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { errors } = await client.models.AssistanceRequest.delete({ id });
    if (errors) throw errors;
    return true;
  }

  // LIST (all)
  listAssistanceRequests(): Observable<AssistanceRequest[]> {
    return this._authMode().pipe(
      switchMap((authMode) => {
        // Assistance list is restricted to authenticated groups; skip guest mode.
        if (authMode === 'identityPool') {
          return of([] as AssistanceRequest[]);
        }

        const client = generateClient<Schema>({ authMode });
        return from(
          client.models.AssistanceRequest.list({ limit: 300 })
            .then(({ data, errors }) => {
              if (errors) {
                console.error('AssistanceRequest.list error', errors);
                return [];
              }
              return data as unknown as AssistanceRequest[];
            })
        );
      })
    );
  }

  // VISIT TRACKING SERVICE

  private readonly visitDiagnosticsSupported =
    Object.prototype.hasOwnProperty.call(outputs.data.model_introspection.models.VisitSession.fields, 'observedPageViews')
    && Object.prototype.hasOwnProperty.call(outputs.data.model_introspection.models.VisitSession.fields, 'entryPage');

  async createVisitSession(input: {
    sessionId: string;
    date: string;
    yearMonth: string;
    firstSeenAt: string;
    lastSeenAt: string;
    pageViewCount: number;
    observedPageViews?: number;
    entryPage?: string;
    authenticated: boolean;
    groupName?: string;
    section: string;
    ttl: number;
  }): Promise<void> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { observedPageViews, entryPage, ...legacyInput } = input;
    const { errors } = await client.models.VisitSession.create(this.visitDiagnosticsSupported
      ? input : legacyInput);
    if (errors) throw errors;
  }

  async readVisitSession(sessionId: string): Promise<{
    sessionId: string;
    date: string;
    yearMonth: string;
    firstSeenAt: string;
    lastSeenAt: string;
    pageViewCount: number;
    observedPageViews?: number | null;
    entryPage?: string | null;
    authenticated: boolean;
    groupName?: string | null;
    section: string;
    ttl?: number | null;
  } | null> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { data, errors } = await client.models.VisitSession.get({ sessionId });
    if (errors) throw errors;
    return (data as unknown as {
      sessionId: string;
      date: string;
      yearMonth: string;
      firstSeenAt: string;
      lastSeenAt: string;
      pageViewCount: number;
      observedPageViews?: number | null;
      entryPage?: string | null;
      authenticated: boolean;
      groupName?: string | null;
      section: string;
      ttl?: number | null;
    }) || null;
  }

  async updateVisitSession(input: {
    sessionId: string;
    lastSeenAt: string;
    pageViewCount: number;
    observedPageViews?: number;
    authenticated: boolean;
    groupName?: string;
    section?: string;
    ttl: number;
  }): Promise<void> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { observedPageViews, ...legacyInput } = input;
    const { errors } = await client.models.VisitSession.update(this.visitDiagnosticsSupported
      ? input : legacyInput);
    if (errors) throw errors;
  }

  listVisitSessions(): Observable<{
    sessionId: string;
    date: string;
    yearMonth: string;
    authenticated: boolean;
    groupName?: string | null;
    section: string;
    observedPageViews?: number | null;
    entryPage?: string | null;
  }[]> {
    return this._authMode().pipe(
      switchMap((authMode) => {
        const listWithAuthMode = async (listAuthMode: 'userPool' | 'identityPool') => {
          const client = generateClient<Schema>({ authMode: listAuthMode });
          const sessions: {
            sessionId: string;
            date: string;
            yearMonth: string;
            authenticated: boolean;
            groupName?: string | null;
            section: string;
            observedPageViews?: number | null;
            entryPage?: string | null;
          }[] = [];
          let nextToken: string | null | undefined;

          do {
            const page = await client.models.VisitSession.list({
              limit: 1000,
              nextToken: nextToken || undefined,
              selectionSet: this.visitDiagnosticsSupported
                ? ['sessionId', 'date', 'authenticated', 'groupName', 'observedPageViews', 'entryPage']
                : ['sessionId', 'date', 'authenticated', 'groupName'],
            });
            if (page.errors?.length) {
              if (this.isUnauthorizedGraphQLError(page.errors)) throw page.errors;
              console.warn('[VisitSession] partial data errors:', page.errors.map(error => ({
                message: error.message,
                path: error.path,
              })));
            }
            const validSessions = ((page.data as unknown as {
              sessionId?: string | null;
              date?: string | null;
              authenticated?: boolean | null;
              groupName?: string | null;
              observedPageViews?: number | null;
              entryPage?: string | null;
            }[] | null) ?? [])
              .filter((session): session is {
                sessionId: string;
                date: string;
                authenticated: boolean;
                groupName?: string | null;
                observedPageViews?: number | null;
                entryPage?: string | null;
              } => Boolean(session?.sessionId && session?.date && typeof session.authenticated === 'boolean'))
              .map(session => ({
                ...session,
                yearMonth: session.date.slice(0, 7),
                section: '',
              }));
            sessions.push(...validSessions);
            nextToken = page.nextToken;
          } while (nextToken);

          return sessions;
        };

        return from(
          listWithAuthMode(authMode).catch(error => {
            if (authMode === 'userPool' && this.isUnauthorizedGraphQLError(error)) {
              console.info('[VisitSession] userPool read unauthorized; retrying with identityPool.');
              return listWithAuthMode('identityPool');
            }
            throw error;
          })
        );
      })
    );
  }

  async createVisitDailyStat(input: {
    date: string;
    section: string;
    yearMonth: string;
    totalSessions: number;
    authenticatedSessions: number;
    anonymousSessions: number;
    pageViews: number;
  }): Promise<void> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { errors } = await client.models.VisitDailyStat.create(input);
    if (errors) throw errors;
  }

  async readVisitDailyStat(date: string, section: string): Promise<{
    date: string;
    section: string;
    yearMonth: string;
    totalSessions: number;
    authenticatedSessions: number;
    anonymousSessions: number;
    pageViews: number;
  } | null> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { data, errors } = await client.models.VisitDailyStat.get({ date, section });
    if (errors) throw errors;
    return (data as unknown as {
      date: string;
      section: string;
      yearMonth: string;
      totalSessions: number;
      authenticatedSessions: number;
      anonymousSessions: number;
      pageViews: number;
    }) || null;
  }

  async updateVisitDailyStat(input: {
    date: string;
    section: string;
    totalSessions: number;
    authenticatedSessions: number;
    anonymousSessions: number;
    pageViews: number;
  }): Promise<void> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { errors } = await client.models.VisitDailyStat.update(input);
    if (errors) throw errors;
  }

  listVisitDailyStats(): Observable<{
    date: string;
    section: string;
    yearMonth: string;
    totalSessions: number;
    authenticatedSessions: number;
    anonymousSessions: number;
    pageViews: number;
  }[]> {
    return this._authMode().pipe(
      switchMap((authMode) => {
        const listWithAuthMode = async (listAuthMode: 'userPool' | 'identityPool') => {
          const client = generateClient<Schema>({ authMode: listAuthMode });
          const stats: {
                date: string;
                section: string;
                yearMonth: string;
                totalSessions: number;
                authenticatedSessions: number;
                anonymousSessions: number;
                pageViews: number;
          }[] = [];
          let nextToken: string | null | undefined;

          do {
            const page = await client.models.VisitDailyStat.list({
              limit: 1000,
              nextToken: nextToken || undefined,
              selectionSet: ['date', 'totalSessions', 'authenticatedSessions', 'anonymousSessions'],
            });
            if (page.errors?.length) {
              if (this.isUnauthorizedGraphQLError(page.errors)) throw page.errors;
              console.warn('[VisitDailyStat] partial data errors:', page.errors.map(error => ({
                message: error.message,
                path: error.path,
              })));
            }
            const validStats = ((page.data as unknown as {
              date?: string | null;
              totalSessions?: number | null;
              authenticatedSessions?: number | null;
              anonymousSessions?: number | null;
            }[] | null) ?? [])
              .filter((stat): stat is {
                date: string;
                totalSessions: number;
                authenticatedSessions: number;
                anonymousSessions: number;
              } => Boolean(
                stat?.date
                && typeof stat.totalSessions === 'number'
                && typeof stat.authenticatedSessions === 'number'
                && typeof stat.anonymousSessions === 'number'
              ))
              .map(stat => ({
                ...stat,
                section: '',
                yearMonth: stat.date.slice(0, 7),
                pageViews: 0,
              }));
            stats.push(...validStats);
            nextToken = page.nextToken;
          } while (nextToken);

          return stats;
        };

        return from(
          listWithAuthMode(authMode).catch(error => {
            if (authMode === 'userPool' && this.isUnauthorizedGraphQLError(error)) {
              console.info('[VisitDailyStat] userPool read unauthorized; retrying with identityPool.');
              return listWithAuthMode('identityPool');
            }
            throw error;
          })
        );
      })
    );
  }

  // SNIPPETS SERVICE

  // SNIPPET CREATE PROMISE
  async createSnippet(snippet: Snippet_input): Promise<Snippet> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const input = this.snippetWriteInput(snippet);
    const { data, errors } = await client.models.Snippet.create(input as Snippet_input, {
      selectionSet: this.legacySnippetSelectionSet,
    });
    if (errors) throw errors;
    return {
      ...(data as unknown as Snippet),
      ...(snippet.documentPath?.trim() ? { documentPath: snippet.documentPath } : {}),
    };
  }

  // SNIPPET READ (single) PROMISE
  async readSnippet(id: string): Promise<Snippet> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const useLegacySelection = this.snippetDocumentPathSupported === false;
    let response = await client.models.Snippet.get(
      { id },
      { selectionSet: useLegacySelection ? this.legacySnippetSelectionSet : this.snippetSelectionSet },
    );
    if (!useLegacySelection && response.errors?.length && this.isUndefinedDocumentPathError(response.errors)) {
      this.snippetDocumentPathSupported = false;
      console.info('[Snippet] documentPath is not deployed yet; using the legacy schema.');
      response = await client.models.Snippet.get(
        { id },
        { selectionSet: this.legacySnippetSelectionSet },
      );
    } else if (!response.errors?.length && !useLegacySelection) {
      this.snippetDocumentPathSupported = true;
    }
    const { data, errors } = response;
    if (errors) throw errors;
    return data as unknown as Snippet;
  }

  // SNIPPET UPDATE PROMISE
  async updateSnippet(snippet: Snippet): Promise<Snippet> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const input = this.snippetWriteInput(snippet, true);
    const { data, errors } = await client.models.Snippet.update(input as Snippet, {
      selectionSet: this.legacySnippetSelectionSet,
    });
    if (errors) throw errors;
    return {
      ...(data as unknown as Snippet),
      ...(snippet.documentPath?.trim() ? { documentPath: snippet.documentPath } : {}),
    };
  }

  // SNIPPET DELETE PROMISE
  async deleteSnippet(id: string): Promise<boolean> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const { errors } = await client.models.Snippet.delete(
      { id },
      { selectionSet: this.legacySnippetSelectionSet },
    );
    if (errors) throw errors;
    return true;
  }

  // SNIPPET LIST (all) OBSERVABLE
  listSnippets(): Observable<Snippet[]> {
    return this._authMode().pipe(
      switchMap((authMode) => {
        const client = generateClient<Schema>({ authMode: authMode });
        return from(
          this.listSnippetPage(client, 300)
            .then(({ data, errors }) => {
              if (errors) {
                console.error('Snippet.list error', errors);
                return [];
              }
              return data as unknown as Snippet[];
            })
        );
      })
    );
  }

  async listAllSnippetsStrict(): Promise<Snippet[]> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const snippets: Snippet[] = [];
    let nextToken: string | null | undefined;

    do {
      const page = await this.listSnippetPage(client, 300, nextToken || undefined);
      if (page.errors?.length) throw page.errors;
      snippets.push(...((page.data ?? []) as unknown as Snippet[]));
      nextToken = page.nextToken;
    } while (nextToken);

    return snippets;
  }


 // STRIPE PRODUCT SERVICE

  // CREATE

  async createStripeProduct(product: StripeProductInput): Promise<StripeProduct> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const input = this.sanitizeSaleItemInput(product as any);
    const { data, errors } = await client.models.SaleItem.create(input as any);
    if (errors) throw errors;
    return data as unknown as StripeProduct;
  }

  // READ (single)

  async readStripeProduct(id: string): Promise<StripeProduct> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { data, errors } = await client.models.SaleItem.get({ id });
    if (errors) throw errors;
    return data as unknown as StripeProduct;
  }

  // UPDATE

  async updateStripeProduct(product: StripeProduct & { id: string }): Promise<StripeProduct> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const input = this.sanitizeSaleItemInput(product as any);
    const { data, errors } = await client.models.SaleItem.update(input as any);
    if (errors) throw errors;
    return data as unknown as StripeProduct;
  }

  // DELETE

  async deleteStripeProduct(id: string): Promise<boolean> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { errors } = await client.models.SaleItem.delete({ id });
    if (errors) throw errors;
    return true;
  }

  // LIST (active + stripeEnabled)
  listStripeProducts(): Observable<StripeProduct[]> {
    return this._authMode().pipe(
      switchMap((authMode) => {
        const client = generateClient<Schema>({ authMode });
        return from(client.models.SaleItem.list({ limit: 300 })).pipe(
          map(({ data, errors }) => {
            if (errors) {
              console.error('SaleItem.list (stripe) error', errors);
              return [];
            }
            return (data as unknown as StripeProduct[]).filter((p: any) => p.stripeEnabled && p.active);
          })
        );
      })
    );
  }


  // STRIPE TRANSACTION SERVICE

  private async listAllStripeTransactions(context: string): Promise<any[]> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    return collectStripeTransactionPages(
      async (nextToken) => client.models.StripeTransaction.list({
        limit: 300,
        nextToken,
      }) as any,
      (errors) => console.error(`StripeTransaction.list (${context}) partial errors`, errors),
    );
  }

  async listUnprocessedStripeTransactions(): Promise<any[]> {
    const transactions = await this.listAllStripeTransactions('unprocessed');
    // Filtrer les items null (violation de champ requis côté AppSync sur des
    // enregistrements corrompus) avant tout accès aux propriétés.
    return transactions.filter((t: any) => t.status === 'completed' && !t.processed);
  }

  async listUnpayoutedStripeTransactions(): Promise<any[]> {
    const transactions = await this.listAllStripeTransactions('unpayouted');
    return transactions.filter((t: any) => t.status === 'completed' && !t.payoutId);
  }

  async listAbandonedStripeTransactions(): Promise<any[]> {
    const transactions = await this.listAllStripeTransactions('abandoned');
    return transactions.filter((t: any) => ['abandoned', 'canceled', 'incomplete', 'expired'].includes(t.status));
  }

  async markStripeTransactionProcessed(id: string): Promise<void> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { errors } = await client.models.StripeTransaction.update({ id, processed: true } as any);
    if (errors && errors.length > 0) {
      if (this.isUnauthorizedGraphQLError(errors)) {
        // Expected in member online flow: member role has read-only on StripeTransaction.
        console.info('[Stripe] markStripeTransactionProcessed ignored (unauthorized for current role).');
        return;
      }
      throw errors;
    }
  }

  async listProcessedUnpayoutedStripeTransactions(): Promise<any[]> {
    const transactions = await this.listAllStripeTransactions('processed/unpayouted');
    return transactions.filter((t: any) => t.processed === true && !t.payoutId);
  }

  async updateStripeTransactionPayout(id: string, payoutId: string, reconciledAt: string): Promise<void> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { errors } = await client.models.StripeTransaction.update({ id, payoutId, reconciledAt } as any);
    if (errors) throw errors;
  }

  async resetStripeTransactionPayout(id: string): Promise<void> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { errors } = await client.models.StripeTransaction.update({ id, payoutId: null, reconciledAt: null } as any);
    if (errors) throw errors;
  }

  async listStripeTransactionsByPayoutId(payoutId: string): Promise<any[]> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { data, errors } = await client.models.StripeTransaction.list({ limit: 300 });
    if (errors?.length) console.error('StripeTransaction.list (by payoutId) partial errors', errors);
    return ((data as any[] | null) ?? []).filter(Boolean).filter((t: any) => t.payoutId === payoutId);
  }





  // PRODUCTS SERVICE

  // PRODUCT  CREATE PROMISE
  async createProduct(product: Product_input): Promise<Product> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const input = this.sanitizeSaleItemInput(product as any);
    const { data, errors } = await client.models.SaleItem.create(input as any);
    if (errors) throw errors;
    return data as unknown as Product;
  }

  // PRODUCT  READ (single) PROMISE
  async readProduct(id: string): Promise<Product> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const { data, errors } = await client.models.SaleItem.get({ id });
    if (errors) throw errors;
    return data as unknown as Product;
  }

  // PRODUCT UPDATE PROMISE
  async updateProduct(product: Product): Promise<Product> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const input = this.sanitizeSaleItemInput(product as any);
    const { data, errors } = await client.models.SaleItem.update(input as any);
    if (errors) throw errors;
    return data as unknown as Product;
  }

  // PRODUCT DELETE PROMISE (userPool authMode only)
  async deleteProduct(id: string): Promise<boolean> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const { errors } = await client.models.SaleItem.delete({ id });
    if (errors) throw errors;
    return true;
  }

  // PRODUCT LIST (all) OBSERVABLE
  listProducts(): Observable<Product[]> {
    return this._authMode().pipe(
      switchMap((authMode) => {
        const client = generateClient<Schema>({ authMode: authMode });
        return from(
          client.models.SaleItem.list({ limit: 300 })
            .then(({ data, errors }) => {
              if (errors) {
                console.error('Product.list error', errors);
                return [];
              }
              return data as unknown as Product[];
            })
        );
      })
    );
  }


  // GAME SERVICE

  create_custom_key(season: string, trn_id: number): string {
    return season + '_' + trn_id;
  }

  private normalizeGameFeeRate(value: unknown): FEE_RATE {
    return value === FEE_RATE.HOLIDAYS ? FEE_RATE.HOLIDAYS : FEE_RATE.STANDARD;
  }

  // CREATE PROMISE   ! validated
  async createGame(game: Game): Promise<Game> {
    const game_id = this.create_custom_key(game.season, game.tournament!.id);

    let game_input: Game_input = {
      gameId: game_id,
      season: game.season,
      member_trn_price: game.member_trn_price,
      non_member_trn_price: game.non_member_trn_price,
      fees_doubled: game.fees_doubled,
      fee_rate: game.fee_rate,
      alphabetic_sort: game.alphabetic_sort,
      tournament: game.tournament,
      gamers: JSON.stringify(game.gamers.map(player => ({ ...player, photo_url$: null })))
    };
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const { data: game_output_raw, errors } = await client.models.Game.create(game_input);
    if (errors) throw errors;
    if (!game_output_raw) throw new Error('Game creation failed: game_output is null');
    return this.decodeSharedGame(game_output_raw);
  }

  async readGame(season: string, trn_id: number): Promise<Game | null> {
    let game_id = this.create_custom_key(season, trn_id);
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const { data: game_output_raw, errors } = await client.models.Game.get({ gameId: game_id });
    if (errors) throw errors;
    return game_output_raw ? this.decodeSharedGame(game_output_raw) : null;
  }

  async updateGame(game: Game): Promise<Game> {
    const game_id = this.create_custom_key(game.season, game.tournament!.id);
    let game_input: Omit<Game_input, 'gamers'> = {
      gameId: game_id,
      season: game.season,
      fee_rate: game.fee_rate,
      member_trn_price: game.member_trn_price,
      non_member_trn_price: game.non_member_trn_price,
      fees_doubled: game.fees_doubled,
      alphabetic_sort: game.alphabetic_sort,
      tournament: game.tournament,
    };
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const { data: game_output_raw, errors } = await client.models.Game.update(game_input);
    if (errors) throw errors;
    if (!game_output_raw) throw new Error('Game update failed: game_output is null');
    return this.decodeSharedGame(game_output_raw);
  }

  async deleteGame(season: string, trn_id: number): Promise<boolean> {
    let game_id = this.create_custom_key(season, trn_id);
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const { errors } = await client.models.Game.delete({ gameId: game_id });
    if (errors) throw errors;
    return true;
  }

  private decodeSharedGame(data: Schema['Game']['type']): Game {
    return {
      ...data,
      tournament: data.tournament ?? null,
      gamers: decodeGamePlayers(data.gamers),
      fee_rate: this.normalizeGameFeeRate(data.fee_rate),
      rosterSource: data.rosterSource === 'ffb' || data.rosterSource === 'manual'
        ? data.rosterSource : undefined,
    };
  }

  async initializeGamePlayers(game: Game): Promise<Game> {
    const existing = await this.readGame(game.season, game.tournament!.id);
    if (existing) return existing;
    try {
      return await this.createGame({ ...game, gamers: game.gamers.map(player => ({ ...player, photo_url$: null })) });
    } catch (error) {
      const winner = await this.readGame(game.season, game.tournament!.id);
      if (!winner) throw error;
      console.info('[FeesCollector] Tournament list initialized by another post.');
      return winner;
    }
  }

  async mutateGamePlayers(gameId: string, action: GamePlayersAction, expectedRoster?: string): Promise<Game> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { data, errors } = await client.mutations.mutateGamePlayers({
      gameId, action: JSON.stringify(action), expectedRoster,
    });
    if (errors?.length) throw new Error(errors.map(error => error.message).join('\n'));
    if (!data) throw new Error('Tournament player update returned no data');
    return this.decodeSharedGame(data);
  }

  private async callGameCardAdvance(input: object): Promise<unknown> {
    const client = generateClient<Schema>({ authMode: 'userPool' });
    const { data, errors } = await client.mutations.gameCardAdvance({ input: JSON.stringify(input) });
    if (errors?.length) throw new Error(errors.map(error => error.message).join('\n'));
    if (data == null) throw new Error('Réponse de l’avance indisponible.');
    return typeof data === 'string' ? JSON.parse(data) : data;
  }

  async previousGameCardAdvances(gameId: string, memberIds: string[]): Promise<PreviousGameCardAdvance[]> {
    const result = await this.callGameCardAdvance({ action: 'previous', gameId, memberIds });
    if (!Array.isArray(result) || !result.every(item => item && typeof item.memberId === 'string'
      && typeof item.operationId === 'string')) {
      throw new Error('Réponse des avances précédentes invalide.');
    }
    return result;
  }

  async createGameCardAdvance(request: GameCardAdvanceRequest): Promise<GameCardAdvanceResult> {
    const result = await this.callGameCardAdvance({ action: 'create', ...request });
    if (!result || typeof result !== 'object'
      || !('bookEntryId' in result) || typeof result.bookEntryId !== 'string'
      || !('playBookId' in result) || typeof result.playBookId !== 'string'
      || !('replayed' in result) || typeof result.replayed !== 'boolean') {
      throw new Error('Réponse de l’avance invalide.');
    }
    return { bookEntryId: result.bookEntryId, playBookId: result.playBookId, replayed: result.replayed };
  }

  observeGamePlayers(gameId: string): Observable<Game> {
    return this._authMode().pipe(switchMap(authMode => new Observable<Game>(observer => {
      const client = generateClient<Schema>({ authMode });
      const subscription = client.subscriptions.onGamePlayersChanged({ gameId }).subscribe({
        next: data => {
          try {
            if (data) observer.next(this.decodeSharedGame(data));
          } catch (error) {
            observer.error(error);
          }
        },
        error: error => observer.error(error),
      });
      return () => subscription.unsubscribe();
    })));
  }

  async upsertGameCheckIn(checkIn: Omit<GameCheckIn, 'updatedAt'>, expectedVersion?: string | null, lockToken?: string): Promise<GameCheckIn> {
    if (expectedVersion !== undefined) {
      const saved = await this.mutateGamePlayers(checkIn.gameId, {
        type: 'check-in', license: checkIn.license, mode: checkIn.mode, source: checkIn.source, expectedVersion,
        ...(lockToken ? { lockToken } : {}),
      });
      const player = saved.gamers.find(candidate => candidate.license === checkIn.license);
      if (!player?.check_in_updated_at || !player.check_in_source || !player.check_in_updated_by) {
        throw new Error('Tournament check-in returned no version or author');
      }
      return { ...checkIn, source: player.check_in_source, updatedBy: player.check_in_updated_by,
        updatedAt: player.check_in_updated_at };
    }
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const model = client.models.GameCheckIn;
    const key = { gameId: checkIn.gameId, license: checkIn.license };
    const { data: existing, errors: readErrors } = await model.get(key);
    if (readErrors) throw readErrors;

    const write = existing
      ? model.update(checkIn)
      : model.create(checkIn);
    let { data, errors } = await write;

    if (errors && !existing) {
      const retry = await model.update(checkIn);
      data = retry.data;
      errors = retry.errors;
    }
    if (errors) throw errors;
    if (!data) throw new Error('GameCheckIn upsert returned no data');
    return data as unknown as GameCheckIn;
  }

  async listGameCheckIns(gameId: string): Promise<GameCheckIn[]> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const checkIns: GameCheckIn[] = [];
    let nextToken: string | null | undefined;
    do {
      const page = await client.models.GameCheckIn.gameCheckInsByGame(
        { gameId },
        { limit: 300, nextToken: nextToken || undefined },
      );
      if (page.errors?.length) throw page.errors;
      checkIns.push(...(page.data as unknown as GameCheckIn[]));
      nextToken = page.nextToken;
    } while (nextToken);
    return checkIns;
  }

  async readGameCheckIn(gameId: string, license: string): Promise<GameCheckIn | null> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { data, errors } = await client.models.GameCheckIn.get({ gameId, license });
    if (errors) throw errors;
    return data as unknown as GameCheckIn | null;
  }

  observeGameCheckIns(gameId: string): Observable<GameCheckIn[]> {
    return this._authMode().pipe(
      switchMap((authMode) => {
        const client = generateClient<Schema>({ authMode });
        const filter = { gameId: { eq: gameId } };
        return merge(
          client.models.GameCheckIn.onCreate({ filter }),
          client.models.GameCheckIn.onUpdate({ filter }),
        ).pipe(
          map((checkIn) => [checkIn as unknown as GameCheckIn]),
        );
      }),
    );
  }

  async deleteGameCheckIns(gameId: string): Promise<void> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const checkIns = await this.listGameCheckIns(gameId);
    await Promise.all(checkIns.map(async ({ license }) => {
      const { errors } = await client.models.GameCheckIn.delete({ gameId, license });
      if (errors) throw errors;
    }));
  }

  async initializeGameFeeConfiguration(
    configuration: Omit<GameFeeConfiguration, 'updatedAt'>,
  ): Promise<GameFeeConfiguration> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const model = client.models.GameFeeConfiguration;
    const { data: existing, errors: readErrors } = await model.get({ gameId: configuration.gameId });
    if (readErrors) throw readErrors;
    if (existing) return existing as unknown as GameFeeConfiguration;

    const { data, errors } = await model.create(configuration);
    if (data && !errors) return data as unknown as GameFeeConfiguration;

    const { data: winner, errors: retryErrors } = await model.get({ gameId: configuration.gameId });
    if (retryErrors) throw retryErrors;
    if (winner) return winner as unknown as GameFeeConfiguration;
    throw errors ?? new Error('Unable to initialize GameFeeConfiguration');
  }

  async updateGameFeeConfiguration(
    configuration: Pick<GameFeeConfiguration, 'gameId' | 'updatedBy'>
      & Partial<Omit<GameFeeConfiguration, 'gameId' | 'updatedBy' | 'updatedAt'>>,
  ): Promise<GameFeeConfiguration> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { data, errors } = await client.models.GameFeeConfiguration.update(configuration);
    if (errors) throw errors;
    if (!data) throw new Error('GameFeeConfiguration update returned no data');
    return data as unknown as GameFeeConfiguration;
  }

  async readGameFeeConfiguration(gameId: string): Promise<GameFeeConfiguration | null> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { data, errors } = await client.models.GameFeeConfiguration.get({ gameId });
    if (errors) throw errors;
    return data as unknown as GameFeeConfiguration | null;
  }

  observeGameFeeConfiguration(gameId: string): Observable<GameFeeConfiguration[]> {
    return this._authMode().pipe(
      switchMap((authMode) => {
        const client = generateClient<Schema>({ authMode });
        return client.models.GameFeeConfiguration.observeQuery({
          filter: { gameId: { eq: gameId } },
        }).pipe(
          map(({ items }) => items as unknown as GameFeeConfiguration[]),
        );
      }),
    );
  }

  async deleteGameFeeConfiguration(gameId: string): Promise<void> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { errors } = await client.models.GameFeeConfiguration.delete({ gameId });
    if (errors) throw errors;
  }

  async readGameSettlement(gameId: string): Promise<GameSettlement | null> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { data, errors } = await client.models.GameSettlement.get({ gameId });
    if (errors) throw errors;
    return data as unknown as GameSettlement | null;
  }

  async readGameSettlementStatus(gameId: string): Promise<string | null> {
    return (await this.readGameSettlement(gameId))?.status ?? null;
  }

  async acquireGameSettlement(
    gameId: string,
    context: GameSettlementContext,
  ): Promise<GameSettlementAcquisition> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const resumeExisting = async (existing: GameSettlement): Promise<GameSettlementAcquisition> => {
      if (existing.status !== 'closing') {
        return { outcome: existing.status, settlement: existing };
      }

      if (!canResumeGameSettlement(existing, context)) {
        return { outcome: 'closing', settlement: existing };
      }

      const heartbeatAt = new Date().toISOString();
      const { data, errors } = await client.models.GameSettlement.update({
        gameId,
        lockedBy: context.lockedBy,
        tabId: context.tabId,
        clientBuild: context.clientBuild,
        heartbeatAt,
        error: null,
        errorPhase: null,
        errorAt: null,
        errorDetails: null,
      });
      if (errors) throw errors;
      return {
        outcome: 'resumed',
        settlement: data as unknown as GameSettlement,
      };
    };

    const { data: existing, errors: readErrors } = await client.models.GameSettlement.get({ gameId });
    if (readErrors) throw readErrors;
    if (existing) return resumeExisting(existing as unknown as GameSettlement);

    const now = new Date().toISOString();
    const { data, errors } = await client.models.GameSettlement.create({
      gameId,
      status: 'closing',
      lockedBy: context.lockedBy,
      phase: 'locked',
      resumeToken: context.resumeToken,
      tabId: context.tabId,
      clientBuild: context.clientBuild,
      startedAt: now,
      heartbeatAt: now,
      totalCardPayers: context.totalCardPayers,
      processedCardPayers: 0,
      processedLicenses: [],
    });
    if (data && !errors) {
      return {
        outcome: 'acquired',
        settlement: data as unknown as GameSettlement,
      };
    }

    const { data: winner, errors: retryErrors } = await client.models.GameSettlement.get({ gameId });
    if (retryErrors) throw retryErrors;
    if (winner) return resumeExisting(winner as unknown as GameSettlement);
    throw errors ?? new Error('Unable to acquire GameSettlement lock');
  }

  async updateGameSettlementProgress(
    gameId: string,
    progress: {
      phase?: GameSettlementPhase;
      processedCardPayers?: number;
      processedLicenses?: string[];
      activeLicense?: string | null;
      activeStampCountBefore?: number | null;
      activeStampsRequired?: number | null;
    },
  ): Promise<GameSettlement> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { data, errors } = await client.models.GameSettlement.update({
      gameId,
      ...progress,
      heartbeatAt: new Date().toISOString(),
      error: null,
      errorPhase: null,
      errorAt: null,
      errorDetails: null,
    });
    if (errors) throw errors;
    return data as unknown as GameSettlement;
  }

  async touchGameSettlement(gameId: string, tabId: string): Promise<void> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { errors } = await client.models.GameSettlement.update({
      gameId,
      tabId,
      heartbeatAt: new Date().toISOString(),
    });
    if (errors) throw errors;
  }

  async recordGameSettlementError(
    gameId: string,
    phase: string,
    error: string,
    errorDetails: string,
  ): Promise<void> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { errors } = await client.models.GameSettlement.update({
      gameId,
      error,
      errorPhase: phase,
      errorAt: new Date().toISOString(),
      errorDetails,
      heartbeatAt: new Date().toISOString(),
    });
    if (errors) throw errors;
  }

  async completeGameSettlement(gameId: string): Promise<void> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { errors } = await client.models.GameSettlement.update({
      gameId,
      status: 'completed',
      phase: 'completed',
      activeLicense: null,
      activeStampCountBefore: null,
      activeStampsRequired: null,
      heartbeatAt: new Date().toISOString(),
      error: null,
      errorPhase: null,
      errorAt: null,
      errorDetails: null,
    });
    if (errors) throw errors;
  }

  async failGameSettlement(gameId: string, error: string): Promise<void> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { errors } = await client.models.GameSettlement.update({
      gameId,
      status: 'failed',
      error,
      errorAt: new Date().toISOString(),
      heartbeatAt: new Date().toISOString(),
    });
    if (errors) throw errors;
  }

  async deleteGameSettlement(gameId: string): Promise<void> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { errors } = await client.models.GameSettlement.delete({ gameId });
    if (errors) throw errors;
  }

  // PLAYBOOK SERVICE

  // CREATE PROMISE   ! validated
  async createPlayBook(playBook: PlayBook_input): Promise<PlayBook> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const { data, errors } = await client.models.PlayBook.create(playBook);
    if (errors) throw errors;
    return data as unknown as PlayBook;
  }

  // READ (single) PROMISE
  async readPlayBook(id: string): Promise<PlayBook> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const { data, errors } = await client.models.PlayBook.get({ id });
    if (errors) throw errors;
    return data as unknown as PlayBook;
  }

  // UPDATE PROMISE
  async updatePlayBook(playBook: PlayBook): Promise<PlayBook> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const { data, errors } = await client.models.PlayBook.update(playBook);
    if (errors) throw errors;
    return data as unknown as PlayBook;
  }

  // DELETE PROMISE
  async deletePlayBook(playBook: PlayBook): Promise<boolean> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const { errors } = await client.models.PlayBook.delete({ id: playBook.id });
    if (errors) return Promise.reject(errors);
    return true;
  }

  // LIST (all) OBSERVABLE
  listPlayBooks(): Observable<PlayBook[]> {
    return this._authMode().pipe(
      switchMap((authMode) => {
        const client = generateClient<Schema>({ authMode: authMode });
        return from(
          client.models.PlayBook.list({ limit: 300 })
            .then(({ data, errors }) => {
              if (errors) {
                // Mask error, return empty array
                return [];
              }
              return data as unknown as PlayBook[];
            })
        );
      }),
      catchError(() => {
        // Suppress error, return empty array
        return of([] as PlayBook[]);
      })
    );
  }
  // QUERY (all) OBSERVABLE
  listAllPlayBooks(): Observable<PlayBook[]> {
    return this._authMode().pipe(switchMap(authMode => from((async () => {
      const client = generateClient<Schema>({ authMode });
      const cards: PlayBook[] = [];
      let nextToken: string | null | undefined;
      do {
        const page = await client.models.PlayBook.list({ limit: 300, nextToken: nextToken || undefined });
        if (page.errors?.length) throw new Error(page.errors.map(error => error.message).join('\n'));
        cards.push(...(page.data as unknown as PlayBook[]));
        nextToken = page.nextToken;
      } while (nextToken);
      return cards;
    })())));
  }

  // onlySynced=true: skip the initial partial page and emit when fully synced; keeps live updates
  // onlySynced=false: emit immediately with partial results and continue with updates
  queryPlayBooks(onlySynced: boolean = true): Observable<PlayBook[]> {
    return this._authMode().pipe(
      switchMap((authMode) => {
        return defer(() => {
          const client = generateClient<Schema>({ authMode: authMode });
          const stream = (client.models.PlayBook as any).observeQuery();
          let receivedSyncedSnapshot = false;

          return stream.pipe(
            filter((payload: any) => !onlySynced || payload?.isSynced === true),
            switchMap((payload: any) => {
              if (!payload?.isSynced || !receivedSyncedSnapshot) {
                receivedSyncedSnapshot ||= payload?.isSynced === true;
                return of(payload.items as PlayBook[]);
              }

              return from((async () => {
                const playBooks: PlayBook[] = [];
                let nextToken: string | null | undefined;

                do {
                  const page = await client.models.PlayBook.list({
                    limit: 300,
                    nextToken: nextToken || undefined,
                  });
                  if (page.errors?.length) {
                    console.error('PlayBook.list refresh failed', page.errors);
                    throw page.errors;
                  }
                  playBooks.push(...(page.data as unknown as PlayBook[]));
                  nextToken = page.nextToken;
                } while (nextToken);

                return playBooks;
              })());
            }),
          ) as Observable<PlayBook[]>;
        });
      })
    );
  }

  // BOOKINGS SERVICE
  private jsonified_entry(entry: BookEntry): any {
    const replacer = (key: string, value: any) => {
      if (key === 'amounts' || key === 'values') {
        return JSON.stringify(value);
      }
      return value;
    }

    let stringified = JSON.stringify(entry, replacer);
    let parsed = JSON.parse(stringified);
    // Remove 'id' if it exists, as it is not part of the input type
    return parsed;
  }

  private parsed_entry(entry: BookEntry): BookEntry {
    const replacer = (key: string, value: any) => {
      if ((key === 'amounts' || key === 'values') && typeof value === 'string') {
        return JSON.parse(value);
      }
      return value
    }

    let destringified = JSON.stringify(entry, replacer);
    const parsed = JSON.parse(destringified) as BookEntry;
    if (parsed && parsed.bank_report === undefined) parsed.bank_report = null;
    return parsed;

  }
  // CREATE PROMISE    !validated
  async createBookEntry(book_entry: BookEntry): Promise<BookEntry> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    let jsonified_entry = this.jsonified_entry(book_entry);
    delete jsonified_entry.id; // Ensure id is not included in the input type
    const { data, errors } = await client.models.BookEntry.create(jsonified_entry);
    if (errors) return Promise.reject(errors);
    return this.parsed_entry(data as unknown as BookEntry);
  }

  async processBookEntryActions(bookEntryId: string): Promise<any> {
    const client = generateClient<Schema>({ authMode: 'userPool' });
    const { data, errors } = await client.mutations.processBookEntryActions({ bookEntryId });
    if (errors) throw errors;
    return typeof data === 'string' ? JSON.parse(data) : data;
  }

  // READ (single)
  async readBookEntry(id: string): Promise<BookEntry> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const { data, errors } = await client.models.BookEntry.get(
      { id: id },
      { selectionSet: ['id', 'season', 'tag', 'stripeTag', 'stripeSessionId', 'status', 'purchasedItems.*', 'date', 'amounts', 'operations.*', 'transaction_id', 'cheque_ref', 'deposit_ref', 'bank_report', 'invoice_ref', 'ticketingClosureId'] }

    );
    if (errors) throw errors;
    return this.parsed_entry(data as unknown as BookEntry);
  }

  // UPDATE PROMISE (userPool authMode only)   !validated
  async updateBookEntry(entry: BookEntry): Promise<BookEntry> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    let jsonified_entry = this.jsonified_entry(entry);
    const { data, errors } = await client.models.BookEntry.update(jsonified_entry);
    if (errors) return Promise.reject(errors);
    return this.parsed_entry(data as unknown as BookEntry);
  }

  async updateBookEntryDocumentation(
    id: string,
    changes: { tag?: string | null; invoice_ref?: string | null; operations?: Operation[] },
  ): Promise<BookEntry> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode });
    const { operations, ...references } = changes;
    const { data, errors } = await client.models.BookEntry.update({
      id,
      ...references,
      ...(operations ? {
        operations: operations.map(operation => ({
          ...operation,
          values: JSON.stringify(operation.values),
        })),
      } : {}),
    });
    if (errors?.length) throw errors;
    if (!data) throw new Error('La modification documentaire n’a retourné aucune écriture.');
    return this.parsed_entry(data as unknown as BookEntry);
  }

  // DELETE PROMISE  
  async deleteBookEntry(entry_id: string): Promise<string> {
    const authMode = await lastValueFrom(this._authMode());
    const client = generateClient<Schema>({ authMode: authMode });
    const { data, errors } = await client.models.BookEntry.delete({ id: entry_id });
    if (errors) return Promise.reject(errors);
    return entry_id;
  }

  // LIST (all) OBSERVABLE  

  private fetchBookentries = async (authMode: 'userPool' | 'identityPool', _season: string): Promise<BookEntry[]> => {
    let failed = false;
    let entries: BookEntry[] = [];
    try {
      const client = generateClient<Schema>({ authMode: authMode });
      let token: any = null;
      // let nbloops = 0;
      do {
        const { data, nextToken, errors } = await client.models.BookEntry.list({
          filter: { season: { eq: _season } },
          limit: 300,
          nextToken: token,
        });
        if (errors) {
          console.error('client.models.BookEntry.list failed !! : ', errors);
          failed = true;
          throw new Error(JSON.stringify(errors));
        }
        let new_jsoned_entries = data as unknown as BookEntry[];
        entries = [...entries, ...new_jsoned_entries.map((entry) => this.parsed_entry(entry))];
        token = nextToken;

      } while (token !== null  && !failed)


      if (token !== null) {
        console.warn('listBookEntries : too many entries to load, only %s loaded', entries.length);
        // this.toastService.showWarning('base comptabilité', 'beaucoup trop d\'entrées à charger , veuillez répeter l\'opération');
      }
      return entries;
    }
    catch (error) {
      throw new Error(error instanceof Error ? error.message : String(error));
    }
  }

  listBookEntries(season: string): Observable<BookEntry[]> {
    return this._authMode().pipe(
      switchMap((authMode) => {
        return from(this.fetchBookentries(authMode, season))
      })
    );
  }

  queryBookEntries(season: string): Observable<BookEntry[]> {
    return this._authMode().pipe(
      switchMap((authMode) => {
        const client = generateClient<Schema>({ authMode });
        return client.models.BookEntry.observeQuery({
          filter: { season: { eq: season } },
        }).pipe(
          filter(payload => payload.isSynced === true),
          map(({ items }) =>
            (items as unknown as BookEntry[]).map(entry => this.parsed_entry(entry))
          ),
        );
      }),
    );
  }

  bulkDeleteBookEntries(season: string): Observable<number> {
    return this._authMode().pipe(
      switchMap((authMode) => {
        return from(this.fetchBookentries(authMode, season)).pipe(
          switchMap((entries) => {
            if (entries.length === 0) {
              return of(0);
            }
            const client = generateClient<Schema>({ authMode: authMode });
            return from(
              Promise.all(entries.map((entry) => client.models.BookEntry.delete({ id: entry.id })))
                .then(() => entries.length)
                .catch((error) => {
                  console.error('Error deleting book entries:', error);
                  return 0;
                })
            );
          })
        );
      })
    );
  }



}
