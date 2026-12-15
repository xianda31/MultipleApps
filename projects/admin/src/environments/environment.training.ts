import buildInfo from './commitHash.json';
import type { BuildInfo } from './build-info.interface';
import { maintenanceTargets } from './maintenance-targets';

export const environment = {
    production: true,
    portable_training: true,
    buildInfo: buildInfo as BuildInfo,
    tpe_location_id: 'tml_GgeMgAM0xIX5YQ',
    tpe_simulated: false,
    tpe_isTest: true,
    region: 'eu-west-3',
    aws_access_key_id: '',
    aws_secret_access_key: '',
    ...maintenanceTargets,
    back_guard: true,
    mailingCcEmail: 'xxxxx',
    low_game_card_message: false,
    nfc_card_advance_enabled: false,
    quick_sale_tpe_enabled: true,
    tpe_shared_enabled: true,
    ffbProxyPathOverrides: {},
};
