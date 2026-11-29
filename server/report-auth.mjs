import { createHash, randomBytes } from 'node:crypto';
import { createRemoteJWKSet, EncryptJWT, jwtDecrypt, jwtVerify } from 'jose';

const googleKeys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
const sessionPath = '/api/report-auth';
const startPath = '/api/auth/google/start';
const callbackPath = '/api/auth/google/callback';
const signInRequired = { status: 401, code: 'sign_in_required', error: 'Sign in with Google to share your report.' };
const wrongOrigin = { status: 403, error: 'Please submit from the simulator.' };
const random = () => randomBytes(32).toString('base64url');

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function redirect(res, location, cookies) {
  res.writeHead(303, { Location: location, 'Set-Cookie': cookies, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  res.end();
}

export function googleReportAuth({ env = process.env, keys = googleKeys, request = fetch } = {}) {
  const clientId = (env.GOOGLE_CLIENT_ID || env.ALPINE_GOOGLE_CLIENT_ID)?.trim();
  const secret = env.GOOGLE_CLIENT_SECRET;
  const origin = env.ALPINE_APP_ORIGIN || 'http://localhost:5189';
  const url = new URL(origin);
  const secure = url.protocol === 'https:';
  if (origin !== url.origin || (!secure && (url.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(url.hostname)))) {
    throw new Error('ALPINE_APP_ORIGIN must be an HTTPS origin or an HTTP loopback origin.');
  }
  const enabled = Boolean(clientId && secret && env.ALPINE_SESSION_SECRET?.length >= 32 && (secure || env.NODE_ENV !== 'production'));
  const key = enabled && createHash('sha256').update(env.ALPINE_SESSION_SECRET).digest();
  const cookieName = purpose => (secure ? '__Host-' : '') + 'alpine-' + purpose;
  const cookie = (purpose, value, seconds) => cookieName(purpose) + '=' + value +
    '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + seconds + (secure ? '; Secure' : '');
  const issuer = origin + '/api/auth';
  const seal = (purpose, data, ttl) => new EncryptJWT(data).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setIssuer(issuer).setAudience(purpose).setIssuedAt().setExpirationTime(ttl).encrypt(key);

  async function read(req, purpose) {
    if (!enabled) return null;
    const prefix = cookieName(purpose) + '=';
    const value = req.headers.cookie?.split(';').map(v => v.trim()).find(v => v.startsWith(prefix))?.slice(prefix.length);
    if (!value) return null;
    try {
      const { payload } = await jwtDecrypt(value, key, { issuer, audience: purpose, requiredClaims: ['exp'],
        keyManagementAlgorithms: ['dir'], contentEncryptionAlgorithms: ['A256GCM'] });
      return payload;
    } catch { return null; }
  }

  async function identity(req) {
    const session = await read(req, 'reporter');
    if (!session?.sub) return signInRequired;
    if (req.headers.origin !== origin) return wrongOrigin;
    return { status: 200, subject: session.sub };
  }

  async function handle(req, res) {
    const path = new URL(req.url, origin);
    if (path.pathname === sessionPath) {
      if (req.method === 'GET') {
        const session = await read(req, 'reporter');
        return json(res, 200, { enabled, authenticated: Boolean(session?.sub), expiresAt: session ? session.exp * 1000 : null });
      }
      if (req.method === 'POST') {
        if (req.headers.origin !== origin) return json(res, 403, { error: wrongOrigin.error });
        res.setHeader('Set-Cookie', [cookie('reporter', '', 0), cookie('login', '', 0)]);
        return json(res, 200, { authenticated: false });
      }
      res.setHeader('Allow', 'GET, POST');
      return json(res, 405, { error: 'Method unavailable.' });
    }
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return json(res, 405, { error: 'Use GET to sign in.' });
    }
    if (!enabled) return json(res, 503, { error: 'Google sign-in has not been configured.' });
    if (path.pathname === startPath) {
      const state = random(), nonce = random(), verifier = random();
      const target = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      target.search = new URLSearchParams({ client_id: clientId, redirect_uri: origin + callbackPath,
        response_type: 'code', scope: 'openid email', state, nonce, code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(verifier).digest('base64url') }).toString();
      // Only the simulator's query string survives the round trip.
      const query = path.searchParams.get('query') || '';
      const returnQuery = query.startsWith('?') && query.length <= 1200 ? new URL('/' + query, origin).search : '';
      const flow = await seal('login', { state, nonce, verifier, returnQuery }, '10m');
      return redirect(res, target.href, [cookie('login', flow, 600)]);
    }

    const flow = await read(req, 'login');
    const cookies = [cookie('login', '', 0)];
    const back = origin + '/' + (flow?.returnQuery || '');
    if (!flow || path.searchParams.get('state') !== flow.state) return redirect(res, back + '#report-signin-failed', cookies);
    if (path.searchParams.get('error') === 'access_denied') return redirect(res, back + '#report-signin-cancelled', cookies);
    const code = path.searchParams.get('code');
    if (!code) return redirect(res, back + '#report-signin-failed', cookies);
    try {
      const response = await request('https://oauth2.googleapis.com/token', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
        body: new URLSearchParams({ client_id: clientId, client_secret: secret, code, code_verifier: flow.verifier,
          redirect_uri: origin + callbackPath, grant_type: 'authorization_code' }),
      });
      if (!response.ok) throw new Error('Google exchange failed');
      const { id_token } = await response.json();
      const { payload } = await jwtVerify(id_token, keys, { algorithms: ['RS256'],
        issuer: ['https://accounts.google.com', 'accounts.google.com'], audience: clientId,
        requiredClaims: ['sub', 'iat', 'exp', 'nonce', 'email'] });
      if (payload.nonce !== flow.nonce || (payload.azp && payload.azp !== clientId) ||
          typeof payload.sub !== 'string' || !payload.sub || typeof payload.email !== 'string' ||
          !payload.email || payload.email_verified !== true) {
        throw new Error('Account verification failed');
      }
      cookies.push(cookie('reporter', await seal('reporter', { sub: payload.sub }, '8h'), 8 * 3600));
      return redirect(res, back + '#trail-report', cookies);
    } catch { return redirect(res, back + '#report-signin-failed', cookies); }
  }
  return { identity, handle };
}

export function isReportAuthPath(path) {
  return path === sessionPath || path === startPath || path === callbackPath;
}

export function googleAuthHandler(req, res) {
  return googleReportAuth().handle(req, res);
}
