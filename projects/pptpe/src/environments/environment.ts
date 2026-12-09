import { stripeModes } from './stripe-modes';

export const environment = {
  production: true,
  tpe_simulated: false,
  ...stripeModes.production,
  tpe_shared_enabled: true,
  buildDate: '261125',
};
