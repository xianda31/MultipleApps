import { stripeModes } from './stripe-modes';

export const environment = {
  production: false,
  tpe_simulated: false,  // WP3 physique (lecteurs simules SDK v5.x: bug TLV)
  ...stripeModes.test,
  tpe_shared_enabled: true,
  buildDate: '000000',
};
