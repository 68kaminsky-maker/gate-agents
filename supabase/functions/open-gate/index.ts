// @ts-nocheck
// שירות פתיחת השער: בודק קוד סוכן מול הרשימה שבענן, פותח את השער ב-PalGate ורושם ביומן.
// יצירת מפתח הפתיחה מבוסס על pylgate (DonutByte) ועל homebridge-palgate-opener, ברישיון GPL-3.0, לשימוש אישי.
// הפרטים הסודיים (מפתח, טלפון, מזהה שער) נשמרים רק כסודות של הפונקציה.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';

const S_BOX = new Array(256), INV_S_BOX = new Array(256);
(function () {
  const rotl = (x, n) => ((x << n) | (x >> (8 - n))) & 0xff;
  let p = 1, q = 1;
  do {
    p = (p ^ (p << 1) ^ (p & 0x80 ? 0x1b : 0)) & 0xff;
    q ^= q << 1; q ^= q << 2; q ^= q << 4; q &= 0xff;
    if (q & 0x80) q ^= 0x09;
    S_BOX[p] = (q ^ rotl(q, 1) ^ rotl(q, 2) ^ rotl(q, 3) ^ rotl(q, 4) ^ 0x63) & 0xff;
  } while (p !== 1);
  S_BOX[0] = 0x63;
  for (let i = 0; i < 256; i++) INV_S_BOX[S_BOX[i]] = i;
})();
const RCON = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36];
const T_C_KEY = [0xfa, 0xd3, 0x25, 0x72, 0x81, 0x29, 0, 0, 0, 0, 0, 0, 0x3a, 0xb4, 0x5a, 0x65];
const mul2 = v => (v & 0x80) ? (((v << 1) ^ 0x1b) & 0xff) : ((v << 1) & 0xff);

function aes(stateIn, keyIn, encrypt) {
  const state = new Uint8Array(stateIn), key = new Uint8Array(keyIn);
  if (encrypt) {
    for (let r = 0; r < 10; r++) {
      key[0] = S_BOX[key[13]] ^ key[0] ^ RCON[r];
      key[1] = S_BOX[key[14]] ^ key[1];
      key[2] = S_BOX[key[15]] ^ key[2];
      key[3] = S_BOX[key[12]] ^ key[3];
      for (let i = 4; i < 16; i++) key[i] ^= key[i - 4];
    }
    for (let i = 0; i < 16; i++) state[i] ^= key[i];
  }
  for (let r = 0; r < 10; r++) {
    if (encrypt) {
      for (let i = 15; i > 3; i--) key[i] ^= key[i - 4];
      key[0] = S_BOX[key[13]] ^ key[0] ^ RCON[9 - r];
      key[1] = S_BOX[key[14]] ^ key[1];
      key[2] = S_BOX[key[15]] ^ key[2];
      key[3] = S_BOX[key[12]] ^ key[3];
    } else {
      for (let i = 0; i < 16; i++) state[i] = S_BOX[state[i] ^ key[i]];
      let b = state[1]; state[1] = state[5]; state[5] = state[9]; state[9] = state[13]; state[13] = b;
      let t1 = state[2], t2 = state[6]; state[2] = state[10]; state[6] = state[14]; state[10] = t1; state[14] = t2;
      let t = state[15]; state[15] = state[11]; state[11] = state[7]; state[7] = state[3]; state[3] = t;
    }
    if ((r > 0 && encrypt) || (!encrypt && r < 9)) {
      for (let i = 0; i < 4; i++) {
        const o = i * 4;
        if (encrypt) {
          const b1 = mul2(mul2(state[o] ^ state[o + 2]));
          const b2 = mul2(mul2(state[o + 1] ^ state[o + 3]));
          state[o] ^= b1; state[o + 1] ^= b2; state[o + 2] ^= b1; state[o + 3] ^= b2;
        }
        const mix = state[o] ^ state[o + 1] ^ state[o + 2] ^ state[o + 3];
        const first = state[o];
        let b3 = mul2(state[o] ^ state[o + 1]); state[o] ^= b3 ^ mix;
        b3 = mul2(state[o + 1] ^ state[o + 2]); state[o + 1] ^= b3 ^ mix;
        b3 = mul2(state[o + 2] ^ state[o + 3]); state[o + 2] ^= b3 ^ mix;
        b3 = mul2(state[o + 3] ^ first); state[o + 3] ^= b3 ^ mix;
      }
    }
    if (encrypt) {
      let b = state[13]; state[13] = state[9]; state[9] = state[5]; state[5] = state[1]; state[1] = b;
      let t1 = state[10], t2 = state[14]; state[10] = state[2]; state[14] = state[6]; state[2] = t1; state[6] = t2;
      let t = state[3]; state[3] = state[7]; state[7] = state[11]; state[11] = state[15]; state[15] = t;
      for (let i = 0; i < 16; i++) state[i] = INV_S_BOX[state[i]] ^ key[i];
    } else {
      key[0] = S_BOX[key[13]] ^ key[0] ^ RCON[r];
      key[1] = S_BOX[key[14]] ^ key[1];
      key[2] = S_BOX[key[15]] ^ key[2];
      key[3] = S_BOX[key[12]] ^ key[3];
      for (let i = 4; i < 16; i++) key[i] ^= key[i - 4];
    }
  }
  if (!encrypt) for (let i = 0; i < 16; i++) state[i] ^= key[i];
  return state;
}

function phoneBytes(phone) {
  const out = new Uint8Array(8);
  let big = BigInt(phone);
  for (let i = 7; i >= 0; i--) { out[i] = Number(big & 0xffn); big >>= 8n; }
  return out;
}

function generateToken(sessionToken, phone, tokenType, nowSec) {
  const ts = nowSec ?? Math.floor(Date.now() / 1000);
  const pb = phoneBytes(phone);
  const key = new Uint8Array(T_C_KEY);
  for (let i = 0; i < 6; i++) key[6 + i] = pb[2 + i];
  const k2 = aes(sessionToken, key, true);
  const next = new Uint8Array(16);
  next[1] = 0x0a; next[2] = 0x0a;
  const v = ts + 2;
  next[10] = (v >> 24) & 0xff; next[11] = (v >> 16) & 0xff; next[12] = (v >> 8) & 0xff; next[13] = v & 0xff;
  const part = aes(next, k2, false);
  const out = new Uint8Array(23);
  out[0] = tokenType === 0 ? 0x01 : tokenType === 1 ? 0x11 : 0x21;
  out.set(pb.slice(2, 8), 1);
  out.set(part, 7);
  return Array.from(out).map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type, authorization, apikey, x-client-info',
  'access-control-allow-methods': 'POST, OPTIONS'
};
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json' } });

const toMin = s => { const m = String(s || '').match(/^(\d{1,2}):(\d{2})$/); return m ? +m[1] * 60 + +m[2] : null; };
function nowInIsrael() {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date());
  const get = t => (parts.find(p => p.type === t) || {}).value || '';
  return { day: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday')), minutes: (+get('hour') % 24) * 60 + +get('minute') };
}
function dayAllowed(rule, day) {
  if (rule === 'ימים א׳–ה׳') return day >= 0 && day <= 4;
  if (rule === 'ימים א׳–ו׳') return day >= 0 && day <= 5;
  return true;
}
function hoursAllowed(from, to, n) {
  const a = toMin(from), b = toMin(to);
  if (a == null || b == null) return true;
  return a <= b ? (n >= a && n <= b) : (n >= a || n <= b);
}

async function openGate() {
  const token = Deno.env.get('PALGATE_TOKEN') || '';
  const phone = Deno.env.get('PALGATE_PHONE') || '';
  const type = Number(Deno.env.get('PALGATE_TYPE') || '1');
  const device = Deno.env.get('PALGATE_DEVICE') || '';
  if (!/^[0-9a-fA-F]{32}$/.test(token) || !phone || !device) throw new Error('השער עוד לא מחובר');
  const hex = new Uint8Array(token.match(/../g).map(h => parseInt(h, 16)));
  const res = await fetch('https://api1.pal-es.com/v1/bt/device/' + encodeURIComponent(device) + '/open-gate?outputNum=1', {
    headers: { 'x-bt-token': generateToken(hex, Number(phone), type), 'User-Agent': 'okhttp/4.9.3', Accept: '*/*' }
  });
  if (!res.ok) throw new Error('PalGate ענתה ' + res.status);
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  if (req.method !== 'POST') return reply({ ok: false, msg: 'שיטה לא נתמכת' }, 405);
  let body = {};
  try { body = await req.json(); } catch (e) { /* ריק */ }

  const admin = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });
  const { data: ws } = await admin.from('workspaces').select('id, settings').order('created_at').limit(1).maybeSingle();
  if (!ws) return reply({ ok: false, kind: 'bad', msg: 'המערכת עוד לא הוגדרה', det: 'בעל העסק צריך להיכנס פעם אחת למערכת.' }, 503);

  // ניתוק מהאפליקציה: בעל העסק ניתק את השער. לא פותחים, גם לא ידנית
  if (ws.settings && ws.settings.gateOff) {
    return reply({ ok: false, kind: 'warn', msg: 'השער מנותק מהאפליקציה', det: 'בעל העסק צריך לחבר אותו מחדש במסך שער.' }, 423);
  }

  // מזהה מקוצר של המכשיר המתקשר (גיבוב של הכתובת, לא הכתובת עצמה)
  const rawIp = (req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for') || 'unknown').split(',')[0].trim();
  const ipBuf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('gate-agents|' + rawIp));
  const ip = Array.from(new Uint8Array(ipBuf)).slice(0, 4).map(b => b.toString(16).padStart(2, '0')).join('');

  const log = (agentName, result, note) => admin.from('records').insert({ workspace_id: ws.id, table_name: 'log', data: { agentName, result, when: new Date().toISOString(), note, ip } });

  if (body.manual) {
    const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const { data: u } = await admin.auth.getUser(jwt);
    const email = u && u.user && u.user.email;
    const { data: m } = email ? await admin.from('members').select('role').eq('workspace_id', ws.id).eq('email', email).maybeSingle() : { data: null };
    if (!m || m.role !== 'owner') return reply({ ok: false, kind: 'bad', msg: 'אין הרשאה' }, 403);
    try { await openGate(); } catch (e) { return reply({ ok: false, kind: 'bad', msg: 'לא הצלחתי לפתוח', det: String(e.message || e) }, 502); }
    return reply({ ok: true, msg: 'השער נפתח' });
  }

  const code = String(body.code || '').replace(/\D/g, '');
  if (code.length < 4 || code.length > 6) return reply({ ok: false, kind: 'bad', msg: 'הקוד לא תקין', det: 'צריך 4 עד 6 ספרות.' }, 400);

  // נעילת חירום: בעל העסק סגר את כל הקודים
  if (ws.settings && ws.settings.lockdown) {
    await log('לא מזוהה', 'נדחה', 'נעילת חירום פעילה');
    return reply({ ok: false, kind: 'warn', msg: 'השער נעול כרגע', det: 'פנה לבעל העסק.' }, 423);
  }

  // הגנה מניחושים: מכשיר אחד מקבל 5 ניסיונות שגויים ב-10 דקות, ויש גם תקרה כללית גבוהה
  const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { data: recent } = await admin.from('records').select('data').eq('workspace_id', ws.id).eq('table_name', 'log').gte('created_at', since).limit(500);
  const wrongAll = (recent || []).filter(r => r.data && r.data.result === 'נדחה' && String(r.data.note || '').startsWith('קוד שגוי'));
  if (wrongAll.filter(r => r.data.ip === ip).length >= 5 || wrongAll.length >= 80) return reply({ ok: false, kind: 'warn', msg: 'ניסיונות רבים מדי', det: 'נסה שוב בעוד כמה דקות.' }, 429);

  const { data: agentRows } = await admin.from('records').select('id, data').eq('workspace_id', ws.id).eq('table_name', 'agents');
  const found = (agentRows || []).find(r => r.data && String(r.data.code || '').trim() === code);
  const agent = found && found.data;
  if (!agent) { await log('לא מזוהה', 'נדחה', 'קוד שגוי: ' + code); return reply({ ok: false, kind: 'bad', msg: 'הקוד לא נכון', det: 'בדוק שוב, או פנה למי שנתן לך אותו.' }); }
  if (agent.status !== 'פעיל') { await log(agent.name, 'נדחה', 'הקוד ' + agent.status); return reply({ ok: false, kind: 'bad', msg: 'הקוד לא פעיל כרגע', det: 'פנה למי שנתן לך אותו.' }); }
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
  if (agent.until && String(agent.until).slice(0, 10) < today) { await log(agent.name, 'נדחה', 'הקוד פג תוקף (' + String(agent.until).slice(0, 10) + ')'); return reply({ ok: false, kind: 'bad', msg: 'הקוד פג תוקף', det: 'פנה למי שנתן לך אותו.' }); }
  const n = nowInIsrael();
  if (!dayAllowed(agent.days, n.day) || !hoursAllowed(agent.from, agent.to, n.minutes)) {
    await log(agent.name, 'מחוץ לשעות', 'מותר ' + (agent.days || '') + ' ' + (agent.from || '') + '–' + (agent.to || ''));
    return reply({ ok: false, kind: 'warn', msg: 'עכשיו לא בשעות שלך', det: 'מותר ' + (agent.days || 'כל הימים') + ', ' + (agent.from || '') + '–' + (agent.to || '') });
  }
  try { await openGate(); } catch (e) {
    await log(agent.name, 'נדחה', 'תקלה בפתיחה: ' + String(e.message || e));
    return reply({ ok: false, kind: 'bad', msg: 'לא הצלחתי לפתוח את השער', det: 'נסה שוב, ואם זה חוזר, התקשר לבעל העסק.' }, 502);
  }
  await log(agent.name, 'נפתח', agent.oneTime ? 'דף הסוכנים (קוד חד-פעמי, נפסל)' : 'דף הסוכנים');
  if (agent.oneTime) await admin.from('records').update({ data: { ...agent, status: 'מושהה' }, updated_at: new Date().toISOString() }).eq('id', found.id);
  return reply({ ok: true, msg: 'השער נפתח, ' + String(agent.name).split(' ')[0], det: 'נסיעה טובה.' });
});
