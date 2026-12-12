export function accountInvitationBaseUrl(deploymentType: unknown, configured?: string): string {
  return configured?.trim() || (deploymentType === 'sandbox'
    ? 'http://localhost:4200'
    : 'https://admin.bridgeclubsaintorens.fr');
}
