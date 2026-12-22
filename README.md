# ink. Art Gallery & Lounge — new website (production build)

The deployable version of the `ink-gallery` prototype Space, built so
inkgallery.co.uk can be pointed at it (Phase 1 of the Wix changeover plan in
`../files/ink-wix-changeover-plan/`). Same content, pages and data as the
prototype, as a single Express app in the pattern of Rob's other two live
sites (The Graff Caff ordering app, What's On UK). SSR for SEO/AEO.
Postgres on Render; a `data.json` file locally. **No AI images** — Rob's own
round balaclava logo, licensed photos, or typography/pattern treatments only.

## What's inside

- **Home** — hero with the logo and open-now status, Coming up (ink.'s own
  events), opening hours, Graff Caff banner, The regulars, loyalty + patron
  teasers, link cards, Instagram feed section (@ink.gallery.wales snapshot,
  seeded from the prototype).
- **Our Events** (`/events`) — ink.'s own dated events (seeded from the
  prototype's calendar list, kept current in Staff) + the six regulars,
  with schema.org Event ItemList.
- **Events Directory** (`/directory`) — UK-wide directory pulled from
  What's On UK (seeded with the prototype's 228 listings of 22 Dec 2026),
  search + area + category filters, an ad slot after every 4th listing, and
  an individual page per event (`/directory/event/<id>-<slug>`) with SEO
  title/meta, schema.org Event + FAQPage JSON-LD, an "In short" summary and
  a when/where/how-much/tickets FAQ built only from the listing's own data.
  A "Submit an event" form lands in Staff → Enquiries.
- **Gallery** — the prototype's four tiles, exhibit + printing enquiry
  forms, the team section, Instagram feed.
- **Patrons** (`/patrons`) — Supporter £2 / Regular £10 / VIP £50, verbatim
  prototype perks (free monthly coffee on Regular + VIP only; **no space
  hire anywhere**). Stripe in **test mode** exactly like the prototype:
  simulated checkout records the subscription (Stripe-style customer /
  subscription / session IDs + card last 4), patrons can pause/resume/cancel
  at `/patrons/manage`, and active Regular/VIP patrons get a monthly
  one-time coffee voucher code that staff redeem in the Staff area. When
  Rob creates the live Stripe account and pastes the three Payment Links
  into Staff → Patrons & Stripe, Subscribe buttons go straight to Stripe's
  hosted checkout. **No Stripe account has been created; no bank details
  or ID are collected by this app, ever.**
- **Book a table** (`/book`) — the prototype's form (Whereabouts select,
  optional marketing email that only exists when the box is ticked; server
  rejects consent without a valid email). Bookings land in Staff.
- **Loyalty** (`/loyalty`) — join with name + mobile, member code INK-XXXXXX,
  six stamps = a free drink; staff add stamps / redeem in the Staff area.
- **Staff** (`/staff`, not linked from the customer UI except the footer
  "Staff login") — PIN-gated on the server for every read and change. **No
  default PIN ships**: Rob sets it on first unlock. Tabs: Bookings,
  Enquiries, Our Events & Hours, Events Directory & Ads (listing CRUD,
  Refresh now, AdSense settings), Patrons & Stripe (MRR, subscriptions,
  Stripe config form), Loyalty & Coffee (stamps, coffee voucher redeem),
  PIN change. Login is rate-limited (5 wrong tries = 5-minute lockout).
- **AdSense** — publisher `ca-pub-5391260860854460`; `/ads.txt` serves
  `google.com, pub-5391260860854460, DIRECT, f08c47fec0942fa0`. Manual
  units only, Auto Ads off, consent-gated, and **hidden site-wide while
  `ADS_ENABLED` is off** (the default) — flip it on in Render env or in
  Staff → Events Directory & Ads once Rob confirms the account status
  (there is an unresolved discrepancy about whether ink.'s AdSense is
  live or under review; this build does not assume either way). GA4 is
  likewise consent-gated and off until `GA_MEASUREMENT_ID` is set; staff
  pages are never tagged.
- **Directory daily refresh** — an in-process job re-pulls every What's On
  UK region from `https://whatsonuk.co.uk/api/events` once a day after
  09:12 Europe/London (set `DIRECTORY_AUTO_REFRESH=0` to disable), or
  `POST /api/directory/refresh` / `POST /api/directory/import` with the
  `IMPORT_TOKEN` header for an external job. Staff-added listings (whose
  tickets link is not a What's On UK event page) are always kept.

## Run locally

```bash
npm install
SESSION_SECRET=dev npm start   # http://localhost:3000  (staff: /staff)
npm test                       # smoke tests (temp port, file storage)
```

Without `DATABASE_URL` it stores data in `data.json` (dev only — gitignored).
On Render it uses Postgres.

## Deploy on Render (Rob's account, ~$13/month total) — STILL TO DO

Nothing below has been done yet. Steps 1–2 need a GitHub sign-in (the other
repos were pushed from this environment via a GitHub Codespace browser
flow); steps 3–6 happen in Rob's Render account; step 7 is DNS and needs
Rob's go-ahead on the day (Phase 1 of the changeover plan).

1. Create a GitHub repo under `doodlesndrips` (e.g. `ink-gallery-website`)
   and push this folder — it is committed locally and one push away.
   **Do not commit `.env` or `data.json`** (both gitignored).
2. Prove the push path with this first push before relying on it for fixes.
3. Render Dashboard → **New → Blueprint** → connect the repo → it reads
   `render.yaml` (Web Service starter $7/month + Postgres basic-256mb
   $6/month). Confirm billing when prompted.
4. Environment variables (Dashboard → service → Environment) — the blueprint
   sets most; the ones Rob/Bombaclart must fill:
   - `IMPORT_TOKEN` — long random string (directory refresh job).
   - `GA_MEASUREMENT_ID` — only if Rob wants GA on this site.
   - Leave `ADS_ENABLED=false` until the AdSense status check (Phase 0).
5. Deploy, check `https://<service>.onrender.com/healthz`, click through
   every page on a phone-sized screen, set the staff PIN (Rob, first unlock
   at `/staff`).
6. Compare the deployed site against the prototype side by side at phone
   width before calling it the new site.
7. **Changeover day (Rob-approved, Phase 1):** Render → Settings → Custom
   Domains → add `inkgallery.co.uk` + `www.inkgallery.co.uk`; follow
   Render's exact DNS instructions at the registrar/Wix DNS. Keep the Wix
   site up until DNS propagates; set redirects for the main old Wix
   addresses (patrons, what's on, local guide, contact). Existing patrons
   keep paying through Wix until August 2027 (Phase 2 of the plan) — the
   new site takes **new** patrons via Stripe once Rob creates the live
   account and pastes the Payment Links into Staff → Patrons & Stripe.

## Known differences from the prototype (deliberate)

- The prototype's footer line "Prototype redesign — the live site would sit
  on inkgallery.co.uk." is dropped (this *is* the live-site build).
- The Instagram feed is the prototype's 22 Dec 2026 snapshot, rendered as
  cards linking to Instagram (no third-party embeds). Refreshing it means
  replacing `src/instagram-seed.json` or the stored rows — there is no
  Instagram API connection in this build.
- Loyalty wording nuance carried over as-is: the Loyalty page says "Six
  stamps earns a free drink" while the Home teaser says "drink the sixth
  on us". Flagged for Rob to settle before launch.
- Footer/contact phone is the prototype's 01492 702203. (Rob said on
  22 Dec 2026 to use his mobile 07592 508024 instead of the Google-listed
  landline for ink. on forms/details — decide before launch whether the
  site footer follows that too.)

## Decisions

- Site footer phone: KEEP the landline 01492 702203 (Rob, 22 Dec 2026). Do not swap it for his mobile — the mobile-instead-of-landline rule applies to forms, not the site footer.
