'use strict';
/* ink. Art Gallery & Lounge — the new inkgallery.co.uk (replaces Wix).
   Production build of the ink-gallery prototype Space: same content, pages
   and data, as a deployable Express app. SSR for SEO/AEO. Postgres on
   Render; JSON file locally. No AI images — Rob's own logo/artwork,
   licensed photos, or typography/pattern treatments only. */
const express = require('express');
const compression = require('compression');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const BASE = (process.env.PUBLIC_BASE_URL || 'https://inkgallery.co.uk').replace(/\/$/, '');
const WOU_BASE = (process.env.WHATS_ON_UK_BASE || 'https://whatsonuk.co.uk').replace(/\/$/, '');
const SESSION_SECRET = process.env.SESSION_SECRET || 'dev-only-secret-change-me';
const IMPORT_TOKEN = process.env.IMPORT_TOKEN || '';
/* AdSense: publisher ca-pub-5391260860854460. ADS_ENABLED=false hides every
   slot site-wide (nothing rendered, script never loads) until Rob confirms
   the account status and flips it on. For `enabled`, the ADS_ENABLED env
   var wins whenever it is set (the stored staff setting only applies when
   the env var is absent) — a state document persisted earlier must not
   override the host-level switch. Publisher and slot IDs resolve the other
   way: staff setting first (Staff → Events Directory & Ads), then env
   (ADSENSE_CLIENT_ID / ADSENSE_SLOT_ID), then a code-level fallback to the
   account's existing directory/What's On display unit (9314094562) — so
   ads switched on with no slot saved still render, and clearing the staff
   field falls back instead of silently breaking the slots. */
const ADSENSE_ENV = (process.env.ADSENSE_CLIENT_ID || 'ca-pub-5391260860854460').trim();
const ADSENSE_SLOT_ENV = (process.env.ADSENSE_SLOT_ID || '').trim();
const ADSENSE_SLOT_FALLBACK = '9314094562';
const ADS_ENABLED_ENV = /^(1|true|yes|on)$/i.test((process.env.ADS_ENABLED || '').trim());
const GA_MEASUREMENT_ID = (process.env.GA_MEASUREMENT_ID || '').trim();

const VENUE = {
  name: 'ink. Art Gallery & Lounge',
  address: '7 Abergele Road, Colwyn Bay LL29 7RS',
  street: '7 Abergele Road', town: 'Colwyn Bay', postcode: 'LL29 7RS',
  phoneDisplay: '01492 702203', phoneHref: 'tel:+441492702203',
  instagram: 'https://www.instagram.com/ink.gallery.wales/',
  graffUrl: 'https://thegraffcaff.co.uk',
  directionsUrl: 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent('ink. Art Gallery & Lounge, 7 Abergele Road, Colwyn Bay LL29 7RS')
};
const OG_IMAGE = BASE + '/og-image.png';

/* Patron tiers — verbatim from the prototype. Free monthly coffee is a
   Regular + VIP perk ONLY. No space hire anywhere on the site. */
const PATRON_TIERS = [
  { id: 'supporter', name: 'Supporter', price: 2, color: 'cyan', scrawl: 'keep the lights pink',
    perks: ['Early word on gigs and exhibitions', 'Patron-only updates', 'Warm glow, every month'] },
  { id: 'regular', name: 'Regular', price: 10, color: 'pink', scrawl: 'the sweet spot',
    perks: ['Everything in Supporter', 'Early ticket access', 'Free coffee every month', 'First dibs on market stalls'] },
  { id: 'vip', name: 'VIP', price: 50, color: 'yellow', scrawl: 'all in, legend status',
    perks: ['Everything in Regular', 'Free coffee every month', 'Free gig entry (VIP nights)', 'Guest-list priority', 'Our eternal gratitude'] }
];
const tierById = id => PATRON_TIERS.find(t => t.id === id) || null;

/* ---------- storage: one state document (Postgres JSONB or local file),
   the same load/save pattern as The Graff Caff app. ---------- */
let pool = null;
if (process.env.DATABASE_URL) { const { Pool } = require('pg'); pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL) ? false : { rejectUnauthorized: false } }); }
const DATA_FILE = path.join(__dirname, 'data.json');
let state = null;
let saveTimer = null;

function seedState(){
  const eventsSeed = JSON.parse(fs.readFileSync(path.join(__dirname, 'src', 'events-seed.json'), 'utf8'));
  const directorySeed = JSON.parse(fs.readFileSync(path.join(__dirname, 'src', 'directory-seed.json'), 'utf8'));
  const igSeed = JSON.parse(fs.readFileSync(path.join(__dirname, 'src', 'instagram-seed.json'), 'utf8'));
  return {
    events: eventsSeed.events, regulars: eventsSeed.regulars, hours: eventsSeed.hours,
    directory: directorySeed, directoryUpdatedAt: '22 December 2026',
    merch: [],
    instagram: igSeed,
    enquiries: [], bookings: [], loyaltyMembers: [], stampLog: [],
    patronSubscriptions: [], coffeeVouchers: [],
    settings: {
      staffPinHash: '',
      stripe: { enabled: false, mode: 'test', publishableKey: '', supporterLink: '', regularLink: '', vipLink: '', portalLink: '' },
      ads: { enabled: ADS_ENABLED_ENV, clientId: ADSENSE_ENV, slotId: '' }
    }
  };
}
/* Instagram image backfill: a state document persisted before the image
   tiles shipped holds posts with no `image` field, and the stored document
   wins over the seed, so the homepage would keep rendering text-only
   cards. On load, copy the `image` from the seed post with the same
   permalink into any stored post that lacks one (an old stored permalink
   may carry a trailing "/embed/", so both sides are normalised before
   comparing). No other stored field is touched and no posts are added or
   removed; the merge lives in the in-memory state and persists on the
   next state save. */
const normIgPermalink = u => String(u || '').trim().replace(/\/embed\/?$/, '').replace(/\/+$/, '');
function backfillInstagramImages(doc){
  try {
    const posts = doc && doc.instagram && doc.instagram.posts;
    if (!Array.isArray(posts) || !posts.some(p => p && !p.image)) return;
    const igSeed = JSON.parse(fs.readFileSync(path.join(__dirname, 'src', 'instagram-seed.json'), 'utf8'));
    const byPermalink = new Map();
    for (const sp of igSeed.posts || []){ const k = normIgPermalink(sp && sp.permalink); if (k && sp.image) byPermalink.set(k, sp.image); }
    for (const p of posts){ if (p && !p.image){ const img = byPermalink.get(normIgPermalink(p.permalink)); if (img) p.image = img; } }
  } catch(e){ /* seed unreadable — leave the stored posts exactly as they are */ }
}
async function loadState(){
  if (state) return state;
  if (pool){
    await pool.query('CREATE TABLE IF NOT EXISTS app_state(id INT PRIMARY KEY, doc JSONB NOT NULL)');
    const q = await pool.query('SELECT doc FROM app_state WHERE id=1');
    if (q.rows.length) { state = q.rows[0].doc; backfillInstagramImages(state); return state; }
    state = seedState();
    await pool.query('INSERT INTO app_state(id, doc) VALUES(1, $1)', [JSON.stringify(state)]);
    return state;
  }
  try { state = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); backfillInstagramImages(state); }
  catch(e){ state = seedState(); saveState(); }
  return state;
}
function saveState(){
  if (pool){
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { pool.query('UPDATE app_state SET doc=$1 WHERE id=1', [JSON.stringify(state)]).catch(()=>{}); }, 50);
  } else {
    try { fs.writeFileSync(DATA_FILE, JSON.stringify(state)); } catch(e){}
  }
}

/* ---------- helpers ---------- */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const slugify = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
function isoDate(v){
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date){ if (isNaN(v.getTime())) return null; const p = n => String(n).padStart(2, '0'); return `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())}`; }
  const m = String(v).trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/);
  if (m){ const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])); return (d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3]) ? `${m[1]}-${m[2]}-${m[3]}` : null; }
  return null;
}
const todayLondon = () => { const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()); const g = t => parts.find(x => x.type === t).value; return `${g('year')}-${g('month')}-${g('day')}`; };
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
function fmtDate(iso){ const s = isoDate(iso); if (!s) return ''; return new Date(s + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }); }
function fmtDateLong(iso){ const s = isoDate(iso); if (!s) return ''; return new Date(s + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }); }
function fmtTime(t){ if (!t) return ''; const m = String(t).match(/^(\d{1,2}):(\d{2})/); if (!m) return String(t); let h = +m[1]; const ap = h >= 12 ? 'pm' : 'am'; h = h % 12 || 12; return m[2] === '00' ? `${h}${ap}` : `${h}.${m[2]}${ap}`; }
function fmtHoursRow(h){
  if (h.closed) return 'Closed';
  const o = fmtTime(h.open), c = h.close === '00:00' ? 'midnight' : fmtTime(h.close);
  return `${o} – ${c}`;
}
/* Open-now status from the hours table (Europe/London). */
function openStatus(hours){
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', weekday: 'long', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(now);
  const g = t => parts.find(x => x.type === t).value;
  const dayName = g('weekday');
  const mins = (+g('hour')) * 60 + (+g('minute'));
  const row = hours.find(h => h.day === dayName);
  if (!row || row.closed) return { open: false, label: 'Closed today' };
  const [oh, om] = row.open.split(':').map(Number);
  let [ch, cm] = row.close.split(':').map(Number);
  const openM = oh * 60 + om, closeM = (ch === 0 ? 24 * 60 : ch * 60 + cm);
  if (mins >= openM && mins < closeM) return { open: true, label: `Open now · till ${row.close === '00:00' ? 'midnight' : fmtTime(row.close)}` };
  if (mins < openM) return { open: false, label: `Opens ${fmtTime(row.open)} today` };
  return { open: false, label: 'Closed now' };
}
function cleanUrl(v){
  if (typeof v !== 'string') return '';
  const s = v.trim();
  if (!s || s.length > 2000 || /[\s"'<>]/.test(s)) return '';
  try { const u = new URL(s); if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''; if (u.username || u.password) return ''; return u.href; }
  catch(e){ return ''; }
}
const validEmail = s => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(s || '').trim());
const consentOf = req => { const m = /(?:^|;\s*)ink_consent=(accepted|rejected)/.exec(req.headers.cookie || ''); return m ? m[1] : 'none'; };

/* ---------- SEO / AEO helpers (directory event pages) ---------- */
function londonOffset(iso){
  try {
    const name = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', timeZoneName: 'longOffset' }).formatToParts(new Date(iso + 'T12:00:00Z')).find(p => p.type === 'timeZoneName').value;
    const m = name.match(/GMT([+-]\d{2}:\d{2})?/);
    return m && m[1] ? m[1] : '+00:00';
  } catch(e){ return '+00:00'; }
}
function priceOfferFromNote(note){
  if (!note) return null;
  if (/free entry/i.test(note)) return { '@type': 'Offer', price: '0', priceCurrency: 'GBP', availability: 'https://schema.org/InStock' };
  const m = String(note).match(/£\s*(\d+(?:\.\d{1,2})?)/);
  if (!m) return null;
  return { '@type': 'Offer', price: m[1], priceCurrency: 'GBP', availability: 'https://schema.org/InStock' };
}
const dirSlug = l => `${l.id}-${slugify(l.name) || 'event'}`;
const dirPath = l => `/directory/event/${dirSlug(l)}`;
function dirEventLd(l){
  const offer = priceOfferFromNote(l.note);
  const start = l.eventTime ? `${l.eventDate}T${l.eventTime}:00${londonOffset(l.eventDate)}` : l.eventDate;
  return { '@type': 'Event', name: l.name, startDate: start,
    eventStatus: 'https://schema.org/EventScheduled', eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    location: { '@type': 'Place', name: l.venue || l.area, address: { '@type': 'PostalAddress', streetAddress: l.address || undefined, addressLocality: l.area || undefined, addressCountry: 'GB' } },
    ...(l.blurb ? { description: l.blurb } : {}), ...(l.imageUrl ? { image: l.imageUrl } : { image: OG_IMAGE }),
    url: BASE + dirPath(l),
    ...(offer ? { offers: { ...offer, ...(l.websiteUrl ? { url: l.websiteUrl } : {}) }, isAccessibleForFree: offer.price === '0' } : {}),
    ...(l.websiteUrl && /whatsonuk\.co\.uk/.test(l.websiteUrl) ? { organizer: { '@type': 'Organization', name: "What's On UK", url: l.websiteUrl } } : {}) };
}
function dirFaqs(l){
  const faqs = [];
  faqs.push({ q: `When is ${l.name}?`, a: `${fmtDateLong(l.eventDate)}${l.eventTime ? ` at ${fmtTime(l.eventTime)}` : ''}.${l.note ? ' ' + l.note : ''}` });
  faqs.push({ q: `Where is ${l.name}?`, a: `${l.venue ? l.venue + ', ' : ''}${l.area || ''}${l.address ? ' — ' + l.address : ''}.` });
  const offer = priceOfferFromNote(l.note);
  faqs.push({ q: `How much is ${l.name}?`, a: offer ? (offer.price === '0' ? 'Free entry.' : `Tickets from £${offer.price}. See the listing for full prices.`) : (l.note ? l.note : 'See the event listing for ticket details.') });
  if (l.websiteUrl) faqs.push({ q: `Where do I get tickets or more info for ${l.name}?`, a: `Through the event's listing page: ${l.websiteUrl}` });
  return faqs;
}
function dirInShort(l){
  const bits = [`${l.name} is a ${String(l.category || 'event').toLowerCase()} event`];
  if (l.venue) bits.push(`at ${l.venue}${l.area ? ', ' + l.area : ''}`);
  bits.push(`on ${fmtDateLong(l.eventDate)}${l.eventTime ? ` at ${fmtTime(l.eventTime)}` : ''}`);
  let s = bits.join(' ') + '.';
  if (l.note) s += ' ' + l.note + (/\.$/.test(l.note) ? '' : '.');
  return s;
}
function ownEventLd(e){
  const start = e.startTime ? `${e.date}T${e.startTime}:00${londonOffset(e.date)}` : e.date;
  const end = e.endTime ? `${e.date}T${e.endTime === '00:00' ? '23:59' : e.endTime}:00${londonOffset(e.date)}` : undefined;
  const offer = e.priceNote ? priceOfferFromNote(e.priceNote) : null;
  return { '@type': 'Event', name: e.title, startDate: start, ...(end ? { endDate: end } : {}),
    eventStatus: 'https://schema.org/EventScheduled', eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    location: { '@type': 'Place', name: VENUE.name, address: { '@type': 'PostalAddress', streetAddress: VENUE.street, addressLocality: VENUE.town, postalCode: VENUE.postcode, addressCountry: 'GB' } },
    ...(e.blurb ? { description: e.blurb } : {}), image: OG_IMAGE, url: BASE + '/events',
    ...(offer ? { offers: offer, isAccessibleForFree: offer.price === '0' } : {}),
    organizer: { '@type': 'Organization', name: VENUE.name, url: BASE + '/' } };
}
function localBusinessLd(hours){
  return { '@type': 'BarOrPub', '@id': BASE + '/#venue', name: VENUE.name, url: BASE + '/',
    telephone: '+44 1492 702203', image: OG_IMAGE, logo: BASE + '/ink-logo.png', priceRange: '£',
    address: { '@type': 'PostalAddress', streetAddress: VENUE.street, addressLocality: VENUE.town, postalCode: VENUE.postcode, addressCountry: 'GB' },
    sameAs: [VENUE.instagram, VENUE.graffUrl],
    openingHoursSpecification: hours.filter(h => !h.closed).map(h => ({ '@type': 'OpeningHoursSpecification', dayOfWeek: 'https://schema.org/' + h.day, opens: h.open, closes: h.close === '00:00' ? '23:59' : h.close })) };
}

/* ---------- ads ---------- */
function adsConfig(){
  const stored = (state.settings && state.settings.ads) || {};
  /* enabled: the ADS_ENABLED env var wins whenever it is set (to any
     value) — it is the switch flipped on the host, and a state document
     persisted before it was set must not override it. The stored staff
     setting only applies when the env var is absent entirely.
     clientId / slotId keep the stored → env → code-fallback chain. */
  const enabled = process.env.ADS_ENABLED !== undefined ? ADS_ENABLED_ENV : !!stored.enabled;
  return { enabled, clientId: stored.clientId || ADSENSE_ENV,
    slotId: stored.slotId || ADSENSE_SLOT_ENV || ADSENSE_SLOT_FALLBACK };
}
function adSlotHtml(req, cls = ''){
  const cfg = adsConfig();
  if (!cfg.enabled) return ''; /* slots hidden site-wide until switched on */
  if (cfg.clientId && cfg.slotId && consentOf(req) === 'accepted')
    return `<div class="ad ${cls}"><span>Advertisement</span><ins class="adsbygoogle" style="display:block" data-ad-client="${esc(cfg.clientId)}" data-ad-slot="${esc(cfg.slotId)}" data-ad-format="auto" data-full-width-responsive="true"></ins><script>(adsbygoogle=window.adsbygoogle||[]).push({});</script></div>`;
  return `<div class="ad placeholder ${cls}"><span>Advertisement</span></div>`;
}

/* ---------- layout ---------- */
const NAV = [['Our Events', '/events'], ['Events Directory', '/directory'], ['Gallery', '/gallery'], ['Merch', '/merch'], ['Loyalty', '/loyalty'], ['Book', '/book'], ['Patron', '/patrons'], ['Visit', '/visit']];
function layout(req, { title, desc, path: p, body, jsonLd, robots, noTag }){
  const consent = consentOf(req);
  const cfg = adsConfig();
  const adsenseHead = (cfg.enabled && cfg.clientId && cfg.slotId && consent === 'accepted')
    ? `<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${esc(cfg.clientId)}" crossorigin="anonymous"></script>` : '';
  const gaHead = (!noTag && GA_MEASUREMENT_ID && consent === 'accepted')
    ? `<script async src="https://www.googletagmanager.com/gtag/js?id=${esc(GA_MEASUREMENT_ID)}"></script><script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('consent','default',{ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied',analytics_storage:'granted'});gtag('js',new Date());gtag('config','${esc(GA_MEASUREMENT_ID)}',{anonymize_ip:true,ads_data_redaction:true});</script>` : '';
  const lds = jsonLd ? (Array.isArray(jsonLd) ? jsonLd : [jsonLd]) : [];
  return `<!DOCTYPE html><html lang="en-GB" data-consent="${consent}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(desc)}">
${robots ? `<meta name="robots" content="${esc(robots)}">` : ''}
<link rel="canonical" href="${BASE}${esc(p)}">
<meta property="og:site_name" content="ink. Art Gallery & Lounge"><meta property="og:locale" content="en_GB">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:type" content="website"><meta property="og:url" content="${BASE}${esc(p)}">
<meta property="og:image" content="${OG_IMAGE}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="ink. Art Gallery & Lounge, Colwyn Bay">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${esc(title)}"><meta name="twitter:description" content="${esc(desc)}"><meta name="twitter:image" content="${OG_IMAGE}">
<meta name="theme-color" content="#ff2e88">
<link rel="icon" href="/ink-logo.png">
<link rel="manifest" href="/manifest.webmanifest">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="apple-mobile-web-app-title" content="ink.">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Archivo:wght@400;500;600;700;800;900&family=Archivo+Black&family=Permanent+Marker&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/styles.css">${adsenseHead}${gaHead}
${lds.map(ld => `<script type="application/ld+json">${JSON.stringify(ld)}</script>`).join('\n')}
</head><body>
<a class="skip" href="#main">Skip to content</a>
<header class="site-head"><div class="wrap head-in">
<a class="brand" href="/" aria-label="ink. Art Gallery & Lounge — home"><img src="/ink-logo.png" alt="ink. Art Gallery & Lounge" class="brand-logo"><span class="brand-word">ink.</span></a>
<nav class="main-nav" aria-label="Main">${NAV.map(([label, href]) => `<a href="${href}"${p === href ? ' class="on"' : ''}>${label}</a>`).join('')}</nav>
<a class="btn btn-dark head-cta" href="${VENUE.graffUrl}">Graff Caff ↗</a>
</div>
<nav class="head-pills wrap" aria-label="More pages">${[['Our Events', '/events'], ['Events Directory', '/directory'], ['Gallery', '/gallery'], ['Merch', '/merch'], ['Patron', '/patrons'], ['Loyalty', '/loyalty']].map(([label, href]) => `<a href="${href}"${p === href ? ' class="on"' : ''}>${label}</a>`).join('')}</nav>
</header>
<main id="main">${body}</main>
<footer class="site-foot"><div class="wrap foot-grid">
<div class="foot-col">
<img src="/ink-logo.png" alt="ink. Art Gallery & Lounge" class="foot-logo">
<p>${esc(VENUE.address)}</p>
<p><a href="${VENUE.phoneHref}">${esc(VENUE.phoneDisplay)}</a></p>
</div>
<nav class="foot-col foot-nav" aria-label="Footer">${NAV.map(([label, href]) => `<a href="${href}">${label}</a>`).join('')}</nav>
<div class="foot-col">
<p class="scrawl">follow the walls</p>
<p><a class="btn btn-pink" href="${VENUE.instagram}">@ink.gallery.wales ↗</a></p>
<p class="scrawl">sister business</p>
<p><a class="btn btn-yellow" href="${VENUE.graffUrl}">Order from The Graff Caff ↗</a></p>
<p class="small"><a href="/privacy">Privacy</a> · <a href="/terms">Terms</a> · <a href="/staff">Staff login</a></p>
</div>
</div></footer>
<section id="install-strip" class="install-strip" hidden>
<div class="wrap install-in">
<p class="install-text">Stay in the know — add ink. to your home screen for gigs, events and updates, straight from your phone.</p>
<button type="button" id="install-btn" class="btn btn-pink">Add to home screen</button>
<p id="install-help" class="install-help" hidden>Tap your browser&rsquo;s <strong>Share</strong> button, then <strong>Add to Home Screen</strong> — ink. then sits on your phone like an app.</p>
</div>
<button type="button" id="install-dismiss" class="install-dismiss" aria-label="Dismiss">&times;</button>
</section>
<nav class="mobile-nav" aria-label="Mobile">${[['Home', '/'], ['Our Events', '/events'], ['Stamps', '/loyalty'], ['Book', '/book'], ['Visit', '/visit']].map(([label, href]) => `<a href="${href}"${p === href ? ' class="on"' : ''}>${label}</a>`).join('')}</nav>
<div id="cookie-banner" class="cookie-banner" role="region" aria-label="Cookie consent" hidden>
<p>We use cookies to remember your choices; advertising and analytics cookies only run with your consent. <a href="/cookies">Cookies</a></p>
<p class="cb-btns"><button type="button" id="consent-accept">Accept</button><button type="button" id="consent-reject" class="ghost">Reject</button></p></div>
<script src="/app.js" defer></script>
</body></html>`;
}

/* ---------- shared components ---------- */
function hoursBlock(hours){
  const t = todayLondon();
  const todayName = new Date(t + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });
  const st = openStatus(hours);
  return `<aside class="card hours-card"><h2>Opening hours</h2>
<p class="status ${st.open ? 'open' : 'shut'}">● ${esc(st.label)}</p>
<table class="hours">${hours.map(h => `<tr${h.day === todayName ? ' class="today"' : ''}><th>${esc(h.day.slice(0, 3))}</th><td>${esc(fmtHoursRow(h))}${h.day === todayName ? ' <span class="today-tag">today</span>' : ''}</td></tr>`).join('')}</table>
<p>${esc(VENUE.address)}<br><a href="${VENUE.phoneHref}">${esc(VENUE.phoneDisplay)}</a></p></aside>`;
}
const CAT_BADGE = { 'Gig': 'db-pink', 'Hardcore': 'db-ink', 'Open mic': 'db-cyan', 'Art': 'db-yellow', 'Community': 'db-cyan', 'Jazz': 'db-violet', 'Market': 'db-yellow', 'Other': 'db-yellow' };
function catBadge(cat){ return CAT_BADGE[cat] || 'db-pink'; }
function ownEventCard(e){
  const d = new Date(e.date + 'T12:00:00Z');
  return `<article class="ev-card"><div class="date-badge ${catBadge(e.category)}"><span class="dow">${d.toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' })}</span><span class="dnum">${d.getUTCDate()}</span><span class="dmon">${d.toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' })}</span></div>
<div class="ev-main"><h3>${esc(e.title)}</h3>
<p class="ev-meta"><span class="pill">${esc(e.category)}</span>${e.priceNote ? ` <span class="price">${esc(e.priceNote)}</span>` : ''}</p>
<p class="ev-meta">${esc(fmtDate(e.date))}${e.startTime ? ` · ${fmtTime(e.startTime)}${e.endTime ? '–' + fmtTime(e.endTime) : ''}` : ''}</p>
${e.blurb ? `<p>${esc(e.blurb)}</p>` : ''}</div></article>`;
}
function instagramSection(ig){
  const posts = (ig.posts || []).map(post => {
    if (post.image){
      return `<a class="ig-tile" href="${esc(post.permalink)}" aria-label="${esc(post.title)} — on Instagram">
<img src="${esc(post.image)}" alt="${esc(post.title)}" loading="lazy">
${post.mediaType === 'reel' ? '<span class="ig-kind ig-reel">Reel</span>' : ''}
<span class="ig-cap"><strong>${esc(post.title)}</strong><span class="ig-meta">${esc(fmtDate(post.postedDate))}${post.likes != null ? ` · ♥ ${post.likes}` : ''}</span></span></a>`;
    }
    return `<article class="ig-card">
<p class="ig-top"><strong>${esc(post.title)}</strong> <span class="ig-kind">${post.mediaType === 'reel' ? 'Reel' : 'Post'}</span></p>
<p class="ig-meta">${esc(fmtDate(post.postedDate))}${post.likes != null ? ` · ♥ ${post.likes}` : ''}</p>
<p>${esc(post.excerpt)}</p>
<p><a href="${esc(post.permalink)}">${post.mediaType === 'reel' ? 'Watch on Instagram' : 'View on Instagram'} ↗</a></p></article>`;
  }).join('');
  return `<section class="wrap section"><div class="sec-head"><div><h2>On the Gram</h2><p class="scrawl">straight off the walls &amp; the stage</p></div>
<a class="btn btn-pink" href="${VENUE.instagram}">Follow @ink.gallery.wales ↗</a></div>
<div class="ig-grid">${posts || '<p>The feed\'s having a lie-down — see everything on Instagram instead.</p>'}</div>
<p class="small">Latest posts from @ink.gallery.wales · ${ig.followerCount ? ig.followerCount.toLocaleString('en-GB') + ' followers · ' : ''}Updated ${esc(ig.snapshotDate || '')}</p></section>`;
}
function dirCard(l, req, idx){
  const d = new Date(l.eventDate + 'T12:00:00Z');
  return `<article class="ev-card dir-card"><div class="date-badge ${catBadge(l.category)}"><span class="dow">${d.toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' })}</span><span class="dnum">${d.getUTCDate()}</span><span class="dmon">${d.toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' })}</span></div>
<div class="ev-main"><h3><a href="${dirPath(l)}">${esc(l.name)}</a>${l.featured ? ' <span class="pill pill-pink">Featured</span>' : ''}</h3>
<p class="ev-meta"><span class="pill">${esc(l.category)}</span> ${esc(l.venue || '')}${l.area ? `, ${esc(l.area)}` : ''}</p>
<p class="ev-meta">${esc(fmtDate(l.eventDate))}${l.eventTime ? ` · ${fmtTime(l.eventTime)}` : ''}${l.note ? ` · ${esc(l.note)}` : ''}</p>
${l.blurb ? `<p>${esc(l.blurb)}</p>` : ''}
<p><a class="btn btn-small" href="${dirPath(l)}">More info</a>${l.websiteUrl ? ` <a class="btn btn-small btn-ghost" href="${esc(l.websiteUrl)}" rel="noopener">Tickets / info ↗</a>` : ''}</p></div></article>`;
}

/* ---------- public pages ---------- */
function upcomingEvents(){ const t = todayLondon(); return state.events.filter(e => e.date >= t).sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title)); }

function homePage(req, res){
  const ups = upcomingEvents();
  const st = openStatus(state.hours);
  const body = `<section class="hero"><div class="wrap hero-in">
<div class="hero-copy">
<div class="hero-badges"><span class="pill">Colwyn Bay · North Wales</span> <span class="pill pill-white">● ${esc(st.label)}</span></div>
<h1 class="hero-title"><img src="/ink-logo.png" alt="" aria-hidden="true" class="hero-logo hero-logo-m"><span class="sr-only">ink. Art Gallery &amp; Lounge</span></h1>
<p class="scrawl hero-scrawl">art gallery &amp; lounge</p>
<p class="hero-text">Gigs, hardcore, jazz, open mics and art on every wall — a lounge bar with a gallery's heart at 7 Abergele Road.</p>
<p class="hero-btns"><a class="btn btn-dark" href="/events">Our Events →</a> <a class="btn btn-pink" href="/patrons">Become a Patron</a> <a class="btn btn-white" href="/book">Book a table</a> <a class="btn btn-yellow" href="${VENUE.graffUrl}">Order Graff Caff</a></p>
</div>
<img src="/ink-logo.png" alt="" aria-hidden="true" class="hero-logo hero-logo-d">
</div></section>
<section class="wrap section home-grid"><div>
<div class="sec-head"><div><h2>Coming up</h2><p class="scrawl">next through the doors</p></div></div>
${ups.length ? ups.slice(0, 4).map(ownEventCard).join('') : '<p>Dates are being pinned up — check Our Events for the regulars.</p>'}
<p><a class="btn btn-pink" href="/events">All our events →</a></p>
</div>${hoursBlock(state.hours)}</section>
<section class="graff-band"><div class="wrap section"><p class="scrawl">hungry?</p><h2>Order from The Graff Caff</h2>
<p>Our sister street-food spot has its own ordering app — collection and delivery, pay on collection or delivery.</p>
<p><a class="btn btn-dark" href="${VENUE.graffUrl}">Order food →</a></p></div></section>
<section class="regulars-band"><div class="wrap section"><div class="sec-head"><div><h2>The regulars</h2><p class="scrawl">same time, same walls</p></div></div>
<div class="regulars">${state.regulars.map(r => `<a class="reg-pill" href="/events"><strong>${esc(r.title)}</strong><span>${esc(r.regularNote)}</span></a>`).join('')}</div></div></section>
<section class="wrap section two-col">
<div class="banner"><span class="pill pill-cyan">Loyalty</span><h2>Six stamps, free drink</h2>
<p>Your stamp card lives on your phone. Show your code at the bar, collect stamps, drink the sixth on us.</p>
<p><a class="btn btn-dark" href="/loyalty">Get my card</a></p></div>
<div class="banner"><span class="pill pill-pink">Patrons</span><h2>Keep ink. independent</h2>
<p>From £2 a month via Stripe: early tickets, free coffee perks and VIP gig entry at the top tier. Powered by the people who drink here.</p>
<p><a class="btn btn-pink" href="/patrons">Become a patron — via Stripe</a></p></div>
</section>
<section class="wrap section three-col">
<div class="card link-card"><h3>The gallery</h3><p>Local artists, changing walls, work for sale.</p><p><a href="/gallery">have a look →</a></p></div>
<div class="card link-card"><h3>Printing</h3><p>Posters and prints done in-house.</p><p><a href="/gallery">have a look →</a></p></div>
<div class="card link-card"><h3>Events Directory</h3><p>Events across the whole UK — gigs, art, markets and community events in one list.</p><p><a href="/directory">have a look →</a></p></div>
</section>
${instagramSection(state.instagram)}`;
  res.send(layout(req, { title: 'ink. Art Gallery & Lounge — Colwyn Bay', desc: 'Gigs, hardcore, jazz, open mics and art on every wall — a lounge bar with a gallery\'s heart at 7 Abergele Road, Colwyn Bay.', path: '/', body,
    jsonLd: [{ '@context': 'https://schema.org', ...localBusinessLd(state.hours) },
             { '@context': 'https://schema.org', '@type': 'ItemList', name: 'Coming up at ink.', itemListElement: ups.slice(0, 10).map((e, i) => ({ '@type': 'ListItem', position: i + 1, item: { '@context': 'https://schema.org', ...ownEventLd(e) } })) }] }));
}

function eventsPage(req, res){
  const ups = upcomingEvents();
  const body = `<section class="wrap section"><div class="sec-head"><div><h1>Our Events</h1><p class="scrawl">gigs, open mics &amp; everything on our stage</p></div></div>
<div class="home-grid"><div>
${ups.length ? ups.map(ownEventCard).join('') : '<p>Dates are being pinned up — the regulars below run whatever the week.</p>'}
<h2>The regulars</h2><p class="scrawl">same time, same walls</p>
${state.regulars.map(r => `<article class="ev-card"><div class="ev-main"><h3>${esc(r.title)}</h3>
<p class="ev-meta"><span class="pill">${esc(r.category)}</span>${r.priceNote ? ` <span class="price">${esc(r.priceNote)}</span>` : ''} · ${esc(r.regularNote)}</p>
${r.blurb ? `<p>${esc(r.blurb)}</p>` : ''}</div></article>`).join('')}
</div>${hoursBlock(state.hours)}</div></section>`;
  res.send(layout(req, { title: 'Our Events | ink. Art Gallery & Lounge', desc: 'Gigs, open mics, BSL meets, art jams and hardcore nights at ink. Art Gallery & Lounge, Colwyn Bay — plus the regulars that run every week.', path: '/events', body,
    jsonLd: { '@context': 'https://schema.org', '@type': 'ItemList', name: 'Events at ink. Art Gallery & Lounge', itemListElement: ups.map((e, i) => ({ '@type': 'ListItem', position: i + 1, item: { '@context': 'https://schema.org', ...ownEventLd(e) } })) } }));
}

function directoryPage(req, res){
  const t = todayLondon();
  const q = String(req.query.q || '').trim().toLowerCase();
  const area = String(req.query.area || '').trim();
  const cat = String(req.query.category || '').trim();
  let list = state.directory.filter(l => (l.eventDate || '') >= t)
    .sort((a, b) => (b.featured - a.featured) || a.eventDate.localeCompare(b.eventDate) || a.name.localeCompare(b.name));
  const areas = [...new Set(state.directory.map(l => l.area).filter(Boolean))].sort();
  const cats = [...new Set(state.directory.map(l => l.category).filter(Boolean))].sort();
  if (area) list = list.filter(l => l.area === area);
  if (cat) list = list.filter(l => l.category === cat);
  if (q) list = list.filter(l => `${l.name} ${l.venue} ${l.area} ${l.category} ${l.blurb}`.toLowerCase().includes(q));
  const total = state.directory.filter(l => (l.eventDate || '') >= t).length;
  const cards = [];
  list.slice(0, 200).forEach((l, i) => { cards.push(dirCard(l, req, i)); if ((i + 1) % 4 === 0) cards.push(adSlotHtml(req, 'infeed')); });
  const body = `<section class="wrap section"><div class="sec-head"><div><h1>Events Directory</h1><p class="scrawl">what's on across the whole UK</p></div></div>
<p class="dir-count"><strong>${total} events listed</strong> · Listings from <a href="${WOU_BASE}" rel="noopener">What's On UK</a> · Updated ${esc(state.directoryUpdatedAt)}</p>
<form class="dir-filters" method="get" action="/directory">
<label>Search <input type="search" name="q" value="${esc(req.query.q || '')}" placeholder="Manchester, Liverpool, gig, market…"></label>
<label>Area / town <select name="area"><option value="">Everywhere</option>${areas.map(a => `<option${a === area ? ' selected' : ''}>${esc(a)}</option>`).join('')}</select></label>
<label>Type <select name="category"><option value="">All types</option>${cats.map(c => `<option${c === cat ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
<button class="btn btn-pink" type="submit">Filter</button></form>
${list.length ? cards.join('') : '<p>Nothing matches that just now — try widening the filters.</p>'}
${list.length > 200 ? `<p class="small">Showing the first 200 — narrow it down with the filters.</p>` : ''}
<div class="banner"><h2>Run an event?</h2><p>Tell us about it and we'll add it to the directory.</p>
<p><a class="btn btn-dark" href="/directory/submit">Submit an event</a></p></div></section>`;
  res.send(layout(req, { title: 'Events Directory — what\'s on across the UK | ink.', desc: 'Events across the whole UK — gigs, art, markets and community events in one list, updated daily from What\'s On UK.', path: '/directory', body }));
}

function directoryEventPage(req, res){
  const l = state.directory.find(x => dirSlug(x) === req.params.slug);
  if (!l) return res.status(404).send(layout(req, { title: 'Event not found | ink.', desc: 'That event is not in the directory.', path: req.path, robots: 'noindex,follow', body: '<section class="wrap section"><h1>Event not found</h1><p>It may have already happened. <a href="/directory">Back to the Events Directory</a>.</p></section>' }));
  const faqs = dirFaqs(l);
  const body = `<section class="wrap section"><p><a href="/directory">← Events Directory</a></p>
<article class="event-page">
${l.imageUrl ? `<figure class="ev-photo"><img src="${esc(l.imageUrl)}" alt="${esc(l.name)}">${l.imageCredit ? `<figcaption>${esc(l.imageCredit)}</figcaption>` : ''}</figure>` : `<div class="pattern-head" aria-hidden="true"><span>${esc(l.category || 'Event')}</span></div>`}
<h1>${esc(l.name)}</h1>
<p class="ev-meta"><span class="pill">${esc(l.category)}</span>${l.featured ? ' <span class="pill pill-pink">Featured</span>' : ''}</p>
<p class="ev-when">${esc(fmtDateLong(l.eventDate))}${l.eventTime ? ` · ${fmtTime(l.eventTime)}` : ''}${l.note ? ` · ${esc(l.note)}` : ''}</p>
<p class="ev-where">${esc(l.venue || '')}${l.area ? `, ${esc(l.area)}` : ''}${l.address ? `<br>${esc(l.address)}` : ''}</p>
<h2>In short</h2><p>${esc(dirInShort(l))}</p>
${l.blurb ? `<h2>About this event</h2><p>${esc(l.blurb)}</p>` : ''}
${l.phone ? `<p>Phone: <a href="tel:${esc(l.phone.replace(/\s/g, ''))}">${esc(l.phone)}</a></p>` : ''}
<p>${l.websiteUrl ? `<a class="btn btn-pink" href="${esc(l.websiteUrl)}" rel="noopener">Tickets / info ↗</a> ` : ''}<a class="btn btn-ghost" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent((l.venue || '') + ' ' + (l.address || l.area || ''))}" rel="noopener">Directions ↗</a></p>
<h2>Good to know</h2>
${faqs.map(f => `<div class="faq"><h3>${esc(f.q)}</h3><p>${esc(f.a)}</p></div>`).join('')}
<p class="small">Listing from <a href="${WOU_BASE}" rel="noopener">What's On UK</a> — check details with the organiser before travelling.</p>
</article></section>`;
  const ld = [{ '@context': 'https://schema.org', ...dirEventLd(l) },
    { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: faqs.map(f => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) },
    { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Events Directory', item: BASE + '/directory' }, { '@type': 'ListItem', position: 2, name: l.name, item: BASE + dirPath(l) }] }];
  res.send(layout(req, { title: `${l.name} — ${fmtDate(l.eventDate)} | Events Directory`, desc: dirInShort(l).slice(0, 300), path: dirPath(l), body, jsonLd: ld }));
}

function directorySubmitPage(req, res){
  const sent = req.query.sent === '1';
  const body = `<section class="wrap section narrow"><h1>Submit an event</h1><p class="scrawl">get it in the directory</p>
${sent ? '<div class="notice ok"><strong>Got it!</strong> Thanks — that\'s with the team. We\'ll add it to the directory if it fits.</div>' : ''}
<form method="post" action="/directory/submit" class="form">
<label>Event name <input name="name" required></label>
<label>Your name <input name="contactName" required></label>
<label>Email or phone <input name="contact" required></label>
<label>Date <input type="date" name="eventDate"></label>
<label>Venue &amp; town <input name="venue"></label>
<label>Tell us about it <textarea name="message" rows="4"></textarea></label>
<input type="text" name="website" class="hp" tabindex="-1" autocomplete="off">
<button class="btn btn-pink" type="submit">Send event</button></form></section>`;
  res.send(layout(req, { title: 'Submit an event | ink. Events Directory', desc: 'Submit an event for the ink. Events Directory.', path: '/directory/submit', body, robots: 'noindex,follow' }));
}

const TEAM = [
  ['Rob Bebbington', 'Owner / CEO', 'Runs the show, paints the walls, books the noise.'],
  ['Matt Altman', 'Floor manager', 'Keeps the lounge running and the regulars looked after.'],
  ['Luke Dalton', 'Curator', 'Looks after the gallery walls and who\'s hanging on them.'],
  ['Jordan Domney', 'Content', 'The camera and the captions — if it\'s online, it\'s Jordan.'],
  ['Dale Anthony', 'Events', 'Gigs, open mics and the nights you talk about after.']
];
function galleryPage(req, res){
  const sent = req.query.sent === '1';
  const form = (kind, heading, scrawl, label, placeholder, btn) => `<div class="card form-card"><h3>${heading}</h3><p class="scrawl">${scrawl}</p>
<form method="post" action="/enquire" class="form"><input type="hidden" name="kind" value="${kind}">
<label>Your name <input name="name" required></label>
<label>Email or phone <input name="contact" required></label>
<label>${label} <textarea name="message" rows="4" placeholder="${placeholder}" required></textarea></label>
<input type="text" name="website" class="hp" tabindex="-1" autocomplete="off">
<button class="btn btn-pink" type="submit">${btn}</button></form></div>`;
  const body = `<section class="wrap section"><div class="sec-head"><div><h1>The gallery</h1><p class="scrawl">art on the walls, drinks in hand</p></div></div>
<p class="lede">ink. is a working gallery inside a lounge bar — contemporary art, street-art energy and a proper local crowd at 7 Abergele Road. The exhibition changes regularly, so the walls are never the same twice.</p>
${sent ? '<div class="notice ok"><strong>Got it!</strong> Thanks — that\'s with the team. We\'ll be in touch.</div>' : ''}
<div class="four-col">
<div class="card tile"><h3>Now showing</h3><p>The walls change often — come and see what's up. Current exhibition details land here as Luke hangs them.</p></div>
<div class="card tile"><h3>Local artists</h3><p>Colwyn Bay and North Wales artists on the walls, work for sale straight from the people who made it.</p></div>
<div class="card tile"><h3>Art supplies &amp; merch</h3><p>Supplies for making, and ink. merch for wearing. Ask at the bar or browse in person.</p></div>
<div class="card tile"><h3>Printing</h3><p>Prints and posters done in-house. Send us what you need below and we'll price it up.</p></div>
</div></section>
${instagramSection(state.instagram)}
<section class="wrap section"><div class="two-col">
${form('exhibit', 'Exhibit with us', 'artists — show us your work', 'About your work', 'What you make, links to see it, how much wall you\'d need…', 'Send to the curator')}
${form('printing', 'Printing enquiry', 'posters, prints, the lot', 'What do you need printed?', 'Sizes, quantities, deadlines — and whether you\'ve got artwork ready…', 'Ask about printing')}
</div>
<div class="sec-head"><div><h2>The team</h2><p class="scrawl">the faces behind the bar</p></div></div>
<div class="team-grid">${TEAM.map(([n, role, blurb]) => `<div class="card team-card"><p class="initials" aria-hidden="true">${esc(n.split(' ').map(w => w[0]).join(''))}</p><h3>${esc(n)}</h3><p class="role">${esc(role)}</p><p>${esc(blurb)}</p></div>`).join('')}</div></section>`;
  res.send(layout(req, { title: 'The gallery | ink. Art Gallery & Lounge', desc: 'ink. is a working gallery inside a lounge bar in Colwyn Bay — local artists, changing exhibitions, printing in-house. Exhibit with us or ask about printing.', path: '/gallery', body }));
}

/* ---------- merch (Printful-led, apparel first) ----------
   Products are staff-managed records. There is NO checkout on this site:
   the Buy button links out to the product's Printful page, where the
   order is placed and paid for. Fulfilment: printed to order by Printful
   in the UK (Wolverhampton), posted straight to the customer — ink.
   holds no stock. A product with no Printful link yet sells at the bar. */
const MERCH_CATEGORIES = ['Tee', 'Hoodie', 'Sweatshirt', 'Cap', 'Tote', 'Other'];
function merchList(){ if (!Array.isArray(state.merch)) state.merch = []; return state.merch; }
function fmtPrice(n){ const v = Number(n) || 0; return '£' + (Number.isInteger(v) ? String(v) : v.toFixed(2)); }
function merchCard(p){
  return `<article class="card merch-card">
${p.imageUrl ? `<img class="merch-img" src="${esc(p.imageUrl)}" alt="${esc(p.name)}">` : `<div class="pattern-head" aria-hidden="true"><span>${esc(p.category)}</span></div>`}
<h3>${esc(p.name)}</h3>
<p class="ev-meta"><span class="pill">${esc(p.category)}</span> <span class="price">${esc(fmtPrice(p.price))}</span>${p.soldOut ? ' <span class="pill pill-pink">Sold out</span>' : ''}</p>
${p.description ? `<p>${esc(p.description)}</p>` : ''}
${p.soldOut ? '' : (p.printfulUrl ? `<p><a class="btn btn-pink" href="${esc(p.printfulUrl)}" rel="noopener">Buy on Printful ↗</a></p>` : '<p class="small">Available at the bar — ask staff</p>')}
</article>`;
}
function merchPage(req, res){
  const products = merchList().filter(p => p.active !== false)
    .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0) || String(a.name).localeCompare(String(b.name)));
  const body = `<section class="wrap section"><div class="sec-head"><div><h1>Merch</h1><p class="scrawl">wear the walls</p></div></div>
<p class="lede">ink. tees, hoodies and more — printed to order by Printful here in the UK and posted straight to you. We don't hold stock: you order, they print it in Wolverhampton, it lands on your doorstep.</p>
${products.length ? `<div class="merch-grid">${products.map(merchCard).join('')}</div>` : `<div class="banner"><span class="pill pill-pink">Merch</span><h2>Merch is coming</h2>
<p>Our first run of ink. tees and hoodies is being set up right now — printed to order in the UK and posted to your door. Check back soon. In the meantime, merch is also available at the bar — ask staff what's on the rail.</p></div>`}
<p class="small">Fulfilment: every piece is printed to order by Printful in the UK (Wolverhampton) and posted to you — no stock is held at ink. Orders and payments are handled on Printful's pages; ink. never sees your card details.</p>
</section>`;
  res.send(layout(req, { title: 'Merch | ink. Art Gallery & Lounge', desc: 'ink. tees, hoodies and more — printed to order by Printful in the UK (Wolverhampton) and posted to you. No stock held.', path: '/merch', body }));
}

/* ---------- patrons ---------- */
function stripeCfg(){ return state.settings.stripe; }
function tierLink(tier){ const c = stripeCfg(); return tier.id === 'supporter' ? c.supporterLink : tier.id === 'regular' ? c.regularLink : c.vipLink; }
function patronsPage(req, res){
  const c = stripeCfg();
  const live = c.enabled && PATRON_TIERS.some(t => tierLink(t));
  const statusLine = live
    ? 'Live — Subscribe opens Stripe\'s secure checkout. Money goes to INK. GALLERY LTD\'s bank via Stripe.'
    : 'Test mode — try the full Stripe flow with test card 4242… No real money moves until Rob adds live Payment Links in Staff → Patrons &amp; Stripe.';
  const monthName = new Date().toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'Europe/London' });
  const body = `<section class="wrap section"><div class="sec-head"><div><h1>Become a patron</h1><p class="scrawl">independent venue, powered by you</p></div>
<span class="pill pill-dark">Powered by Stripe · ${live ? 'Live' : 'Test mode'}</span></div>
<p class="notice">${statusLine}</p>
<p class="lede">ink. runs on gigs, coffee and community — patrons keep it that way. Pick a tier and subscribe in a couple of minutes via Stripe. Every price is monthly, every subscription can be cancelled anytime — no lock-in, no small-print traps. Stripe takes 1.5% + 20p per payment and pays the rest to ink. — every other penny goes back into the walls, the stage and the nights.</p>
<div class="tier-grid">${PATRON_TIERS.map(t => `<article class="card tier tier-${t.color}"><h3>${esc(t.name)}</h3><p class="scrawl">${esc(t.scrawl)}</p>
<p class="price">£${t.price}<span>/month</span></p>
<ul>${t.perks.map(p => `<li>${esc(p)}</li>`).join('')}</ul>
<p class="small">£${t.price} a month via Stripe · cancel anytime · no lock-in${live && tierLink(t) ? ' · Live Stripe link' : ' · Stripe test mode'}</p>
${live && tierLink(t) ? `<a class="btn btn-pink" href="${esc(tierLink(t))}" rel="noopener">Subscribe with Stripe — £${t.price}/mo ↗</a>` : `<a class="btn btn-pink" href="/patrons/checkout?tier=${t.id}">Subscribe with Stripe — £${t.price}/mo</a>`}
</article>`).join('')}</div>
<div class="card"><h2>How Stripe payments work here</h2><ol>
<li>Pick a tier — in live mode Subscribe opens Stripe Checkout (hosted by Stripe, not ink.); in test mode this site simulates that step.</li>
<li>In live mode, pay by card, Apple Pay or Google Pay on Stripe's page. Stripe emails your receipt.</li>
<li>Stripe charges the same amount monthly and pays ink. after its 1.5% + 20p fee.</li>
<li>Manage, pause or cancel anytime from the link in any Stripe receipt, or from Manage below.</li></ol>
<p class="small">Perks are the current draft — Rob's still finalising them. In test mode no real payment is taken; staff switch to live by adding Stripe Payment Links in Staff → Patrons &amp; Stripe.</p></div>
<div class="card"><h2>The monthly coffee email</h2><p class="scrawl">regular &amp; vip patrons — first of the month, every month</p>
<p>On the 1st of each month, every active Regular and VIP patron gets this email with a fresh one-time coffee code. Show it at the bar, staff scan it, coffee's yours. Pause or cancel and the emails stop. This is a sample — in test mode no real email is sent.</p>
<div class="email-sample"><p class="small">From: ink. Art Gallery &amp; Lounge · Subject: Your free coffee for ${esc(monthName)} is ready</p>
<h3>Coffee's on us, Alex</h3>
<p>Your Regular patron perk for ${esc(monthName)}: one free coffee, any style, on the house. Show this code at the bar — or let staff scan it — and your drink's sorted.</p>
<p>Your one-time code<br><strong class="coffee-code">COF-SAMPLE</strong></p>
<p class="small">Valid for ${esc(monthName)} only — expires at month end. One coffee, one use.<br>Pausing or cancelling your subscription stops these emails — and unused codes stop working too. See you at the bar.</p></div></div>
<div class="card"><h2>Already a patron?</h2>
<p>Pause, resume or cancel your subscription yourself — it takes seconds and you don't need to contact us.</p>
<p><a class="btn btn-dark" href="/patrons/manage">Manage or cancel your subscription →</a></p></div>
</section>`;
  res.send(layout(req, { title: 'Become a patron | ink. Art Gallery & Lounge', desc: 'Keep ink. independent from £2 a month via Stripe — early tickets, free monthly coffee on Regular and VIP, cancel anytime.', path: '/patrons', body }));
}
function patronTermsHtml(t){
  const todayStr = fmtDate(todayLondon());
  return `<ul class="terms-list">
<li>£${t.price} a month — that's the whole price, no extras on top.</li>
<li>First payment of £${t.price} today, then £${t.price} on the same date every month, taken by Stripe.</li>
<li>Cancel anytime — no lock-in, no minimum term, no cancellation fee.</li>
<li>Pause or cancel yourself in Stripe's billing portal — no need to ring us.</li>
<li>In live mode, card details go straight to Stripe on its hosted page — ink. never sees them. In this site's test mode the flow is simulated here (see the test-mode note at checkout).</li></ul>
<p class="small">Due today (${todayStr}) · Then monthly via Stripe · By subscribing you agree to pay £${t.price} today and £${t.price} every month until you cancel. Stripe will email a receipt for every payment. Cancel anytime from Manage below or from any Stripe receipt — no lock-in, no fee.</p>`;
}
function patronsCheckoutPage(req, res){
  const t = tierById(String(req.query.tier || ''));
  if (!t) return res.redirect('/patrons');
  const c = stripeCfg();
  if (c.enabled && tierLink(t)) return res.redirect(tierLink(t));
  const done = req.query.done === '1';
  const body = `<section class="wrap section narrow"><h1>Subscribe — ${esc(t.name)}</h1><p class="scrawl">${esc(t.scrawl)}</p>
<p class="notice">Stripe test mode — this simulates Stripe Checkout. Use test card 4242 4242 4242 4242, any future expiry and any CVC. No real money moves.</p>
${done ? '<div class="notice ok"><strong>You\'re in!</strong> Your test subscription is recorded — find it any time under Manage your subscription. In live mode Stripe would email your receipt.</div>' : ''}
${patronTermsHtml(t)}
<form method="post" action="/patrons/checkout" class="form"><input type="hidden" name="tier" value="${t.id}">
<label>Your name <input name="name" required autocomplete="name"></label>
<label>Email <input name="email" type="email" required autocomplete="email"></label>
<label>Card number <input name="card" inputmode="numeric" placeholder="4242 4242 4242 4242" required></label>
<label>Expiry (MM/YY) <input name="expiry" placeholder="12/34" required></label>
<label>Security code (CVC) <input name="cvc" inputmode="numeric" required></label>
<button class="btn btn-pink" type="submit">Subscribe — £${t.price}/mo</button></form>
<p><a href="/patrons">← Back to the tiers</a></p></section>`;
  res.send(layout(req, { title: `Subscribe — ${t.name} | ink. patrons`, desc: `Subscribe to ink. as a ${t.name} patron, £${t.price} a month via Stripe.`, path: '/patrons/checkout', body, robots: 'noindex,follow' }));
}
function patronsManagePage(req, res){
  const email = String(req.query.email || '').trim().toLowerCase();
  const sub = email ? [...state.patronSubscriptions].reverse().find(s => s.email === email) : null;
  const voucher = sub ? getCoffeeVoucher(sub) : null;
  const body = `<section class="wrap section narrow"><h1>Manage your subscription</h1><p class="scrawl">pause or cancel yourself — no phone call needed</p>
<p>This mirrors Stripe's Customer Portal — the secure billing page linked from every Stripe receipt email. Pop in the email you subscribed with to pause, resume, cancel or (in live mode) jump to Stripe to update your card.</p>
<form method="get" action="/patrons/manage" class="form"><label>Subscription email <input name="email" type="email" value="${esc(email)}" required></label>
<button class="btn btn-pink" type="submit">Find subscription</button></form>
${email && !sub ? '<div class="notice">No subscription found for that email.</div>' : ''}
${sub ? `<div class="card"><h3>${esc(tierById(sub.tier)?.name || sub.tier)} — £${sub.amount}/month</h3>
<p>Status: <strong>${esc(sub.status)}</strong>${sub.stripeSubscriptionId ? `<br><span class="small">Stripe subscription ${esc(sub.stripeSubscriptionId)}</span>` : ''}</p>
${voucher ? `<p>This month's free coffee code: <strong class="coffee-code">${esc(voucher.code)}</strong> — ${voucher.redeemedAt ? 'already used this month.' : 'show it at the bar.'}</p>` : ''}
<form method="post" action="/patrons/manage" class="inline-form"><input type="hidden" name="email" value="${esc(email)}">
${sub.status === 'active' ? '<button name="op" value="pause" class="btn btn-dark">Pause</button> <button name="op" value="cancel" class="btn btn-ghost">Cancel</button>' : ''}
${sub.status === 'paused' ? '<button name="op" value="resume" class="btn btn-pink">Resume</button> <button name="op" value="cancel" class="btn btn-ghost">Cancel</button>' : ''}
</form>
${stripeCfg().portalLink ? `<p><a href="${esc(stripeCfg().portalLink)}" rel="noopener">Open Stripe's billing portal ↗</a></p>` : ''}</div>` : ''}
</section>`;
  res.send(layout(req, { title: 'Manage your subscription | ink. patrons', desc: 'Pause, resume or cancel your ink. patron subscription.', path: '/patrons/manage', body, robots: 'noindex,follow' }));
}
function monthKey(d = new Date()){ return new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit' }).format(d).split('/').reverse().join('-'); }
function getCoffeeVoucher(sub){
  if (!sub || sub.status !== 'active') return null;
  const tier = tierById(sub.tier);
  if (!tier || (tier.id !== 'regular' && tier.id !== 'vip')) return null;
  const mk = monthKey();
  let v = state.coffeeVouchers.find(x => x.subscriptionId === sub.id && x.month === mk);
  if (!v){
    v = { id: 'v' + Date.now().toString(36) + Math.floor(Math.random() * 1e4), subscriptionId: sub.id, email: sub.email, tier: sub.tier, month: mk,
          code: 'COF-' + crypto.randomBytes(3).toString('hex').toUpperCase(), createdAt: new Date().toISOString(), redeemedAt: null };
    state.coffeeVouchers.push(v); saveState();
  }
  return v;
}

/* ---------- book a table ---------- */
function bookPage(req, res){
  const fri = state.hours.find(h => h.day === 'Friday');
  const sent = req.query.sent === '1';
  const err = req.query.err || '';
  const body = `<section class="wrap section narrow"><h1>Book a table</h1><p class="scrawl">busy nights fill up — grab your spot</p>
<p>Tell us when and how many, and we'll ring to confirm. For gigs and hardcore nights, earlier is better.</p>
${sent ? '<div class="notice ok"><strong>Booking sent.</strong> We\'ll ring to confirm — if you don\'t hear from us, give us a bell on 01492 702203.</div>' : ''}
${err ? `<div class="notice err">${esc(err)}</div>` : ''}
<form method="post" action="/book" class="form" id="book-form">
<label>Your name <input name="name" required autocomplete="name"></label>
<label>Phone <input name="phone" type="tel" placeholder="07…" required autocomplete="tel"></label>
<label>Date <input name="date" type="date" min="${todayLondon()}" required></label>
<label>Time <input name="time" type="time" value="19:00" required></label>
<label>People <input name="people" type="number" value="4" min="1" max="60" required></label>
<label>Whereabouts <select name="area"><option>Main lounge</option><option>Gallery side</option><option>Top floor</option><option>Near the stage</option><option>No preference</option></select></label>
<label>Anything we should know? (optional) <input name="notes" placeholder="Birthday, access needs, running late…"></label>
<label class="check"><input type="checkbox" name="marketing" value="1" id="bk-marketing"> Email me about gigs, exhibitions and specials</label>
<p class="small">Optional. Unticked means we don't collect your email at all.</p>
<label id="bk-email-row" hidden>Email address <input name="email" type="email" placeholder="you@example.co.uk"></label>
<input type="text" name="website" class="hp" tabindex="-1" autocomplete="off">
<button class="btn btn-pink" type="submit">Request table</button>
<p class="small">This sends a request — your table's confirmed once we've rung you back.${fri ? ` Open ${fmtTime(fri.open)}–${fri.close === '00:00' ? 'midnight' : fmtTime(fri.close)} Fridays.` : ''}</p>
</form></section>`;
  res.send(layout(req, { title: 'Book a table | ink. Art Gallery & Lounge', desc: 'Book a table at ink. Art Gallery & Lounge, Colwyn Bay — tell us when and how many, and we\'ll ring to confirm.', path: '/book', body }));
}

/* ---------- loyalty ---------- */
function loyaltyPage(req, res){
  const body = `<section class="wrap section narrow"><h1>Loyalty stamps</h1><p class="scrawl">buy drinks, get a free one — simple</p>
<p>No paper card to lose. Join with your mobile number, show your code at the bar each visit, and staff add a stamp. Six stamps earns a free drink on us.</p>
<div id="loyalty-app">
<div class="card form-card"><h3>Get your stamp card</h3><p class="scrawl">thirty seconds, no password faff</p>
<form id="loyalty-join" class="form"><label>Your name <input name="name" required></label>
<label>Mobile number <input name="phone" placeholder="07…" required></label>
<button class="btn btn-pink" type="submit">Join loyalty</button></form></div>
<div class="card form-card"><h3>Already a member?</h3>
<form id="loyalty-lookup" class="form"><label>Code or mobile number <input name="lookup" placeholder="INK-XXXXXX" required></label>
<button class="btn btn-dark" type="submit">Find my card</button></form></div>
<div id="loyalty-card"></div>
</div>
<div class="three-col steps">
<div class="card"><h3>1 · Join here</h3><p>Name + mobile. Your code lives on this phone.</p></div>
<div class="card"><h3>2 · Show your code</h3><p>Staff scan it or type it in at the bar.</p></div>
<div class="card"><h3>3 · Six stamps</h3><p>Free drink, claimed at the bar. Then start again.</p></div>
</div></section>
<script src="/loyalty.js" defer></script>`;
  res.send(layout(req, { title: 'Loyalty stamps | ink. Art Gallery & Lounge', desc: 'Join ink. loyalty with your mobile number — six stamps earns a free drink. No paper card to lose.', path: '/loyalty', body }));
}

/* ---------- visit + legal ---------- */
function visitPage(req, res){
  const body = `<section class="wrap section"><div class="sec-head"><div><h1>Visit</h1><p class="scrawl">find the pink doors</p></div></div>
<div class="home-grid"><div class="card"><h2>Where we are</h2>
<p>${esc(VENUE.address)}</p><p><a href="${VENUE.phoneHref}">${esc(VENUE.phoneDisplay)}</a></p>
<p><a class="btn btn-pink" href="${VENUE.directionsUrl}" rel="noopener">Directions ↗</a></p>
<h2>Sister business</h2><p>Street food next door in spirit: <a href="${VENUE.graffUrl}">The Graff Caff ↗</a> — order for collection or delivery.</p>
</div>${hoursBlock(state.hours)}</div></section>`;
  res.send(layout(req, { title: 'Visit | ink. Art Gallery & Lounge', desc: 'ink. Art Gallery & Lounge, 7 Abergele Road, Colwyn Bay LL29 7RS — opening hours, directions and contact.', path: '/visit', body,
    jsonLd: { '@context': 'https://schema.org', ...localBusinessLd(state.hours) } }));
}
const LEGAL = {
  privacy: ['Privacy', `We only collect what the forms on this site ask for: booking details so we can ring you back, enquiry details so the team can reply, loyalty name and mobile so your stamp card works, and patron subscription details handled by Stripe.\n\nIf you tick the box to hear about gigs, exhibitions and specials, we keep your email for that and nothing else; untick or ask us and it stops. We do not sell personal data.\n\nCard details for patron subscriptions go straight to Stripe — ink. never sees them.\n\nAdvertising and analytics cookies only run with your consent (see Cookies). Questions: ask at the bar or ring ${VENUE.phoneDisplay}.`],
  terms: ['Terms', `Event details can change — check Our Events or the Events Directory listing before travelling, and check details with the organiser for directory events.\n\nTable bookings are requests until we ring to confirm. Patron subscriptions are monthly, cancel anytime, and are handled by Stripe under its own terms as well as these.\n\nLoyalty stamps: six stamps earns one free drink, claimed at the bar; stamps have no cash value.\n\nNothing on this site is an offer of space hire.`],
  cookies: ['Cookies', `This site sets a cookie to remember your cookie choice, and (for staff) a session token.\n\nGoogle AdSense advertising cookies and Google Analytics only load after you accept cookies in the banner. Rejecting keeps them off entirely.\n\nYou can clear cookies in your browser at any time; the banner will simply ask again.`]
};
function legalPage(kind){
  return (req, res) => { const [h, text] = LEGAL[kind];
    res.send(layout(req, { title: `${h} | ink.`, desc: `${h} — ink. Art Gallery & Lounge.`, path: '/' + kind, robots: 'noindex,follow',
      body: `<section class="wrap section narrow"><h1>${h}</h1>${text.split('\n\n').map(p => `<p>${esc(p)}</p>`).join('')}</section>` })); };
}

/* ---------- form handlers ---------- */
function honeypotTripped(req){ return !!(req.body && req.body.website); }
function postBook(req, res){
  if (honeypotTripped(req)) return res.redirect('/book?sent=1');
  const b = req.body || {};
  const name = String(b.name || '').trim(), phone = String(b.phone || '').trim();
  if (!name) return res.redirect('/book?err=' + encodeURIComponent('Tell us your name.'));
  if (!phone) return res.redirect('/book?err=' + encodeURIComponent('Add a phone number we can ring to confirm.'));
  if (!isoDate(b.date)) return res.redirect('/book?err=' + encodeURIComponent('Pick a date.'));
  const marketing = b.marketing === '1' || b.marketing === 'on';
  const email = String(b.email || '').trim();
  if (marketing && !validEmail(email)) return res.redirect('/book?err=' + encodeURIComponent('That email doesn\'t look right — or untick the box.'));
  state.bookings.unshift({ id: 'b' + Date.now().toString(36), name, phone, date: isoDate(b.date), time: String(b.time || '19:00'), people: Math.max(1, parseInt(b.people, 10) || 4),
    area: String(b.area || 'Main lounge'), notes: String(b.notes || '').slice(0, 500), marketing, email: marketing ? email : '', status: 'new', createdAt: new Date().toISOString() });
  saveState();
  res.redirect('/book?sent=1');
}
function postEnquire(req, res){
  const b = req.body || {};
  const kind = ['exhibit', 'printing', 'general', 'event-submit'].includes(b.kind) ? b.kind : 'general';
  if (!honeypotTripped(req) && String(b.name || '').trim()){
    state.enquiries.unshift({ id: 'e' + Date.now().toString(36), kind, name: String(b.name).trim().slice(0, 120), contact: String(b.contact || '').slice(0, 160),
      message: String(b.message || '').slice(0, 2000), status: 'new', createdAt: new Date().toISOString() });
    saveState();
  }
  res.redirect(kind === 'event-submit' ? '/directory/submit?sent=1' : '/gallery?sent=1');
}
function postDirectorySubmit(req, res){
  const b = req.body || {};
  req.body = { kind: 'event-submit', name: b.contactName || '', contact: b.contact || '',
    message: [b.name ? `Event: ${b.name}` : '', b.eventDate ? `Date: ${b.eventDate}` : '', b.venue ? `Venue: ${b.venue}` : '', b.message || ''].filter(Boolean).join('\n'), website: b.website };
  postEnquire(req, res);
}
function postPatronCheckout(req, res){
  const b = req.body || {};
  const t = tierById(String(b.tier || ''));
  const email = String(b.email || '').trim().toLowerCase();
  if (!t || !validEmail(email)) return res.redirect('/patrons');
  const now = new Date().toISOString();
  const sub = { id: 'sub_' + crypto.randomBytes(6).toString('hex'), tier: t.id, amount: t.price, name: String(b.name || '').trim().slice(0, 120), email,
    status: 'active', mode: stripeCfg().mode || 'test', createdAt: now,
    stripeCustomerId: 'cus_test_' + crypto.randomBytes(6).toString('hex'), stripeSubscriptionId: 'sub_test_' + crypto.randomBytes(6).toString('hex'),
    stripeSessionId: 'cs_test_' + crypto.randomBytes(8).toString('hex'), cardLast4: String(b.card || '').replace(/\D/g, '').slice(-4) || null };
  state.patronSubscriptions.push(sub); saveState();
  res.redirect(`/patrons/checkout?tier=${t.id}&done=1`);
}
function postPatronManage(req, res){
  const b = req.body || {};
  const email = String(b.email || '').trim().toLowerCase();
  const sub = [...state.patronSubscriptions].reverse().find(s => s.email === email);
  if (sub && ['pause', 'resume', 'cancel'].includes(b.op)){
    sub.status = b.op === 'pause' ? 'paused' : b.op === 'resume' ? 'active' : 'cancelled';
    sub.updatedAt = new Date().toISOString(); saveState();
  }
  res.redirect('/patrons/manage?email=' + encodeURIComponent(email));
}

/* ---------- loyalty API ---------- */
function publicMember(m){ return { code: m.code, name: m.name, stamps: m.stamps, freeDrinks: m.freeDrinks }; }
function apiLoyaltyJoin(req, res){
  const name = String((req.body || {}).name || '').trim();
  const phone = String((req.body || {}).phone || '').replace(/[^\d+]/g, '');
  if (!name) return res.status(400).json({ error: 'Tell us your name.' });
  if (phone.replace(/\D/g, '').length < 10) return res.status(400).json({ error: 'Add your mobile number.' });
  let m = state.loyaltyMembers.find(x => x.phone === phone);
  if (m) return res.json({ member: publicMember(m), returning: true });
  m = { code: 'INK-' + crypto.randomBytes(3).toString('hex').toUpperCase(), name: name.slice(0, 120), phone, stamps: 0, freeDrinks: 0, createdAt: new Date().toISOString() };
  state.loyaltyMembers.push(m); saveState();
  res.json({ member: publicMember(m), returning: false });
}
function apiLoyaltyLookup(req, res){
  const q = String((req.body || {}).lookup || '').trim();
  if (!q) return res.status(400).json({ error: 'Type your code (INK-…) or mobile number.' });
  const digits = q.replace(/\D/g, '');
  const m = state.loyaltyMembers.find(x => x.code.toLowerCase() === q.toLowerCase()) || (digits.length >= 10 ? state.loyaltyMembers.find(x => x.phone.replace(/\D/g, '') === digits || x.phone.replace(/\D/g, '') === digits.replace(/^44/, '0')) : null);
  if (!m) return res.status(404).json({ error: 'No card found for that code or number — join below instead.' });
  res.json({ member: publicMember(m) });
}
function apiPatronCoffee(req, res){
  const email = String((req.body || {}).email || '').trim().toLowerCase();
  const sub = [...state.patronSubscriptions].reverse().find(s => s.email === email && s.status === 'active');
  const v = sub ? getCoffeeVoucher(sub) : null;
  if (!v) return res.status(404).json({ error: 'No active Regular or VIP subscription for that email.' });
  res.json({ code: v.code, month: v.month, redeemed: !!v.redeemedAt });
}

/* ---------- staff auth (PIN set by Rob on first use; no default) ---------- */
function hashPin(pin){ const salt = crypto.randomBytes(16).toString('hex'); return salt + ':' + crypto.scryptSync(String(pin), salt, 32).toString('hex'); }
function checkPin(pin, stored){
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const test = crypto.scryptSync(String(pin), salt, 32).toString('hex');
  return test.length === hash.length && crypto.timingSafeEqual(Buffer.from(test), Buffer.from(hash));
}
const sign = s => crypto.createHmac('sha256', SESSION_SECRET).update(s).digest('hex');
function staffToken(){ const exp = Date.now() + 12 * 3600e3; return `${exp}.${sign('staff:' + exp)}`; }
function isStaff(req){
  const tok = req.headers['x-staff-token'] || (req.headers.authorization || '').replace(/^Bearer /, '');
  if (!tok || typeof tok !== 'string') return false;
  const [exp, sig] = tok.split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const expect = sign('staff:' + exp);
  return sig.length === expect.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect));
}
function requireStaff(req, res, next){ if (!isStaff(req)) return res.status(401).json({ error: 'Staff only.' }); next(); }
const pinAttempts = new Map();
function pinRateLimited(ip){ const r = pinAttempts.get(ip); return r && r.until > Date.now(); }
function pinFailed(ip){ const r = pinAttempts.get(ip) || { count: 0, until: 0 }; r.count++; if (r.count >= 5){ r.until = Date.now() + 5 * 60e3; r.count = 0; } pinAttempts.set(ip, r); }

/* ---------- directory refresh from What's On UK ---------- */
const WOU_REGIONS = ['north-wales', 'cheshire', 'liverpool', 'london', 'south-east', 'south-west', 'east-of-england', 'west-midlands', 'east-midlands', 'north-west', 'north-east', 'yorkshire', 'wales', 'scotland', 'northern-ireland'];
function timeFromText(tt){
  if (!tt) return '';
  const s = String(tt);
  let m = s.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/); if (m) return `${m[1].padStart(2, '0')}:${m[2]}`;
  m = s.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i);
  if (m){ let h = parseInt(m[1], 10) % 12; if (/pm/i.test(m[3])) h += 12; return `${String(h).padStart(2, '0')}:${m[2] || '00'}`; }
  return '';
}
function mapWouEvent(e){
  const noteParts = [];
  if (e.endDate && e.startDate && e.endDate !== e.startDate) noteParts.push(`On now, runs until ${fmtDate(e.endDate)}`);
  if (e.priceText) noteParts.push(e.priceText);
  else if (e.timeText && !timeFromText(e.timeText)) noteParts.push(e.timeText);
  return { name: e.title, area: e.town || e.city || '', venue: e.venue || '', address: [e.venue, e.town].filter(Boolean).join(', '),
    category: e.category || 'Other', eventDate: e.startDate, eventTime: timeFromText(e.timeText), featured: false,
    blurb: e.blurb || '', note: noteParts.join(' · '), phone: '', imageUrl: e.image || '', imageCredit: '',
    websiteUrl: e.id ? `${WOU_BASE}/event/${e.id}-${slugify(e.title)}` : (e.sourceUrl || '') };
}
function replaceImportedListings(fresh){
  /* Staff-added listings (tickets link is not a What's On UK event page)
     are always kept; imported ones are replaced wholesale. Imports that
     duplicate a kept listing (same name + date) are skipped. */
  const kept = state.directory.filter(l => !(l.websiteUrl || '').startsWith(WOU_BASE));
  const keptKeys = new Set(kept.map(l => `${slugify(l.name)}|${l.eventDate}`));
  let maxId = kept.reduce((m, l) => Math.max(m, l.id || 0), 0);
  const seen = new Set(); const imported = [];
  for (const l of fresh){
    if (!l.name || !isoDate(l.eventDate)) continue;
    const key = `${slugify(l.name)}|${l.eventDate}|${slugify(l.venue || l.area || '')}`;
    if (seen.has(key) || keptKeys.has(`${slugify(l.name)}|${l.eventDate}`)) continue;
    seen.add(key);
    imported.push({ ...l, id: ++maxId });
  }
  state.directory = [...kept, ...imported];
  state.directoryUpdatedAt = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' });
  saveState();
  return { kept: kept.length, added: imported.length, total: state.directory.length };
}
async function refreshDirectoryFromWou(){
  const all = [];
  for (const region of WOU_REGIONS){
    try {
      const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 15000);
      const r = await fetch(`${WOU_BASE}/api/events?region=${region}`, { signal: ctl.signal });
      clearTimeout(timer);
      if (!r.ok) continue;
      const j = await r.json();
      for (const e of (j.events || [])) all.push(mapWouEvent(e));
    } catch(e){ /* one region failing must not sink the refresh */ }
  }
  if (!all.length) return { ok: false, error: 'No events fetched from What\'s On UK.' };
  return { ok: true, ...replaceImportedListings(all) };
}
/* In-process daily refresh (Rob's plan: the directory updates daily).
   Checks every 30 minutes; refreshes once per London day after 09:12.
   DIRECTORY_AUTO_REFRESH=0 turns it off (e.g. if an external job drives
   POST /api/directory/refresh instead). */
let lastAutoRefreshDay = '';
function scheduleDailyRefresh(){
  if (/^(0|false|off)$/i.test(process.env.DIRECTORY_AUTO_REFRESH || '')) return;
  setInterval(async () => {
    try {
      const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date());
      const g = t => parts.find(x => x.type === t).value;
      const mins = (+g('hour')) * 60 + (+g('minute'));
      const day = todayLondon();
      if (mins >= 9 * 60 + 12 && lastAutoRefreshDay !== day){ lastAutoRefreshDay = day; await refreshDirectoryFromWou(); }
    } catch(e){}
  }, 30 * 60e3).unref();
}

/* ---------- staff API ---------- */
function staffData(req, res){
  res.json({ bookings: state.bookings, enquiries: state.enquiries, events: state.events, regulars: state.regulars, hours: state.hours,
    directory: state.directory, directoryUpdatedAt: state.directoryUpdatedAt,
    merch: merchList(),
    loyaltyMembers: state.loyaltyMembers, patronSubscriptions: state.patronSubscriptions, coffeeVouchers: state.coffeeVouchers,
    stripe: stripeCfg(), ads: adsConfig(),
    marketingList: [...new Map(state.bookings.filter(b => b.marketing && b.email).map(b => [b.email.toLowerCase(), b.email])).values()] });
}

/* ---------- app ---------- */
const app = express();
app.disable('x-powered-by');
app.use(compression());
app.use(express.urlencoded({ extended: false, limit: '64kb' }));
app.use(express.json({ limit: '2mb' }));
app.use((req, res, next) => { loadState().then(() => next()).catch(next); });
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h' }));

app.get('/healthz', (req, res) => res.json({ ok: true }));
app.get('/ads.txt', (req, res) => { const cfg = state ? adsConfig() : { clientId: ADSENSE_ENV }; res.type('text/plain'); res.send(cfg.clientId ? `google.com, ${cfg.clientId.replace(/^ca-/, '')}, DIRECT, f08c47fec0942fa0\n` : '# AdSense publisher ID not set yet\n'); });
app.get('/robots.txt', (req, res) => { res.type('text/plain'); res.send(`User-agent: *\nAllow: /\nDisallow: /staff\nDisallow: /api/\nSitemap: ${BASE}/sitemap.xml\n`); });
app.get('/llms.txt', (req, res) => { res.type('text/plain'); res.send(`# ink. Art Gallery & Lounge\n\n> Lounge bar and working art gallery at 7 Abergele Road, Colwyn Bay LL29 7RS. Gigs, open mics, jazz, hardcore nights, art exhibitions and printing.\n\n- Our Events: ${BASE}/events\n- Events Directory (UK-wide, from What's On UK): ${BASE}/directory\n- Gallery: ${BASE}/gallery\n- Merch (printed to order by Printful in the UK): ${BASE}/merch\n- Patrons: ${BASE}/patrons\n- Book a table: ${BASE}/book\n- Loyalty: ${BASE}/loyalty\n- Visit: ${BASE}/visit\n`); });
app.get('/sitemap.xml', (req, res) => {
  const t = todayLondon();
  const urls = ['/', '/events', '/directory', '/gallery', '/merch', '/patrons', '/book', '/loyalty', '/visit'];
  const dirUrls = state.directory.filter(l => (l.eventDate || '') >= t).map(l => dirPath(l));
  const body = [...urls, ...dirUrls].map(u => `<url><loc>${BASE}${u}</loc></url>`).join('');
  res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${body}</urlset>`);
});
app.get('/og-image.png', (req, res) => res.sendFile(path.join(__dirname, 'public', 'ink-logo.png')));

app.get('/', homePage);
app.get('/events', eventsPage);
app.get('/directory', directoryPage);
app.get('/directory/event/:slug', directoryEventPage);
app.get('/directory/submit', directorySubmitPage);
app.post('/directory/submit', postDirectorySubmit);
app.get('/gallery', galleryPage);
app.post('/enquire', postEnquire);
app.get('/merch', merchPage);
app.get('/patrons', patronsPage);
app.get('/patrons/checkout', patronsCheckoutPage);
app.post('/patrons/checkout', postPatronCheckout);
app.get('/patrons/manage', patronsManagePage);
app.post('/patrons/manage', postPatronManage);
app.get('/book', bookPage);
app.post('/book', postBook);
app.get('/loyalty', loyaltyPage);
app.get('/visit', visitPage);
app.get('/privacy', legalPage('privacy'));
app.get('/terms', legalPage('terms'));
app.get('/cookies', legalPage('cookies'));

app.post('/api/loyalty/join', apiLoyaltyJoin);
app.post('/api/loyalty/lookup', apiLoyaltyLookup);
app.post('/api/patrons/coffee', apiPatronCoffee);

/* Directory import/refresh for the daily job: header x-import-token. */
function requireImportToken(req, res, next){
  if (!IMPORT_TOKEN) return res.status(503).json({ error: 'IMPORT_TOKEN is not set on the server.' });
  if ((req.headers['x-import-token'] || '') !== IMPORT_TOKEN) return res.status(401).json({ error: 'Bad import token.' });
  next();
}
app.post('/api/directory/import', requireImportToken, (req, res) => {
  const list = Array.isArray(req.body && req.body.listings) ? req.body.listings : null;
  if (!list) return res.status(400).json({ error: 'Body must be { listings: [...] }.' });
  const clean = list.map(l => ({ name: String(l.name || '').slice(0, 200), area: String(l.area || '').slice(0, 120), venue: String(l.venue || '').slice(0, 200),
    address: String(l.address || '').slice(0, 300), category: String(l.category || 'Other').slice(0, 60), eventDate: isoDate(l.eventDate) || '', eventTime: timeFromText(l.eventTime || ''),
    featured: !!l.featured, blurb: String(l.blurb || '').slice(0, 1200), note: String(l.note || '').slice(0, 300), phone: String(l.phone || '').slice(0, 40),
    imageUrl: cleanUrl(l.imageUrl || ''), imageCredit: String(l.imageCredit || '').slice(0, 200), websiteUrl: cleanUrl(l.websiteUrl || '') }));
  res.json({ ok: true, ...replaceImportedListings(clean) });
});
app.post('/api/directory/refresh', requireImportToken, async (req, res) => { const r = await refreshDirectoryFromWou(); res.status(r.ok ? 200 : 502).json(r); });

/* Staff auth + data */
app.get('/api/staff/status', (req, res) => res.json({ pinSet: !!state.settings.staffPinHash }));
app.post('/api/staff/set-pin', (req, res) => {
  if (state.settings.staffPinHash) return res.status(409).json({ error: 'A staff PIN is already set.' });
  const pin = String((req.body || {}).pin || '');
  if (pin.length < 4 || pin.length > 32) return res.status(400).json({ error: 'PIN must be 4–32 characters.' });
  state.settings.staffPinHash = hashPin(pin); saveState();
  res.json({ token: staffToken() });
});
app.post('/api/staff/login', (req, res) => {
  const ip = req.ip || '';
  if (pinRateLimited(ip)) return res.status(429).json({ error: 'Too many tries — wait five minutes.' });
  if (!state.settings.staffPinHash) return res.status(409).json({ error: 'No staff PIN set yet.' });
  if (!checkPin(String((req.body || {}).pin || ''), state.settings.staffPinHash)){ pinFailed(ip); return res.status(401).json({ error: 'Wrong PIN.' }); }
  pinAttempts.delete(ip);
  res.json({ token: staffToken() });
});
app.post('/api/staff/change-pin', requireStaff, (req, res) => {
  const b = req.body || {};
  if (!checkPin(String(b.currentPin || ''), state.settings.staffPinHash)) return res.status(401).json({ error: 'Current PIN is wrong.' });
  const pin = String(b.newPin || '');
  if (pin.length < 4 || pin.length > 32) return res.status(400).json({ error: 'PIN must be 4–32 characters.' });
  state.settings.staffPinHash = hashPin(pin); saveState();
  res.json({ ok: true });
});
app.get('/api/staff/data', requireStaff, staffData);
app.post('/api/staff/booking', requireStaff, (req, res) => {
  const b = state.bookings.find(x => x.id === (req.body || {}).id);
  if (!b) return res.status(404).json({ error: 'Booking not found.' });
  if (['confirmed', 'declined', 'new'].includes(req.body.status)) b.status = req.body.status;
  saveState(); res.json({ ok: true });
});
app.post('/api/staff/enquiry', requireStaff, (req, res) => {
  const e = state.enquiries.find(x => x.id === (req.body || {}).id);
  if (!e) return res.status(404).json({ error: 'Enquiry not found.' });
  if (['done', 'new'].includes(req.body.status)) e.status = req.body.status;
  saveState(); res.json({ ok: true });
});
app.post('/api/staff/event', requireStaff, (req, res) => {
  const b = req.body || {};
  const isRegular = !!b.isRegular;
  const coll = isRegular ? state.regulars : state.events;
  if (b.delete){ const i = coll.findIndex(x => x.id === b.id); if (i >= 0) coll.splice(i, 1); saveState(); return res.json({ ok: true }); }
  const clean = { title: String(b.title || '').slice(0, 160), category: String(b.category || 'Other').slice(0, 60), blurb: String(b.blurb || '').slice(0, 600),
    priceNote: String(b.priceNote || '').slice(0, 120), startTime: String(b.startTime || ''), endTime: String(b.endTime || ''),
    date: isRegular ? null : (isoDate(b.date) || ''), regularNote: String(b.regularNote || '').slice(0, 160), isRegular };
  if (!clean.title) return res.status(400).json({ error: 'Title needed.' });
  if (b.id){ const ex = coll.find(x => x.id === b.id); if (ex) Object.assign(ex, clean); }
  else coll.push({ id: Math.max(0, ...state.events.map(x => x.id || 0), ...state.regulars.map(x => x.id || 0)) + 1, ...clean });
  saveState(); res.json({ ok: true });
});
app.post('/api/staff/hours', requireStaff, (req, res) => {
  const hours = Array.isArray((req.body || {}).hours) ? req.body.hours : null;
  if (!hours || hours.length !== 7) return res.status(400).json({ error: 'Seven day rows needed.' });
  state.hours = hours.map(h => ({ day: String(h.day), open: String(h.open || '09:00'), close: String(h.close || '23:00'), closed: !!h.closed }));
  saveState(); res.json({ ok: true });
});
app.post('/api/staff/directory', requireStaff, (req, res) => {
  const b = req.body || {};
  if (b.delete){ const i = state.directory.findIndex(x => x.id === b.id); if (i >= 0) state.directory.splice(i, 1); saveState(); return res.json({ ok: true }); }
  const clean = { name: String(b.name || '').slice(0, 200), area: String(b.area || '').slice(0, 120), venue: String(b.venue || '').slice(0, 200),
    address: String(b.address || '').slice(0, 300), category: String(b.category || 'Other').slice(0, 60), eventDate: isoDate(b.eventDate) || '', eventTime: timeFromText(b.eventTime || ''),
    featured: !!b.featured, blurb: String(b.blurb || '').slice(0, 1200), note: String(b.note || '').slice(0, 300), phone: String(b.phone || '').slice(0, 40),
    imageUrl: cleanUrl(b.imageUrl || ''), imageCredit: String(b.imageCredit || '').slice(0, 200), websiteUrl: cleanUrl(b.websiteUrl || '') };
  if (!clean.name || !clean.eventDate) return res.status(400).json({ error: 'Name and date needed.' });
  if (b.id){ const ex = state.directory.find(x => x.id === b.id); if (ex) Object.assign(ex, clean); }
  else state.directory.push({ id: state.directory.reduce((m, l) => Math.max(m, l.id || 0), 0) + 1, ...clean });
  saveState(); res.json({ ok: true });
});
app.post('/api/staff/merch', requireStaff, (req, res) => {
  const b = req.body || {};
  const list = merchList();
  if (b.delete){ const i = list.findIndex(x => x.id === b.id); if (i >= 0) list.splice(i, 1); saveState(); return res.json({ ok: true }); }
  const price = Number(b.price);
  const clean = { name: String(b.name || '').slice(0, 160), description: String(b.description || '').slice(0, 1000),
    price: isFinite(price) ? Math.max(0, Math.round(price * 100) / 100) : NaN,
    category: MERCH_CATEGORIES.includes(b.category) ? b.category : 'Other',
    imageUrl: cleanUrl(b.imageUrl || ''), printfulUrl: cleanUrl(b.printfulUrl || ''),
    soldOut: !!b.soldOut, active: b.active === undefined ? true : !!b.active,
    sortOrder: parseInt(b.sortOrder, 10) || 0 };
  if (!clean.name || !isFinite(clean.price)) return res.status(400).json({ error: 'Name and price needed.' });
  if (b.id){ const ex = list.find(x => x.id === b.id); if (ex) Object.assign(ex, clean); }
  else list.push({ id: list.reduce((m, p) => Math.max(m, p.id || 0), 0) + 1, ...clean });
  saveState(); res.json({ ok: true });
});
app.post('/api/staff/ads', requireStaff, (req, res) => {
  const b = req.body || {};
  state.settings.ads = { enabled: !!b.enabled, clientId: String(b.clientId || '').trim().slice(0, 40), slotId: String(b.slotId || '').trim().slice(0, 40) };
  saveState(); res.json({ ok: true, ads: state.settings.ads });
});
app.post('/api/staff/stripe', requireStaff, (req, res) => {
  const b = req.body || {};
  state.settings.stripe = { enabled: !!b.enabled, mode: b.mode === 'live' ? 'live' : 'test', publishableKey: String(b.publishableKey || '').trim().slice(0, 200),
    supporterLink: cleanUrl(b.supporterLink || ''), regularLink: cleanUrl(b.regularLink || ''), vipLink: cleanUrl(b.vipLink || ''), portalLink: cleanUrl(b.portalLink || '') };
  saveState(); res.json({ ok: true, stripe: state.settings.stripe });
});
app.post('/api/staff/stamp', requireStaff, (req, res) => {
  const b = req.body || {};
  const m = state.loyaltyMembers.find(x => x.code.toLowerCase() === String(b.code || '').toLowerCase());
  if (!m) return res.status(404).json({ error: 'No member with that code.' });
  if (b.op === 'stamp'){ m.stamps++; state.stampLog.unshift({ memberCode: m.code, op: 'stamp', at: new Date().toISOString() }); }
  else if (b.op === 'redeem'){ if (m.stamps < 6) return res.status(400).json({ error: 'Not enough stamps for a free drink.' }); m.stamps -= 6; m.freeDrinks++; state.stampLog.unshift({ memberCode: m.code, op: 'redeem', at: new Date().toISOString() }); }
  else return res.status(400).json({ error: 'Unknown op.' });
  saveState(); res.json({ ok: true, member: publicMember(m) });
});
app.post('/api/staff/redeem-coffee', requireStaff, (req, res) => {
  const code = String((req.body || {}).code || '').trim().toUpperCase();
  const v = state.coffeeVouchers.find(x => x.code === code);
  if (!v) return res.json({ ok: false, message: 'Code not recognised.' });
  if (v.month !== monthKey()) return res.json({ ok: false, message: 'That code is not for this month.' });
  if (v.redeemedAt) return res.json({ ok: false, message: 'That code has already been used.' });
  const sub = state.patronSubscriptions.find(s => s.id === v.subscriptionId);
  if (!sub || sub.status !== 'active') return res.json({ ok: false, message: 'That patron\'s subscription is not active.' });
  v.redeemedAt = new Date().toISOString(); saveState();
  res.json({ ok: true, message: `Free coffee redeemed for ${sub.email} (${tierById(sub.tier)?.name || sub.tier}).` });
});
app.post('/api/staff/refresh-directory', requireStaff, async (req, res) => { const r = await refreshDirectoryFromWou(); res.status(r.ok ? 200 : 502).json(r); });

app.get('/staff', (req, res) => { res.setHeader('X-Robots-Tag', 'noindex, nofollow'); res.sendFile(path.join(__dirname, 'public', 'staff.html')); });

app.use((req, res) => res.status(404).send(layout(req, { title: 'Not found | ink.', desc: 'Page not found.', path: req.path, robots: 'noindex,follow', body: '<section class="wrap section"><h1>Not found</h1><p>That page isn\'t on these walls. <a href="/">Home</a> · <a href="/events">Our Events</a> · <a href="/directory">Events Directory</a></p></section>' })));

loadState().then(() => {
  app.listen(PORT, () => console.log(`ink. website listening on ${PORT} (base ${BASE})`));
  scheduleDailyRefresh();
}).catch(e => { console.error('Failed to load state', e); process.exit(1); });
