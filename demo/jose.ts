/** The demo's sign-in token is just the email, because everyone in the demo is made up. */
export const createRemoteJWKSet = () => null;
export const jwtVerify = async (token: string) => ({
  payload: { sub: `demo_${token}`, email: token, email_verified: true },
});
