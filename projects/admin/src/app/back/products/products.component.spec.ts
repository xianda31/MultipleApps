import { of } from 'rxjs';
import { ProductService } from '../../common/services/product.service';
import { SystemDataService } from '../../common/services/system-data.service';
import { Product } from './product.interface';
import { ProductsComponent } from './products.component';

describe('ProductsComponent guest pricing', () => {
  const product: Product = {
    id: 'event', name: 'Event', description: 'Dinner', glyph: '', price: 15, nonMemberPrice: 20,
    account: 'EVENT', paired: false, currency: 'EUR', stripeEnabled: false, active: true,
  };
  let component: ProductsComponent;
  let products: jasmine.SpyObj<ProductService>;

  beforeEach(() => {
    products = jasmine.createSpyObj<ProductService>('ProductService', ['listProducts', 'updateProduct']);
    products.listProducts.and.returnValue(of([product]));
    products.updateProduct.and.resolveTo(product);
    const system = jasmine.createSpyObj<SystemDataService>('SystemDataService', ['get_configuration']);
    system.get_configuration.and.returnValue(of({ revenue_and_expense_tree: { revenues: [] } } as any));
    component = new ProductsComponent(products, system);
    component.ngOnInit();
  });

  afterEach(() => component.ngOnDestroy());

  it('saves and clears an optional guest price', async () => {
    component.onReadProduct(product);
    expect(component.productForm.get('nonMemberPrice')?.value).toBe(20);
    component.productForm.get('nonMemberPrice')?.setValue(null);
    await component.onUpdateProduct();
    expect(products.updateProduct).toHaveBeenCalledWith(jasmine.objectContaining({ nonMemberPrice: null }));
  });

  it('rejects negative and fractional-cent guest prices while allowing zero', () => {
    component.onReadProduct(product);
    const price = component.productForm.get('nonMemberPrice')!;
    price.setValue(-1);
    expect(price.invalid).toBeTrue();
    price.setValue(1.001);
    expect(price.invalid).toBeTrue();
    price.setValue(0);
    expect(price.valid).toBeTrue();
  });
});
