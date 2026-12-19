import crypto from 'crypto';
import { cookies } from 'next/headers';

export const TEAM_COOKIE_NAME = 'mse_team_session';

function getSecret(): string {
  const secret = process.env.TEAM_SESSION_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error('TEAM_SESSION_SECRET must be set (min 16 chars) in .env.local');
  }
  return secret;
}

export function hashPin(pin: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(pin.trim(), salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPin(pin: string, storedHash: string): boolean {
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(pin.trim(), salt, 32);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

export function generateTeamPin(): string {
  return String(crypto.randomInt(100000, 999999));
}

export interface TeamSessionPayload {
  teamId: string;
  sessionId: string;
  sessionToken: string;
}

function signPayload(payload: TeamSessionPayload): string {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSecret())
    .update(data)
    .digest('base64url');
  return `${data}.${sig}`;
}

export function verifySignedToken(token: string): TeamSessionPayload | null {
  const [data, sig] = token.split('.');
  if (!data || !sig) return null;
  const expectedSig = crypto
    .createHmac('sha256', getSecret())
    .update(data)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    return JSON.parse(Buffer.from(data, 'base64url').toString('utf8')) as TeamSessionPayload;
  } catch {
    return null;
  }
}

export async function setTeamSessionCookie(payload: TeamSessionPayload) {
  const cookieStore = await cookies();
  cookieStore.set(TEAM_COOKIE_NAME, signPayload(payload), {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 60 * 60 * 12, // 12 hours
  });
}

export async function getTeamSessionFromCookie(): Promise<TeamSessionPayload | null> {
  const cookieStore = await cookies();
  const raw = cookieStore.get(TEAM_COOKIE_NAME)?.value;
  if (!raw) return null;
  return verifySignedToken(raw);
}

export async function clearTeamSessionCookie() {
  const cookieStore = await cookies();
  cookieStore.delete(TEAM_COOKIE_NAME);
}