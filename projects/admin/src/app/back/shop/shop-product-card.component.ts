import { Component, Input } from '@angular/core';
import { Product } from '../products/product.interface';

@Component({
  selector: 'button[shopProductCard]',
  standalone: true,
  templateUrl: './shop-product-card.component.html',
  styleUrl: './shop-product-card.component.scss',
})
export class ShopProductCardComponent {
  @Input({ required: true }) product!: Product;
  @Input({ required: true }) glyph!: string;
  @Input({ required: true }) typeDescription!: string;
}
