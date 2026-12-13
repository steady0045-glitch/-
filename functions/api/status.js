import { json } from './_lib.js';
// Tells the app whether the code system is set up (KV bound). If not, the app stays open.
export async function onRequestGet({ env }) {
  return json({ enabled: !!(env.CODES && env.ADMIN_KEY) });
}
