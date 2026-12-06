/**
 * Runs once when the Next.js server starts.
 *
 * Node 20+ races IPv6 and IPv4 connections ("happy eyeballs") but gives each
 * attempt only 250 ms. On networks where IPv6 is unreachable and IPv4 connects
 * slowly, every attempt is cut off and outbound HTTPS fails with ETIMEDOUT,
 * which breaks Google sign-in (NextAuth "OAuthSignin") and other Google API
 * calls. A longer per-attempt timeout fixes this and is harmless elsewhere.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const net = await import('node:net');
    if (typeof net.setDefaultAutoSelectFamilyAttemptTimeout === 'function') {
      net.setDefaultAutoSelectFamilyAttemptTimeout(2_000);
    }
  }
}
