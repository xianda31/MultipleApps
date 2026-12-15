import buildInfo from './commitHash.json';
import type { BuildInfo } from './build-info.interface';
import { maintenanceTargets } from './maintenance-targets';

export const environment = {
    production: false,
    portable_training: false,
    buildInfo: buildInfo as BuildInfo,
    tpe_simulated: false,
    tpe_isTest: true,
    tpe_location_id: 'tml_GgeMgAM0xIX5YQ',  // Stripe Terminal Location — Bridge Club Saint-Orens (test)
    region: 'eu-west-3',
    aws_access_key_id: '',
    aws_secret_access_key: '',
    ...maintenanceTargets,
    back_guard: true,
    mailingCcEmail: 'xxxxx',
    low_game_card_message: false,
    nfc_card_advance_enabled: false,
    quick_sale_tpe_enabled: false,
    tpe_shared_enabled: false,
    ffbProxyPathOverrides: {},

};
