export const sessionKey = 'shareguard.session';

export function expiresAt(token) {
  // Le navigateur anticipe l’expiration ; seule l’API valide le jeton.
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const { exp } = JSON.parse(atob(payload));
    return Number.isFinite(exp) ? exp * 1000 : 0;
  } catch {
    return 0;
  }
}
