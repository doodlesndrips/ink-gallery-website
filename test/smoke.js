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
    check('home Instagram section renders image tiles with local /ig/ paths', r.text.includes('class="ig-tile"') && r.text.includes('src="/ig/ig-1.jpg"') && r.text.includes('src="/ig/ig-8.jpg"') && !r.text.includes('scontent.cdninstagram.com'));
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

    /* hero CTA order: Our Events / Become a Patron / Book a table / Order Graff Caff */
    r = await get('/');
    const hb = r.text.indexOf('hero-btns');
    const heroSeg = hb >= 0 ? r.text.slice(hb, hb + 700) : '';
    check('hero CTA order has Become a Patron second', heroSeg.indexOf('Our Events') >= 0 && heroSeg.indexOf('Our Events') < heroSeg.indexOf('Become a Patron') && heroSeg.indexOf('Become a Patron') < heroSeg.indexOf('Book a table') && heroSeg.indexOf('Book a table') < heroSeg.indexOf('Order Graff Caff'));
    check('Become a Patron hero button links to /patrons', heroSeg.includes('href="/patrons">Become a Patron'));

    /* merch: holding state with zero products, nav link, Printful note */
    r = await get('/merch');
    check('merch page renders holding state with no products', r.status === 200 && r.text.includes('Merch is coming') && r.text.includes('tees and hoodies'));
    check('merch page states Printful UK fulfilment', r.text.includes('Printful') && r.text.includes('Wolverhampton') && r.text.includes('no stock is held'));
    check('merch linked in nav', r.text.includes('href="/merch"'));

    /* merch staff CRUD: auth gate, create, rendering rules, edit, delete */
    j = await post('/api/staff/merch', { name: 'Nope', price: 10 });
    check('staff merch refused without token', j.status === 401);
    j = await post('/api/staff/merch', { name: 'ink. Logo Tee', price: 25, category: 'Tee', description: 'Black tee, pink logo.' }, { 'x-staff-token': tok });
    check('staff can add a merch product', j.status === 200);
    r = await get('/merch');
    check('product with no buy link shows at-the-bar fallback, no dead button', r.text.includes('ink. Logo Tee') && r.text.includes('£25') && r.text.includes('Available at the bar') && !r.text.includes('Buy on Printful'));
    check('holding section gone once a product is live', !r.text.includes('Merch is coming'));
    let sd = await fetch(BASE + '/api/staff/data', { headers: { 'x-staff-token': tok } }).then(x => x.json());
    const tee = (sd.merch || []).find(p => p.name === 'ink. Logo Tee');
    check('staff data includes merch records', !!tee);
    j = await post('/api/staff/merch', { id: tee.id, name: 'ink. Logo Tee', price: 25, category: 'Tee', description: 'Black tee, pink logo.', printfulUrl: 'https://www.printful.com/product/test-tee' }, { 'x-staff-token': tok });
    r = await get('/merch');
    check('product with Printful link shows Buy on Printful', j.status === 200 && r.text.includes('Buy on Printful') && r.text.includes('printful.com/product/test-tee'));
    j = await post('/api/staff/merch', { name: 'ink. Hoodie', price: 45, category: 'Hoodie', soldOut: true, printfulUrl: 'https://www.printful.com/product/test-hoodie' }, { 'x-staff-token': tok });
    r = await get('/merch');
    check('sold-out product shows badge and no buy button', r.text.includes('ink. Hoodie') && r.text.includes('Sold out') && !r.text.includes('printful.com/product/test-hoodie'));
    j = await post('/api/staff/merch', { name: 'Hidden Cap', price: 20, category: 'Cap', active: false }, { 'x-staff-token': tok });
    r = await get('/merch');
    check('inactive product is not shown publicly', j.status === 200 && !r.text.includes('Hidden Cap'));
    sd = await fetch(BASE + '/api/staff/data', { headers: { 'x-staff-token': tok } }).then(x => x.json());
    const hoodie = (sd.merch || []).find(p => p.name === 'ink. Hoodie');
    j = await post('/api/staff/merch', { id: hoodie.id, delete: true }, { 'x-staff-token': tok });
    r = await get('/merch');
    check('deleted product disappears from merch page', j.status === 200 && !r.text.includes('ink. Hoodie'));

    /* ads fallback: enabled with no stored slotId renders the fallback unit
       (9314094562) once consent is accepted; staff slot overrides; clearing
       the staff field falls back again; no consent -> no ad code at all */
    j = await post('/api/staff/ads', { enabled: true, clientId: 'ca-pub-5391260860854460', slotId: '' }, { 'x-staff-token': tok });
    check('staff can enable ads with the slot field cleared', j.status === 200 && j.json.ads.slotId === '');
    r = await get('/directory', { cookie: 'ink_consent=accepted' });
    check('directory renders fallback AdSense slot 9314094562 with consent accepted', r.text.includes('class="adsbygoogle"') && r.text.includes('data-ad-slot="9314094562"') && r.text.includes('data-ad-client="ca-pub-5391260860854460"'));
    r = await get('/directory');
    check('ads stay consent-gated: no adsbygoogle without consent', !r.text.includes('class="adsbygoogle"'));
    j = await post('/api/staff/ads', { enabled: true, clientId: 'ca-pub-5391260860854460', slotId: '1234567890' }, { 'x-staff-token': tok });
    r = await get('/directory', { cookie: 'ink_consent=accepted' });
    check('staff slot ID overrides the fallback', r.text.includes('data-ad-slot="1234567890"') && !r.text.includes('data-ad-slot="9314094562"'));
    j = await post('/api/staff/ads', { enabled: true, clientId: 'ca-pub-5391260860854460', slotId: '' }, { 'x-staff-token': tok });
    r = await get('/directory', { cookie: 'ink_consent=accepted' });
    check('clearing the staff slot falls back to 9314094562 again', r.text.includes('data-ad-slot="9314094562"'));
    j = await post('/api/staff/ads', { enabled: false, clientId: '', slotId: '' }, { 'x-staff-token': tok });
    check('ads settings restored to off afterwards', j.status === 200 && j.json.ads.enabled === false);

    /* staff page served + noindex */
    const staffPage = await fetch(BASE + '/staff');
    check('staff page served with noindex', staffPage.status === 200 && (staffPage.headers.get('x-robots-tag') || '').includes('noindex'));
  } finally {
    srv.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
    /* the app writes data.json next to server.js in local mode — remove the test one */
    try { fs.unlinkSync(path.join(__dirname, '..', 'data.json')); } catch(e){}
  }

  /* ---- phase 2: live-data fixes against an "old" persisted state.
     Each boot writes a crafted data.json first (a state document from
     before the image tiles / ads switch), boots on the same port, checks
     the rendered pages, then removes the file again. ---- */
  const appRoot = path.join(__dirname, '..');
  const dataFile = path.join(appRoot, 'data.json');
  const get2 = async (p, headers) => { const r = await fetch(BASE + p, { headers }); return { status: r.status, text: await r.text() }; };
  const bootWith = async (extraEnv, stored) => {
    fs.writeFileSync(dataFile, JSON.stringify(stored));
    const e = { ...process.env, PORT: String(PORT), PUBLIC_BASE_URL: BASE, SESSION_SECRET: 'test-secret', IMPORT_TOKEN: 'test-import-token', DIRECTORY_AUTO_REFRESH: '0', ...extraEnv };
    delete e.DATABASE_URL;
    if (!('ADS_ENABLED' in extraEnv)) delete e.ADS_ENABLED;
    const s = spawn('node', ['server.js'], { cwd: appRoot, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
    s.stderr.on('data', d => process.stderr.write('[server2] ' + d));
    let ok = false;
    for (let i = 0; i < 50 && !ok; i++){
      try { const r = await fetch(BASE + '/healthz'); ok = r.ok; } catch(err){ await new Promise(r => setTimeout(r, 200)); }
    }
    return { srv: s, up: ok };
  };
  const killAndClean = async s => { s.kill(); await new Promise(r => setTimeout(r, 300)); try { fs.unlinkSync(dataFile); } catch(e){} };
  const oldState = () => {
    const eventsSeed = JSON.parse(fs.readFileSync(path.join(appRoot, 'src', 'events-seed.json'), 'utf8'));
    const directorySeed = JSON.parse(fs.readFileSync(path.join(appRoot, 'src', 'directory-seed.json'), 'utf8'));
    const igSeed = JSON.parse(fs.readFileSync(path.join(appRoot, 'src', 'instagram-seed.json'), 'utf8'));
    const oldIg = JSON.parse(JSON.stringify(igSeed));
    for (const p of oldIg.posts) delete p.image;                    /* pre-tiles stored posts: no image fields */
    oldIg.posts[2].permalink = oldIg.posts[2].permalink + 'embed/'; /* one in the old /embed/ permalink form */
    return { events: eventsSeed.events, regulars: eventsSeed.regulars, hours: eventsSeed.hours,
      directory: directorySeed, directoryUpdatedAt: '22 December 2026', merch: [], instagram: oldIg,
      enquiries: [], bookings: [], loyaltyMembers: [], stampLog: [], patronSubscriptions: [], coffeeVouchers: [],
      settings: { staffPinHash: '', stripe: { enabled: false, mode: 'test', publishableKey: '', supporterLink: '', regularLink: '', vipLink: '', portalLink: '' },
        ads: { enabled: false, clientId: 'ca-pub-5391260860854460', slotId: '' } } };
  };

  await new Promise(r => setTimeout(r, 500)); /* let the phase-1 server release the port */
  let b = await bootWith({}, oldState());
  check('phase 2 boots with an old persisted state', b.up);
  let r2 = await get2('/');
  check('stored post without image field renders an image tile after seed backfill', r2.text.includes('class="ig-tile"') && r2.text.includes('src="/ig/ig-1.jpg"') && r2.text.includes('src="/ig/ig-8.jpg"'));
  check('backfill matches a stored /embed/ permalink to its seed image', r2.text.includes('src="/ig/ig-3.jpg"'));
  await killAndClean(b.srv);

  b = await bootWith({ ADS_ENABLED: 'true' }, oldState());
  r2 = await get2('/directory', { cookie: 'ink_consent=accepted' });
  check('ADS_ENABLED=true env wins over stored ads.enabled=false (fallback slot renders)', r2.text.includes('class="adsbygoogle"') && r2.text.includes('data-ad-slot="9314094562"'));
  await killAndClean(b.srv);

  b = await bootWith({}, oldState());
  r2 = await get2('/directory', { cookie: 'ink_consent=accepted' });
  check('ADS_ENABLED absent + stored ads.enabled=false renders no ad unit', !r2.text.includes('class="adsbygoogle"'));
  await killAndClean(b.srv);

  console.log(failures ? `\n${failures} FAILURES` : '\nALL PASS');
  process.exit(failures ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
