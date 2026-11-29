import { Schema } from "../../../../../../amplify/data/resource";

export interface SaleItem {
  id: string;
  name: string;
  productCode?: string | null;
  description: string;
  glyph: string;
  price: number;              // en euros (prix total de l'achat)
  nonMemberPrice?: number | null;
  account: string;
  paired: boolean;            // produit couplé (paire de membres)
  currency: string;
  stripeEnabled: boolean;
  active: boolean;
  shopEnabled?: boolean | null;   // visible dans Shop (vente nominative adhérent)
  batchEnabled?: boolean | null;  // visible dans Billetterie (vente en batch/événement)
  fulfillmentAction?: 'CREATE_PLAYBOOK' | 'SETTLE_TICKETING_RESERVATION' | null;
  fulfillmentParameters?: Record<string, unknown> | null;
  createdAt?: string;
  updatedAt?: string;
}

export type SaleItemInput = Omit<Schema['SaleItem']['type'], 'id' | 'createdAt' | 'updatedAt'>;
