// Sends a push notification to every subscribed phone when a task's time arrives.
// Runs in GitHub Actions. Needs the SPACE_KEY secret (the part after "~" in the site link).
import crypto from 'node:crypto';
import webpush from 'web-push';

const SPACE = process.env.SPACE_KEY;
if (!SPACE) { console.log('SPACE_KEY secret is missing'); process.exit(1); }
const API = 'AIzaSyANB43nRfOpwnWtb398e6Od-kWvkVZjbN8';
const BASE = `https://firestore.googleapis.com/v1/projects/insurance-tasks/databases/(default)/documents/spaces/${SPACE}/tasks`;
const RUN_FOR = +(process.env.RUN_FOR_SEC || 270) * 1000, EVERY = 20000, BACK = 2 * 3600e3, NO_TIME = '09:00';
const DRY = !!process.env.DRY;
const SHUT = { claim: ['paid', 'no', 'done'], service: ['done'] };

// VAPID keys come from SPACE_KEY, so no other secret is needed. The page has the matching public key.
const N = BigInt('0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551');
const d = BigInt('0x' + crypto.createHmac('sha256', SPACE).update('insurance-tasks-vapid-v1').digest('hex')) % (N - 1n) + 1n;
const ecdh = crypto.createECDH('prime256v1'); ecdh.setPrivateKey(Buffer.from(d.toString(16).padStart(64, '0'), 'hex'));
webpush.setVapidDetails('https://orso-digital.github.io/insurance-tasks/', ecdh.getPublicKey().toString('base64url'), ecdh.getPrivateKey().toString('base64url'));

const val = v => v == null ? undefined : 'stringValue' in v ? v.stringValue : 'integerValue' in v ? +v.integerValue : 'doubleValue' in v ? v.doubleValue
  : 'booleanValue' in v ? v.booleanValue : 'nullValue' in v ? null : 'arrayValue' in v ? (v.arrayValue.values || []).map(val)
  : 'mapValue' in v ? obj(v.mapValue.fields) : undefined;
const obj = f => Object.fromEntries(Object.entries(f || {}).map(([k, v]) => [k, val(v)]));
async function list(col) {
  const out = []; let page = '';
  do {
    const r = await fetch(`${BASE.replace(/tasks$/, col)}?key=${API}&pageSize=300${page ? '&pageToken=' + page : ''}`);
    if (!r.ok) throw new Error(`read ${col}: ${r.status}`);
    const j = await r.json(); page = j.nextPageToken || '';
    for (const x of j.documents || []) out.push({ ...obj(x.fields), id: x.name.split('/').pop() });
  } while (page);
  return out;
}
const saveSent = sent => fetch(`${BASE}/push-sent?key=${API}`, { method: 'PATCH', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ fields: { kind: { stringValue: 'pushlog' }, sent: { mapValue: { fields: Object.fromEntries(Object.entries(sent).map(([k, v]) => [k, { stringValue: v }])) } } } }) });

// Israel time of "YYYY-MM-DD HH:MM" as a real moment
function at(day, hm) {
  const guess = Date.parse(`${day}T${hm}:00Z`);
  const off = t => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(t)).map(x => [x.type, x.value]));
    return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`) - t; };
  return guess - off(guess - off(guess));
}

async function tick() {
  const [all, clients] = await Promise.all([list('tasks'), list('clients')]);
  const subs = all.filter(t => t.kind === 'push' && t.sub), sent = all.find(t => t.id === 'push-sent')?.sent || {};
  const now = Date.now(), due = [];
  for (const t of all) {
    if (!SHUT[t.kind] || !t.due || SHUT[t.kind].includes(t.stage)) continue;
    const mark = `${t.due} ${t.time || NO_TIME}`, when = at(t.due, t.time || NO_TIME);
    if (sent[t.id] === mark || when > now || now - when > BACK) continue;
    due.push({ t, mark });
  }
  if (!due.length || !subs.length) return;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
  for (const { t, mark } of due) {
    const c = clients.find(c => c.id === t.cid), name = c?.name || t.title || t.type || 'משימה';
    const body = [t.kind === 'claim' ? 'תביעה' : 'שוטף', name !== t.type && t.type, t.title && t.title !== name && t.title, (t.due === today ? 'היום' : t.due.split('-').reverse().map(Number).join('.')) + (t.time ? ' ב-' + t.time : '')].filter(Boolean).join(' · ');
    const msg = JSON.stringify({ title: (t.urgent ? 'דחוף: ' : '') + name, body, tag: t.id });
    if (DRY) { console.log('would send', mark, msg, 'to', subs.length, 'phones'); continue; }
    for (const s of subs) {
      try { await webpush.sendNotification(JSON.parse(s.sub), msg, { TTL: 6 * 3600, urgency: 'high' }); console.log('sent', t.id, 'to', s.id); }
      catch (e) {
        console.log('failed', t.id, s.id, e.statusCode);
        if (e.statusCode === 404 || e.statusCode === 410) { await fetch(`${BASE}/${s.id}?key=${API}`, { method: 'DELETE' }); subs.splice(subs.indexOf(s), 1); }
      }
    }
    sent[t.id] = mark;
  }
  if (DRY) return;
  // keep the log small: only tasks that still exist
  for (const k of Object.keys(sent)) if (!all.some(t => t.id === k)) delete sent[k];
  const r = await saveSent(sent); if (!r.ok) console.log('could not save sent log', r.status);
}

const start = Date.now();
while (true) {
  try { await tick(); } catch (e) { console.log('error', e.message); }
  if (Date.now() - start + EVERY > RUN_FOR) break;
  await new Promise(r => setTimeout(r, EVERY));
}
