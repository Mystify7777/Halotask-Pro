import crypto from 'node:crypto';

// Invitation tokens (P3, D11): 32 random bytes as base64url. Only the hash is stored or queried, and neither is logged.
// The lookup is an index match on the hash of what was sent, so it compares no secret byte by byte.

export const INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export const generateInviteToken = (): string => crypto.randomBytes(32).toString('base64url');

export const hashInviteToken = (token: string): string => crypto.createHash('sha256').update(token).digest('hex');
