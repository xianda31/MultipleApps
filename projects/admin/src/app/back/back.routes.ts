import { Routes } from '@angular/router';
import { BACK_ROUTE_PATHS } from './routes/back-route-paths';
import { ShopComponent } from './shop/shop.component';
import { FeesCollectorComponent } from './fees/fees-collector/fees-collector.component';
import { BooksOverviewComponent } from './books/books-overview/books-overview.component';
import { BooksEditorComponent } from './books/books-edit/books-editor.component';
import { CashAndChequesComponent } from './books/cash-and-cheques/cash-and-cheques.component';
import { BankReconciliationComponent } from './bank-reconciliation/bank-reconciliation.component';
import { BalanceComponent } from './balance/balance.component';
import { ImportExcelComponent } from './books/import-excel/import-excel.component';
import { BooksListComponent } from './books/books-list/books-list.component';
import { ExpenseAndRevenueComponent } from './expense-and-revenue/expense-and-revenue.component';
import { ExpenseAndRevenueDetailsComponent } from './expense-and-revenue/expense-and-revenue-details/expense-and-revenue-details.component';
import { GameCardsEditorComponent } from './game-cards/game-cards-editor/game-cards-editor.component';
import { PageNotFoundComponent } from '../common/page-not-found/page-not-found.component';
import { MemberSalesComponent } from './member-sales/member-sales.component';
import { SysConfComponent } from './sys-conf/sys-conf.component';
import { GroupsListComponent } from './groups/groups-list/groups-list.component';
import { ProductsComponent } from './products/products.component';
import { MembersComponent } from '../common/members/members.component';
import { CloneDBComponent } from './maintenance/clone-DB/clone-db.component';
import { BookBackupComponent } from './maintenance/book-backup/book-backup.component';
import { AdminComponent } from './admin/back.component';
import { BackPageComponent } from './back-page/back-page.component';
import { FilemgrWindowsComponent } from './files/filemgr/filemgr-windows.component';
import { RootVolumeComponent } from './files/root-volume/root-volume';
import { AuthGuard } from '../auth.guard';
import { AccreditationGuard } from '../accreditation.guard';
import { Group_priorities } from '../common/authentification/group.interface';
import { BACK_ROUTE_ACCESS, getBackRouteAccess } from './routes/back-route-access';
import { MenusEditorComponent } from './menus/menus-editor/menus-editor';
import { UiConfComponent } from './ui-conf/ui-conf.component';
import { CloneS3Component } from './maintenance/clone-S3/clone-s3.component';
import { BackAssistanceComponent } from './back-assistance/back-assistance.component';
import { BackOnlineHelpComponent } from './back-online-help/back-online-help.component';
import { MailingComponent } from './mailing/mailing.component';
import { BreakingNewsDefineComponent } from './breaking-news/breaking-news-define.component';
import { CmsWrapper } from './pages/cms-wrapper/cms-wrapper';
import { CompetitionsComponent } from './competitions/competitions';
import { DashboardComponent } from './dashboard/dashboard';
import { StripeReconciliationComponent } from './shop/stripe-reconciliation/stripe-reconciliation.component';
import { StripeRefundsComponent } from './shop/stripe-refunds/stripe-refunds.component';
import { SondageListComponent } from './sondage/sondage-list/sondage-list.component';
import { SondageEditorComponent } from './sondage/sondage-editor/sondage-editor.component';
import { SondageResultatsComponent } from './sondage/sondage-resultats/sondage-resultats.component';
import { BilletterieComponent } from './collecte/collecte-vente.component';
import { ImageToolsComponent } from './image-tools/image-tools.component';
import { devOnlyGuard } from '../dev-only.guard';
import { WebPushAdminComponent } from './web-push/web-push-admin.component';

function secureBackRoutes(childRoutes: Routes): Routes {
  return childRoutes.map((route) => {
    if (route.path === '' || route.path === BACK_ROUTE_PATHS.Home || route.path === BACK_ROUTE_PATHS.SignOut) {
      return route;
    }

    const access = route.path === '**'
      ? BACK_ROUTE_ACCESS.Home
      : getBackRouteAccess(route.path ?? '');

    if (!access) {
      throw new Error(`Missing back-office access policy for route "${route.path}"`);
    }

    return {
      ...route,
      canActivate: [AuthGuard, AccreditationGuard],
      data: {
        ...route.data,
        minimumAccreditationLevel: Group_priorities[access.minimumGroup],
        helpTopicId: access.helpTopicId,
      },
    };
  });
}


export const routes: Routes = [
  {
    path: '',
    component: AdminComponent,
    children: secureBackRoutes([

      { path: BACK_ROUTE_PATHS.Shop + '/:member_id', component: ShopComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.Shop, component: ShopComponent, data: { onlineMode: false }, canActivate: [AuthGuard],
        canDeactivate: [(component: ShopComponent) => component.canLeave()] },
      { path: BACK_ROUTE_PATHS.FeesCollector, component: FeesCollectorComponent, canActivate: [AuthGuard],
        canDeactivate: [(component: FeesCollectorComponent) => component.canLeave()] },
      { path: BACK_ROUTE_PATHS.Products, component: ProductsComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.Billetterie, component: BilletterieComponent, canActivate: [AuthGuard] },
      { path: 'caisse/collecte', component: BilletterieComponent, canActivate: [AuthGuard] },


      { path: BACK_ROUTE_PATHS.MembersDatabase, component: MembersComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.Nfc, loadComponent: () => import('./nfc/nfc-workspace.component').then(module => module.NfcWorkspaceComponent) },
      { path: BACK_ROUTE_PATHS.GameCardsEditor, component: GameCardsEditorComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.MemberSales, component: MemberSalesComponent, canActivate: [AuthGuard] },


      { path: BACK_ROUTE_PATHS.CashBoxStatus, component: CashAndChequesComponent, data: { initialTab: 'especes' } },
      { path: BACK_ROUTE_PATHS.Cheques, component: CashAndChequesComponent, data: { initialTab: 'cheques' } },
      { path: BACK_ROUTE_PATHS.BankReconciliation, component: BankReconciliationComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.ExpenseAndRevenue, component: ExpenseAndRevenueComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.BooksEditor, component: BooksEditorComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.ExpenseAndRevenueDetails, component: ExpenseAndRevenueDetailsComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.Balance, component: BalanceComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.BooksOverview, component: BooksOverviewComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.BooksOverviewReport, component: BooksOverviewComponent, canActivate: [AuthGuard] },

      { path: BACK_ROUTE_PATHS.BooksList, component: BooksListComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.BooksEditor, component: BooksEditorComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.BooksEditorId, component: BooksEditorComponent, canActivate: [AuthGuard] },

      { path: BACK_ROUTE_PATHS.SysConf, component: SysConfComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.ImportExcel, component: ImportExcelComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.GroupsList, component: GroupsListComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.RootVolume, component: RootVolumeComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.FilemgrWindows, component: FilemgrWindowsComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.CloneDB, component: CloneDBComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.CloneS3, component: CloneS3Component, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.BookBackup, component: BookBackupComponent, canActivate: [AuthGuard] },
      // { path: BACK_ROUTE_PATHS.ComiteeBooklet, component: PdfViewerComponent, data:{pdf_src:'Agenda_2025_26.pdf'}, canActivate: [AuthGuard] },
      // { path: BACK_ROUTE_PATHS.BooksDebugger, component: BooksEditorComponent, data: { access: 'full' }, canActivate: [AuthGuard] },
      // { path: BACK_ROUTE_PATHS.BooksDebuggerId, component: BooksEditorComponent, data: { access: 'full' }, canActivate: [AuthGuard] },
      {path: BACK_ROUTE_PATHS.Dashboard, component: DashboardComponent, canActivate: [AuthGuard] },

      // { path: BACK_ROUTE_PATHS.Snippets, component: SnippetsComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.UiConf, component: UiConfComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.MenusEditor, component: MenusEditorComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.CMSWrapper, component: CmsWrapper, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.ImageMaintenance, component: ImageToolsComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.Home, component: BackPageComponent },
      { path: BACK_ROUTE_PATHS.SignOut, component: BackPageComponent },
      { path: BACK_ROUTE_PATHS.OnlineHelp, component: BackOnlineHelpComponent, canActivate: [AuthGuard] },
      {
        path: BACK_ROUTE_PATHS.ChangeLog,
        loadComponent: () => import('./change-log/change-log.component').then((module) => module.ChangeLogComponent),
        canActivate: [AuthGuard],
      },
      {
        path: BACK_ROUTE_PATHS.ChangeLogEditor,
        loadComponent: () => import('./change-log/change-log-editor.component')
          .then((module) => module.ChangeLogEditorComponent),
        canMatch: [devOnlyGuard],
        canActivate: [AuthGuard],
      },
      { path: BACK_ROUTE_PATHS.Assistance, component: BackAssistanceComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.Mailing, component: MailingComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.BreakingNews, component: BreakingNewsDefineComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.WebPushAdmin, component: WebPushAdminComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.SondageList, component: SondageListComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.SondageEditor, component: SondageEditorComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.SondageResultats, component: SondageResultatsComponent, canActivate: [AuthGuard] },
      { path: BACK_ROUTE_PATHS.Competitions, component: CompetitionsComponent, data: { access: 'full' }, canActivate: [AuthGuard] },
      {
        path: BACK_ROUTE_PATHS.StripeReconciliation,
        component: StripeReconciliationComponent,
        canActivate: [AuthGuard],
      },
      {
        path: BACK_ROUTE_PATHS.StripeRefunds,
        component: StripeRefundsComponent,
        canActivate: [AuthGuard],
      },


      { path: '', component: BackPageComponent },
      { path: '**', component: PageNotFoundComponent },
      // { path: '', redirectTo: 'caisse/produits', pathMatch: 'full' },
    ])
  }
];
