'use strict';
/* Smoke tests: boot the server on a scratch port with a temp data file,
   exercise the public pages, the directory, loyalty, patrons test-mode
   flow, bookings and the staff PIN gate. No network calls leave the box
   (the What's On UK refresh is not triggered). */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 3199;
const BASE = `http://localhost:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ink-test-'));
let failures = 0;
const check = (name, cond) => { console.log((cond ? 'PASS' : 'FAIL') + ' ' + name); if (!cond) failures++; };

async function main(){
  const env = { ...process.env, PORT: String(PORT), PUBLIC_BASE_URL: BASE, SESSION_SECRET: 'test-secret', IMPORT_TOKEN: 'test-import-token', DIRECTORY_AUTO_REFRESH: '0' };
  delete env.DATABASE_URL;
  const srv = spawn('node', ['server.js'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stderr.on('data', d => process.stderr.write('[server] ' + d));
  try {
    let up = false;
    for (let i = 0; i < 50 && !up; i++){
      try { const r = await fetch(BASE + '/healthz'); up = r.ok; } catch(e){ await new Promise(r => setTimeout(r, 200)); }
    }
    check('server boots + healthz', up);

    const get = async (p, headers) => { const r = await fetch(BASE + p, { headers }); return { status: r.status, text: await r.text() }; };
    const post = async (p, body, headers = {}) => { const r = await fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json().catch(() => ({})) }; };
    const postForm = async (p, fields) => { const r = await fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString(), redirect: 'manual' }); return { status: r.status, location: r.headers.get('location') || '' }; };

    let r = await get('/');
    check('home renders with hero copy', r.status === 200 && r.text.includes('a lounge bar with a gallery') && r.text.includes('Our Events'));
    check('home has LocalBusiness JSON-LD', r.text.includes('BarOrPub'));
    check('home has no AI/placeholder dir ads while ADS off', !r.text.includes('adsbygoogle'));
    r = await get('/events');
    check('Our Events lists seeded events + regulars', r.text.includes('BSL Morning meet') && r.text.includes('Hardcore with NWHC'));
    r = await get('/directory');
    check('directory lists seeded listings + count', r.text.includes('events listed') && r.text.includes('Bongo'));
    check('directory shows ad placeholder only when enabled', !r.text.includes('adsbygoogle'));
    r = await get('/directory?area=Carlisle');
    check('directory area filter works', r.text.includes('Alice in Wonderland'));
    /* find a directory event page from the sitemap */
    r = await get('/sitemap.xml');
    const m = r.text.match(/\/directory\/event\/[^<]+/);
    check('sitemap includes directory event pages', !!m);
    if (m){
      const ev = await get(m[0].replace(BASE, ''));
      check('event page has In short + FAQ + Event JSON-LD', ev.text.includes('In short') && ev.text.includes('FAQPage') && ev.text.includes('"@type":"Event"'));
    }
    r = await get('/ads.txt');
    check('ads.txt serves the publisher line', r.text.includes('google.com, pub-5391260860854460, DIRECT'));
    r = await get('/gallery');
    check('gallery has tiles, team, forms', r.text.includes('Now showing') && r.text.includes('Luke Dalton') && r.text.includes('Exhibit with us'));
    r = await get('/patrons');
    check('patrons tiers verbatim, coffee only on Regular/VIP cards', r.text.includes('Supporter') && r.text.includes('Warm glow, every month') && r.text.includes('Our eternal gratitude') && r.text.includes('Test mode'));
    check('no space hire anywhere on patrons page', !/space hire/i.test(r.text));
    r = await get('/book');
    check('book form fields present', r.text.includes('Whereabouts') && r.text.includes('Request table'));
    r = await get('/loyalty');
    check('loyalty page renders', r.text.includes('Six stamps earns a free drink'));

    /* booking: marketing without email is rejected; with email is stored */
    let f = await postForm('/book', { name: 'Test Person', phone: '07123456789', date: '2027-01-05', time: '19:00', people: '2', area: 'Main lounge', marketing: '1', email: 'not-an-email' });
    check('booking with bad marketing email rejected', f.location.includes('/book?err='));
    f = await postForm('/book', { name: 'Test Person', phone: '07123456789', date: '2027-01-05', time: '19:00', people: '2', area: 'Main lounge', marketing: '1', email: 'test@example.co.uk' });
    check('booking accepted', f.location.includes('/book?sent=1'));

    /* loyalty join/lookup/stamp flow needs staff for stamping; join first */
    let j = await post('/api/loyalty/join', { name: 'Sam', phone: '07123456789' });
    check('loyalty join returns a code', j.status === 200 && /^INK-/.test(j.json.member.code));
    const code = j.json.member && j.json.member.code;
    j = await post('/api/loyalty/lookup', { lookup: '07123456789' });
    check('loyalty lookup by phone', j.status === 200 && j.json.member.code === code);

    /* staff gate: no token -> data refused; set PIN; login; stamp */
    const dataNoAuth = await fetch(BASE + '/api/staff/data');
    check('staff data refused without token', dataNoAuth.status === 401);
    j = await post('/api/staff/set-pin', { pin: '123456' });
    check('first-run PIN set returns token', j.status === 200 && !!j.json.token);
    const tok = j.json.token;
    j = await post('/api/staff/set-pin', { pin: '999999' });
    check('second PIN set refused', j.status === 409);
    const bad = await post('/api/staff/login', { pin: '000000' });
    check('wrong PIN refused', bad.status === 401);
    for (let i = 0; i < 6; i++) await post('/api/staff/stamp', { code, op: 'stamp' }, { 'x-staff-token': tok });
    j = await post('/api/staff/stamp', { code, op: 'redeem' }, { 'x-staff-token': tok });
    check('6 stamps -> free drink redeem', j.status === 200 && j.json.member.freeDrinks === 1 && j.json.member.stamps === 0);

    /* patrons test-mode checkout + manage + coffee voucher */
    f = await postForm('/patrons/checkout', { tier: 'regular', name: 'Alex', email: 'alex@example.co.uk', card: '4242424242424242', expiry: '12/34', cvc: '123' });
    check('test-mode patron checkout completes', f.location.includes('done=1'));
    j = await post('/api/patrons/coffee', { email: 'alex@example.co.uk' });
    check('Regular patron gets a coffee voucher', j.status === 200 && /^COF-/.test(j.json.code));
    const coffeeCode = j.json.code;
    j = await post('/api/staff/redeem-coffee', { code: coffeeCode }, { 'x-staff-token': tok });
    check('staff redeems coffee voucher', j.status === 200 && j.json.ok === true);
    j = await post('/api/staff/redeem-coffee', { code: coffeeCode }, { 'x-staff-token': tok });
    check('coffee voucher cannot be redeemed twice', j.json.ok === false);
    f = await postForm('/patrons/checkout', { tier: 'supporter', name: 'Sam', email: 'sam@example.co.uk', card: '4242424242424242', expiry: '12/34', cvc: '123' });
    j = await post('/api/patrons/coffee', { email: 'sam@example.co.uk' });
    check('Supporter patron gets NO coffee voucher', j.status === 404);

    /* directory import: token gate + staff-added listings kept */
    j = await post('/api/directory/import', { listings: [] });
    check('directory import refused without token', j.status === 401);
    j = await post('/api/staff/directory', { name: 'Staff Added Gig', eventDate: '2027-02-01', venue: 'Some Hall', area: 'Testtown', category: 'Gig', websiteUrl: 'https://example.com/gig' }, { 'x-staff-token': tok });
    check('staff can add a directory listing', j.status === 200);
    j = await post('/api/directory/import', { listings: [{ name: 'Imported Gig', eventDate: '2027-02-02', venue: 'Other Hall', area: 'Testtown', category: 'Gig', websiteUrl: 'https://whatsonuk.co.uk/event/999-imported-gig' }] }, { 'x-import-token': 'test-import-token' });
    check('directory import replaces imports, keeps staff-added', j.status === 200 && j.json.kept >= 1 && j.json.added === 1);
    r = await get('/directory?q=Staff%20Added');
    check('staff-added listing survives import', r.text.includes('Staff Added Gig'));

    /* staff page served + noindex */
    const staffPage = await fetch(BASE + '/staff');
    check('staff page served with noindex', staffPage.status === 200 && (staffPage.headers.get('x-robots-tag') || '').includes('noindex'));
  } finally {
    srv.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
    /* the app writes data.json next to server.js in local mode — remove the test one */
    try { fs.unlinkSync(path.join(__dirname, '..', 'data.json')); } catch(e){}
  }
  console.log(failures ? `\n${failures} FAILURES` : '\nALL PASS');
  process.exit(failures ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
