import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { Product } from '../../products/product.interface';
import { ProductService } from '../../../common/services/product.service';

/**
 * ShopProductService  
 * Gère le chargement et l'organisation des produits
 */
@Injectable({
  providedIn: 'root'
})
export class ShopProductService {

  constructor(private productService: ProductService) {}

  /**
   * Charge les produits et les organise par compte
   */
  loadAndOrganizeProducts(): Observable<{
    allProducts: Product[];
    productsArray: Map<string, Product[]>;
  }> {
    return this.productService.listProducts().pipe(
      map((products) => ({
        allProducts: products,
        // shopEnabled !== false : compatibilité avec les anciens produits (null/undefined = activé)
        productsArray: this.productService.products_by_accounts(
          products.filter((p) => p.shopEnabled !== false),
        ),
      }))
    );
  }

  /**
   * Retourne le style de couleur d'un produit
   */
  getProductColorStyle(product: Product): string {
    return this.productService.product_color_style(product);
  }
}

