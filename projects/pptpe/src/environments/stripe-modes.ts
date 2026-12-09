export type DeploymentMode = 'test' | 'production';

export const stripeModes = {
  test: { tpe_isTest: true, tpe_location_id: 'tml_GgeMgAM0xIX5YQ' },
  production: { tpe_isTest: false, tpe_location_id: 'tml_GgoOpQdSXARzTR' },
} as const;

export function parseDeploymentMode(value: string | null): DeploymentMode {
  if (value === null) return 'test';
  if (value === 'test' || value === 'production') return value;
  throw new Error('Environnement enregistré invalide.');
}

export function checkedConnectionToken(response: unknown, mode: DeploymentMode): string {
  if (!response || typeof response !== 'object' || !('secret' in response) || !('mode' in response)) {
    throw new Error('Mode Stripe non vérifiable : mettez à jour le backend.');
  }
  const expected = mode === 'test' ? 'test' : 'live';
  if (response.mode !== expected) throw new Error('Le mode Stripe du backend ne correspond pas à l’environnement choisi.');
  if (typeof response.secret !== 'string' || !response.secret) throw new Error('Jeton Stripe absent.');
  return response.secret;
}
