// Per-person access keys. Set USER_KEYS on the server as "name:key,name2:key2".
// API_KEY (if set) still works and acts as the admin key.
import { createHash, timingSafeEqual } from 'node:crypto';

const sha = (s) => createHash('sha256').update(String(s)).digest();

export function parseUsers({ apiKey, userKeys }) {
  const users = [];
  if (apiKey) users.push({ name: 'admin', admin: true, hash: sha(apiKey) });
  for (const part of String(userKeys || '').split(',')) {
    const t = part.trim();
    const i = t.indexOf(':');
    if (i < 1) continue;
    const name = t.slice(0, i).trim().replace(/[^\w.-]/g, '_').slice(0, 40);
    const key = t.slice(i + 1).trim();
    if (!name || key.length < 16) continue; // keys must be reasonably long
    users.push({ name, admin: false, hash: sha(key) });
  }
  return users;
}

// Compares against every user so timing doesn't reveal which key was close.
export function findUser(users, provided) {
  const h = sha(provided || '');
  let found = null;
  for (const u of users) {
    const same = timingSafeEqual(h, u.hash);
    if (same && !found) found = u;
  }
  return found;
}
