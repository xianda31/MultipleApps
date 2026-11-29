import { Component, OnDestroy, OnInit } from '@angular/core';
import { FormGroup, ReactiveFormsModule, FormControl, Validators, FormsModule } from '@angular/forms';
import { CommonModule } from '@angular/common';
import { Product } from './product.interface';
import { map, Observable } from 'rxjs';
import { ProductService } from '../../common/services/product.service';
import { SystemDataService } from '../../common/services/system-data.service';
import { CustomDropdownComponent } from '../../common/components/custom-dropdown/custom-dropdown.component';
import { getGlyphForAccount } from '../../common/utilities/account-glyph.mapper';
@Component({
  selector: 'app-products',
  standalone: true,
    imports: [CommonModule, FormsModule, ReactiveFormsModule, CustomDropdownComponent],
    templateUrl: './products.component.html',
    styleUrl: './products.component.scss'
})
export class ProductsComponent implements OnInit, OnDestroy {
  /** Libellés et explications des réglages de diffusion, partagés par la liste et la fenêtre d'édition. */
  readonly flagHelp = {
    paired: { column: 'Couple', label: 'Produit pour un couple (2 membres)',
      help: 'Vendu en une fois pour deux adhérents, par exemple une adhésion couple.' },
    shopEnabled: { column: 'Caisse', label: 'Vendu à la caisse (Boutique)',
      help: 'Proposé au vendeur dans Boutique, pour un acheteur choisi.' },
    stripeEnabled: { column: 'En ligne', label: 'Achetable en ligne par l’adhérent (CB)',
      help: 'Visible dans la boutique en ligne du site. Nécessite aussi « Caisse ».' },
    batchEnabled: { column: 'Billetterie', label: 'Vendu en billetterie (événement)',
      help: 'Proposé dans Billetterie pour encaisser les réservations d’un événement, par exemple un repas, importées d’un sondage.' },
  } as const;

  products_subscription: any;
  products: Product[] = [];
  showModal = false;
  
  productForm!: FormGroup;
  product_selected: boolean = false;
  accounts$ !: Observable<string[]>;

  accountInput: string = '';
  showAccountSuggestions: boolean = false;
  displayAccountFn = (account: string) => account;

  constructor(
    private productService: ProductService,
    private systemDataService: SystemDataService
  ) { }
  ngOnDestroy(): void {
    this.products_subscription.unsubscribe();
  }

  ngOnInit(): void {

    this.accounts$ = this.systemDataService.get_configuration().pipe(
      map((configuration) => configuration.revenue_and_expense_tree!.revenues),
      map((credit_accounts) => credit_accounts.map((account) => account.key)
      )
    );


    this.products_subscription = this.productService.listProducts().subscribe((products) => {
      this.products = [...products].sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '', 'fr'));
    });

    this.productForm = new FormGroup({
      id: new FormControl(),
      name: new FormControl('', Validators.required),
      productCode: new FormControl(''),
      description: new FormControl('', Validators.required),
      price: new FormControl('', [Validators.required, Validators.min(0)]),
      nonMemberPrice: new FormControl<number | null>(null, [Validators.min(0), Validators.pattern(/^\d+(\.\d{1,2})?$/)]),
      account: new FormControl('', Validators.required),
      paired: new FormControl<boolean>(false, { nonNullable: true }),
      currency: new FormControl({ value: 'EUR', disabled: true }),
      stripeEnabled: new FormControl<boolean>(false, { nonNullable: true }),
      active: new FormControl<boolean>(true, { nonNullable: true }),
      shopEnabled: new FormControl<boolean>(true, { nonNullable: true }),
      batchEnabled: new FormControl<boolean>(false, { nonNullable: true }),
      fulfillmentAction: new FormControl<string>(''),
      initialCredits: new FormControl<number>(12, [Validators.required, Validators.min(1)]),
      // glyph est auto-déterminé basé sur `account` — ne pas inclure dans le formulaire
    });

  }
  product_form_filled() {
    return this.productForm.valid;
  }

  onNewProduct() {
    this.productForm.reset({ productCode: '', nonMemberPrice: null, paired: false, stripeEnabled: false, active: true, currency: 'EUR', shopEnabled: true, batchEnabled: false, fulfillmentAction: '', initialCredits: 12 });
    this.accountInput = '';
    this.product_selected = false;
    this.showModal = true;
  }

  onCloseModal() {
    this.showModal = false;
    this.productForm.reset();
    this.product_selected = false;
  }

  async onCreateProduct() {
    let new_product = this.productFromForm();
    // Déterminer auto le glyph basé sur le compte
    new_product.glyph = getGlyphForAccount(new_product.account);
    await this.productService.createProduct(new_product);
    this.showModal = false;
    this.productForm.reset();
    this.product_selected = false;
  }

  onReadProduct(product: Product) {
    const parameters = this.parseFulfillmentParameters(product.fulfillmentParameters);
    this.productForm.patchValue({
      ...product,
      productCode: product.productCode ?? '',
      nonMemberPrice: product.nonMemberPrice ?? null,
      fulfillmentAction: product.fulfillmentAction ?? '',
      initialCredits: Number(parameters['initialCredits'] ?? 12),
    });
    this.accountInput = product.account ?? '';
    this.product_selected = true;
    this.showModal = true;
  }

  async onModProduct(product: Product) {
    // console.log('mod product', product);
    await this.productService.updateProduct(product);

  }
  async onUpdateProduct() {
    let product = this.productFromForm();
    // Déterminer auto le glyph basé sur le compte
    product.glyph = getGlyphForAccount(product.account);
    await this.productService.updateProduct(product);
    this.showModal = false;
    this.product_selected = false;
    this.productForm.reset();
  }

  private productFromForm(): any {
    const { initialCredits, ...product } = this.productForm.getRawValue();
    const fulfillmentAction = product.fulfillmentAction || null;
    return {
      ...product,
      fulfillmentAction,
      fulfillmentParameters: fulfillmentAction === 'CREATE_PLAYBOOK'
        ? { initialCredits: Number(initialCredits) }
        : null,
    };
  }

  private parseFulfillmentParameters(value: unknown): Record<string, unknown> {
    if (!value) return {};
    if (typeof value === 'string') {
      try {
        return JSON.parse(value) as Record<string, unknown>;
      } catch {
        return {};
      }
    }
    return value as Record<string, unknown>;
  }

  async onDeleteProduct(product: Product) {
    if (!confirm(`Supprimer "${product.name}" ?`)) return;
    await this.productService.deleteProduct(product);
    this.product_selected = false;
    this.productForm.reset();
  }

  // Gestion du dropdown custom compte
  onAccountInputChange(value: string) {
    this.accountInput = value;
    this.productForm.get('account')?.setValue(value || null);
    this.showAccountSuggestions = true;
  }

  selectAccount(account: string) {
    this.accountInput = account;
    this.productForm.get('account')?.setValue(account);
    this.showAccountSuggestions = false;
  }

  hideAccountSuggestionsDelay() {
    setTimeout(() => { this.showAccountSuggestions = false; }, 200);
  }

}
