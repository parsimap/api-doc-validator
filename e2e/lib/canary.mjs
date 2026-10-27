// Unique fake secrets planted in every case, and every encoded form a leak may take.
import { randomBytes } from 'node:crypto';

export function makeCanary(label) {
  // Alphanumeric core plus characters that change under URL and JSON encoding.
  return `cnry${label}${randomBytes(6).toString('hex')}`;
}

export function makeSpecialCanary(label) {
  return `cnry${label}${randomBytes(4).toString('hex')}/+="&`;
}

/** Every searchable form of a secret. */
export function canaryForms(secret) {
  const forms = new Map();
  forms.set('raw', secret);
  forms.set('url-encoded', encodeURIComponent(secret));
  forms.set('url-encoded-plus', encodeURIComponent(secret).replaceAll('%20', '+'));
  forms.set('json-escaped', JSON.stringify(secret).slice(1, -1));
  forms.set('base64', Buffer.from(secret).toString('base64'));
  forms.set('base64url', Buffer.from(secret).toString('base64url'));
  // Unique forms only; a plain secret has identical raw / encoded forms.
  const seen = new Set();
  return [...forms].filter(([, value]) => !seen.has(value) && seen.add(value)).map(([form, value]) => ({ form, value }));
}

/** Basic-auth credentials leak as base64("user:pass"), never as either half alone. */
export function basicForms(username, password) {
  const pair = `${username}:${password}`;
  return [
    { form: 'basic-base64', value: Buffer.from(pair).toString('base64') },
    { form: 'basic-pair', value: pair },
  ];
}
