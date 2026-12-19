# Gelatin Partner SDK

A small, typed TypeScript client for Gelatin's partner booking API. With it, your platform can list Gelatin DJs, send booking requests, hand organizers to Gelatin's hosted booking page to negotiate and pay, and read each booking's status back.

- Zero runtime dependencies, uses the built-in `fetch`
- Server and browser entry points; the API key only ever lives on your server
- Idempotency keys and safe retries by default
- [OpenAPI 3.1 spec](openapi/partner-api.openapi.json) included. The API is plain HTTPS + JSON, so any language works without this package.

> **Pre-release (`0.1.0-alpha`).** The contract may change before 1.0. Pin to a tag. What changed in each release: [CHANGELOG](CHANGELOG.md).

## What this is, in plain words

Gelatin books DJs for events. A **partner** is a company with its own events website that wants its organizers to book Gelatin DJs. The journey has five steps:

1. Your website shows a list of Gelatin DJs.
2. The organizer picks DJs and suggests a fee. Your server sends that to Gelatin as a booking request.
3. The organizer places a card hold for each DJ, either **on your page** in Stripe's checkout form that Gelatin provides, or on a **Gelatin booking page** with your logo on it (see "Taking payment: two ways"). No money moves yet. If a DJ comes back with a different price, your website sends the organizer to a **Gelatin booking page** with your logo on it to review it.
4. The organizer comes back to your website.
5. When the DJ accepts, Gelatin takes the payment. Your server asks Gelatin for each booking's status whenever it wants to show it.

This package is the code your **server** uses to talk to Gelatin. It saves you writing the web requests by hand. A few terms:

- **Server vs browser:** your server is the computer running your backend code. The browser is the organizer's screen. The API key must only ever be on your server.
- **API key:** a long secret password Gelatin issues, starting `gel_test_` (sandbox) or `gel_live_` (live). Keep it in your server's environment settings, never in code or the browser.
- **Sandbox:** Gelatin's practice environment with fake money (Stripe test mode). Build and test there first.
- **Idempotency key:** a label on each write, so that if a request is sent twice (say, after a network blip), Gelatin does it only once. This package sets these for you.

Not using JavaScript? Every call is a plain HTTPS request with JSON, described in the OpenAPI file, so any language works.

## Install

```sh
npm install @gelatinbookings/partner-sdk
```

Or with pnpm, yarn or bun: `pnpm add @gelatinbookings/partner-sdk`. Requires Node.js 20 or later.

While the package is in alpha, pin an exact version, for example `@gelatinbookings/partner-sdk@0.1.0-alpha.12`. Releases are published to npm from this repository's GitHub Actions, with provenance. Installing from a GitHub tag (`github:gelatinbookings/gelatin-partner-sdk#v0.1.0-alpha.12`) still works.

## Configure

Gelatin issues your partner slug and API key. Sandbox keys start with `gel_test_` and only work against the sandbox (Stripe test mode); live keys start with `gel_live_`.

```sh
# .env — server only, never ship the key to the browser
GELATIN_API_BASE=https://staging.gelatinbookings.com/v1/partners/<your-partner-slug>
GELATIN_API_KEY=gel_test_…
```

```ts
import { createPartnerClient } from "@gelatinbookings/partner-sdk/server";

const gelatin = createPartnerClient({
  baseUrl: process.env.GELATIN_API_BASE!,
  apiKey: process.env.GELATIN_API_KEY!,
});
```

## The journey in five calls

```ts
// 1. List DJs. Pass the event date to get availability.
const page = await gelatin.listDjs({ city: "Atlanta", date: "2026-11-14", limit: 20 });

// 2. Send the organizer's booking request, one entry per DJ. Only your event ID and the
//    organizer's ID are needed; Gelatin makes the booking and request IDs, and the SDK
//    keys the write on a hash of the request, so a retry is the same booking.
const booking = await gelatin.submitBookingRequests({
  external_event_id: "event_123",
  organizer: { external_user_id: "user_7", email: "organizer@example.com", display_name: "Sam Rivera" },
  event: {
    name: "Friday Social",
    starts_at: "2026-11-14T22:00:00-05:00",
    ends_at: "2026-11-15T02:00:00-05:00",
    time_zone: "America/New_York",
    venue_name: "The Warehouse",
    venue_address: "123 Example St, Atlanta, GA 30303", // optional; the DJ sees it
  },
  requests: [
    { dj_id: page.items[0].id, initial_offer: { currency: "usd", dj_fee_cents: 30000 } },
  ],
  authorization_placement: "partner_event_flow", // Full; "gelatin_portal_handoff" for Light (step 3)
  return_url: "https://your-site.example/events/event_123",
});

// 3. Take payment in ONE of two ways. Not both: see "Taking payment: two ways".

// EITHER Full: the organizer pays on your page, in Stripe's embedded checkout, one DJ
//    at a time. Give these two values to that organizer's browser, which mounts the checkout.
const { client_secret, publishable_key } = await gelatin.createPaymentSession({
  external_event_id: "event_123",
  external_user_id: "user_7",
  resource: { kind: "request", id: booking.engagements[0].request_id },
});

// OR Light: the organizer pays in Gelatin's co-branded portal (submit with
//    "gelatin_portal_handoff"). Full uses this too, for a DJ's counteroffer.
//    The link is one-use and expires in 60 seconds, so make it on click and redirect at once.
const launch = await gelatin.createPortalLaunch({
  external_event_id: "event_123",
  external_user_id: "user_7",
  resource: { kind: "request", id: booking.engagements[0].request_id },
  return_url: "https://your-site.example/events/event_123",
});
redirect(launch.launch_url);

// 4. The organizer comes back to your return_url.

// 5. Read status whenever you need it, by your own event ID.
const status = await gelatin.getEventBookings("event_123");
```

A runnable version is in [`examples/quickstart.ts`](examples/quickstart.ts).

For a complete website, see the [Next.js partner example](examples/nextjs/README.md): a small events site you can run against the sandbox and click through the whole journey, including payment, the DJ's reply and live status.

Gelatin never calls your server. Status is pull-only: read it when the organizer comes back, when they open the event, or on a schedule. Pass `{ ifNoneMatch: lastEtag }` to skip unchanged reads: the result is `{ modified: false }` until something changes, then `{ modified: true, etag, data }`.

## Portal URLs: use `launch_url` and `profile_page_url`

Gelatin's organizer portal lives at the root of your portal host (`/launch`, `/events`, `/djs/{slug}`, …). Every portal URL the API returns comes in two forms:

| Use | Deprecated (no removal date yet) |
| --- | --- |
| `createPortalLaunch(...).launch_url`: `https://<portal origin>/launch#token=…` | `url`: the same link as `/partner/launch#token=…` |
| `profile_page_url` on catalog DJs, alternates and lineup entries: `https://<portal origin>/djs/{slug}` | `profile_url`: the same page as `/partner/djs/{slug}` |

The deprecated forms keep working: they redirect to the root page, keeping the `#token=…`. Move when you're ready. If your code checks the launch URL's path, accept `/launch`. Against an older Gelatin server that sends only the old fields, the client fills `launch_url` and `profile_page_url` from them.

## Taking payment: two ways

Gelatin always takes the payment. The organizer places a card hold for each DJ, and Gelatin charges it when the DJ accepts. Your choice is **where the organizer types their card**: on Gelatin's co-branded booking page (Light) or on your own page (Full). Choose when you submit, with `authorization_placement`. `createPortalLaunch` is the Light payment step. `createPaymentSession` is the Full one.

| | Light: pay in Gelatin's portal | Full: Stripe checkout on your page |
| --- | --- | --- |
| Submit with | `authorization_placement: "gelatin_portal_handoff"` | `authorization_placement: "partner_event_flow"` |
| Payment call | `createPortalLaunch`, then redirect | `createPaymentSession` on your server, plus Stripe.js in the browser |
| Does the organizer leave your site? | Yes, to Gelatin's co-branded page, then back to your `return_url` | No. A DJ's counteroffer still goes to Gelatin |
| Several DJs | One visit: from the launched DJ, "All DJs for this event" reaches the rest | One checkout per DJ, or [one for every DJ](#on-your-own-page-full) when saved cards are on for you |
| Your work | One server call and a redirect | A server route, a browser component, and status reads |
| Pick it when | You want the quickest integration | You want the organizer to stay on your page |
| Scopes | `requests:write` (submit), `launch:write` (launch), `bookings:read` (status) | The same: `createPaymentSession` also needs `launch:write` |

Listing DJs needs `catalog:read` either way, so one key with all four scopes covers both. A Full integration still calls `createPortalLaunch` for counteroffers.

### Light: pay in Gelatin's portal

1. Submit with `authorization_placement: "gelatin_portal_handoff"`.
2. When the organizer clicks to pay, call `createPortalLaunch`. It returns `{ launch_url, url, expires_at }`: `launch_url` is a one-use link to Gelatin's co-branded booking page that expires in about 60 seconds (`url` is the same link in its deprecated older form; see [Portal URLs](#portal-urls-use-launch_url-and-profile_page_url)). Redirect straight away, and never make one ahead of time. Each call gets a fresh key, so each click gets a new link.
3. The organizer reviews and pays there. Gelatin's page links back to your `return_url`, whose origin must be registered with Gelatin.
4. When they're back, read `getEventBookings`. A DJ still waiting for the card hold is `authorization_required`, and becomes `requested` once the hold is placed.

### Full: Stripe checkout on your page

1. Submit with `authorization_placement: "partner_event_flow"`.
2. **Server:** `createPaymentSession({ external_event_id, external_user_id, resource: { kind: "request", id: request_id } })` returns `{ client_secret, publishable_key, total_cents, currency }`.
3. Send only `client_secret` and `publishable_key` to **that organizer's** browser. Never log them. `total_cents` and `currency` are for your own display; never compute the total yourself.
4. **Browser:** mount Stripe's embedded checkout with [`@stripe/stripe-js`](https://www.npmjs.com/package/@stripe/stripe-js):

   ```ts
   import { loadStripe } from "@stripe/stripe-js";

   const stripe = await loadStripe(publishableKey);
   const checkout = await stripe!.createEmbeddedCheckoutPage({
     fetchClientSecret: async () => clientSecret,
     onComplete: () => showConfirming(), // not "paid" yet: see step 5
   });
   checkout.mount("#gelatin-checkout");
   ```

5. **When it completes, don't trust the browser.** `onComplete` doesn't place the hold. Gelatin records the hold only when Stripe's signed webhook arrives, usually within seconds. Show "Confirming…" and poll `getEventBookings` from your server, or use the [browser status watcher](#browser-status-refresh), until that DJ moves from `authorization_required` to `requested`.

The Next.js example's [`app/pay-button.tsx`](examples/nextjs/app/pay-button.tsx) is the working reference, with its server route in [`lib/handlers.ts`](examples/nextjs/lib/handlers.ts). [Paying on your page](#paying-on-your-page) has more detail.

### Show the quote before they pay

`getEventQuote(eventId)` returns what the organizer is about to authorize: each DJ still waiting for a hold, with the DJ fee, Gelatin's service fee, card processing and that DJ's total, the event total, a quote number and when it's valid until. It also says what happens to the money in plain words (`payment_steps`) and states Gelatin's cancellation terms (`cancellation_terms`, each with when it applies). Every figure is the stored offer's, the same one the hold is placed for, so show these numbers rather than adding anything up yourself. On a Full integration, show the quote, a link to `terms_url` and an "I agree" tick before you mount the checkout. Gelatin's own page (Light) shows the same quote and asks for the same agreement, and emails the organizer a copy.

```ts
const quote = await gelatin.getEventQuote("event_123");
if (quote.djs.length === 0) return; // nothing waits for a hold
render(quote.quote_number, quote.djs, quote.total_cents, quote.payment_steps, quote.cancellation_terms, quote.terms_url);
```

The quote number changes whenever any line does, so read it again if the organizer comes back later. Needs `bookings:read`; an unknown event, or another partner's, is `404 not_found`.

### Gotchas

- **One DJ per payment session, unless saved cards are on for you.** With `resource: { kind: "request" }`, a booking with three DJs needs three checkouts. With saved cards on, [one checkout covers every DJ](#on-your-own-page-full). Stripe allows one embedded checkout on a page at a time, so call `checkout.destroy()` before mounting the next.
- **`409 portal_required` means "use the portal for this DJ".** You get it when the DJ countered, so the offer on the table is no longer the organizer's own. You also get it when that DJ's hold was already started on Gelatin's page. Fall back to `createPortalLaunch` for that request and redirect.
- **A second click returns the same checkout.** Gelatin keeps one open hold per offer and returns it whichever idempotency key asks, so a double click or a retry never makes two holds.
- **`409 offer_changed`:** the offer changed, was already paid, or expired. Read status before offering payment again.

## One checkout for every DJ (saved card)

> **Off by default, testing only.** This is a per-partner switch that Gelatin sets for you (`organizer_card_mode`: `per_hold`, the default, or `saved_card`). It isn't released for live money until Gelatin's Terms and your agreement to it are signed off. The consent wording itself is final.

With it on, an organizer booking several DJs enters their card once per event instead of once per DJ. Gelatin still holds and charges each DJ separately. A saved card belongs to the one event it was saved for: it only ever holds that event's DJs, and the organizer's next event gets its own checkout and its own card. Gelatin never shows or reuses one event's card on another event; Stripe's own Link or the browser may offer to fill the card in.

**What the organizer sees, on the portal's event page (`/event`, "All DJs for this event"):**

1. A "Pay once for your DJs" panel lists the DJs whose offers are waiting for a hold, with the total, and a consent checkbox.
2. "Save card and hold for …" opens one embedded Stripe Checkout in **setup mode**. It saves the card and charges nothing.
3. Gelatin then places **one hold per DJ** on that card, each for that DJ's own total. Each is a manual-capture hold, charged only if that DJ accepts, exactly like a Checkout hold. A hold the bank wants confirmed (3-D Secure) is completed on the same page.
4. If a DJ on this event still needs a hold, the panel reads "Hold with your saved card" and holds in one click. The card is removed from Stripe once this event's bookings are all settled.

**How you get the organizer there:**

- **No launch opens the event page directly.** `createPortalLaunch` (`kind: "request"` or `"booking"`) opens that one DJ's page. The session covers the whole event, so "All DJs for this event" on that page reaches the panel. Gelatin's own emails to the organizer open the event page directly.
- **Light partners need no change.** Keep launching as you do. The panel appears for organizers of a partner with the switch on.
- **Full partners:** one checkout on your own page, below.

**What you'll see per DJ in `getEventBookings`:** the same statuses as today, with no new values.

- **While Gelatin places a hold in the background:** `authorization_required` until the hold is confirmed, then `requested`.
- **A background hold the card refuses:** that DJ stays `authorization_required` (`reauthorization_required` after a counteroffer). Gelatin emails the organizer a "payment needed" link, and that DJ's page offers to authorize with the same card or another. If the organizer is on your site, mint a `createPortalLaunch` for that request. Other DJs' holds are unaffected.
- **A DJ added to the event later is held automatically** on the event's saved card: a new `submitBookingRequests` for the same `external_event_id` and organizer, or an alternate the organizer picks in the portal. It is an off-session hold within the same limits, with a receipt. You don't need to do anything. A DJ added to another event is never held on this one's card.
- **A new offer is held again automatically** on the saved card. This covers a DJ's counteroffer the organizer accepts and the organizer's own counteroffer. The new hold is placed first and the old one released after. The DJ reads `reauthorization_required` until the new hold is in place, then moves on exactly as with a Checkout hold. You don't need to do anything.

**Receipts and limits.** Every hold on a saved card emails the organizer a receipt. Each organizer's new holds, across all their events, stay within limits Gelatin sets: per hold, per day, and new DJs per day. A hold over a limit is refused, that DJ stays `authorization_required`, and the organizer gets a "payment needed" email. Gelatin doesn't try that DJ on the card again.

### On your own page (Full)

> **Verify on the sandbox first.** This is new in `0.1.0-alpha.8` and is still being checked end to end in Gelatin's sandbox.

With saved cards on for you, your page can take one card for every DJ on the event, and the organizer never leaves your site.

Each event gets its own checkout: an organizer's second event asks for a card again.

1. **Book and pay in one call.** Send `submitBookingRequests` with `payment: "event_checkout"` (and `authorization_placement: "partner_event_flow"`). The key needs `launch:write` as well as `requests:write`. The result carries `event_checkout`: `{ client_secret, publishable_key, total_cents, currency, dj_count }`, where `total_cents` covers every DJ the card will hold. Or, for a booking you already sent, call `createEventPaymentSession({ external_event_id, external_user_id })` for the same result.
2. **Mount it** exactly like a per-DJ checkout ([Paying on your page](#paying-on-your-page)). It is a **setup** checkout: it saves the card and charges nothing. Gelatin shows the consent inside it, above its button, so you don't render any consent yourself.
3. **Gelatin holds each DJ in the background** once Stripe confirms the card to Gelatin, usually within seconds. Each DJ gets their own hold, receipt and limits, as above. Show "Confirming…" and read `getEventBookings` until each DJ leaves `authorization_required`.
4. **Any DJ still `authorization_required`** had a hold the card refused, needed 3-D Secure for, or was over a limit. Mint a `createPortalLaunch` for that request; the organizer finishes it in Gelatin.

A replay of the same submission returns the same booking and the same open checkout, and so does a repeat `createEventPaymentSession`.

**When it can't open:**

| You get | Meaning | Do this |
| --- | --- | --- |
| `409 event_checkout_unavailable` from `submitBookingRequests` | Saved cards aren't on for you. Nothing was created. | Send it again without `payment`, and use `createPaymentSession` per DJ |
| `event_checkout_error: { code: "nothing_to_pay" }` | Every DJ on the event is held, or being held. This includes DJs you just added to an event whose card is already saved: Gelatin holds them on that card. | Read `getEventBookings` |
| `event_checkout_error: { code: "event_checkout_unavailable" }` in a `201` | The event's card is saved, but it already refused a DJ who still needs payment | `createPaymentSession` or `createPortalLaunch` for each DJ still `authorization_required` |
| `event_checkout_error: { code: "temporarily_unavailable" }` | The booking was made; Stripe or Gelatin is briefly unavailable | Call `createEventPaymentSession` |
| `403 forbidden_scope` | The key lacks `launch:write` | Add the scope, or send without `payment` |

`createEventPaymentSession` answers the same codes as `409` errors. The Next.js example's offer step ([`app/offer/offer-form.tsx`](examples/nextjs/app/offer/offer-form.tsx)) books and mounts the checkout from one call, and falls back to paying per DJ when the checkout isn't available.

## Finding DJs

### Choosing a city

`@gelatinbookings/partner-sdk/places` ships the list a city picker needs, with no request: `US_STATES` (all 50 states plus DC) and `US_MAJOR_CITIES`, each state's major cities with a point. The cities are the Census Bureau's 200 most populous places plus each state's largest (Vintage 2024 estimates and 2024 Gazetteer points, both public domain).

`listCities()` returns the same cities grouped by state, plus any other city where your catalog has a DJ, each with `dj_count`: how many DJs `listDjs` returns for its `label`. That counts DJs whose profile names the city and, for a listed city, DJs whose service radius covers it, so a big city with no local DJs still shows the ones who travel there. A city with no DJs keeps `dj_count: 0`; list it rather than hiding it. `filterCityDirectory(directory, query)` narrows the list the way Gelatin's picker does: by the start of a city's name, or every city in a state ("GA") or country ("US").

```ts
import { filterCityDirectory } from "@gelatinbookings/partner-sdk/places";

const georgia = filterCityDirectory(await gelatin.listCities(), "GA");
const djs = await gelatin.listDjs({ city: georgia.countries[0].regions[0].cities[0].label });
```

`listDjs({ city })` accepts a city with or without its state: `"Atlanta, GA"`, `"Atlanta"` and `"Atlanta, Georgia"` are the same city. Neither call returns coordinates or radii.

### Only the DJs free that night

With a `date`, every DJ carries `available` for that night. Add `available: true` to list only the DJs who are free then, so a page never holds a DJ the organizer can't book. It needs `date`. Without it, every DJ is listed with their own `available`.

```ts
const free = await gelatin.listDjs({ city: "Atlanta, GA", date: "2026-11-14", available: true });
```

Availability is advisory: a DJ can be booked between your read and your request, and Gelatin checks again when you send it (`409 dj_unavailable`). An empty page can mean nobody is free that night or nobody matches the search at all. To tell them apart, ask again without `available` (one DJ is enough), and offer a different date if DJs match.

### A city with no DJs yet

When the organizer picks a city with `dj_count: 0`, say Gelatin isn't there yet and offer to tell them when DJs are. Once they say yes, send their email with the city's `label`. It needs the `requests:write` scope and counts against your write quota. Gelatin keeps one sign-up per email, city and partner: a repeat answers `already_subscribed`. The answer never contains the email or anyone else's sign-up, and Gelatin sends no email from this call.

```ts
const { status } = await gelatin.joinCityWaitlist({ email, city: "Boise, ID", consent: true, source: "empty_state" });
// "subscribed" or "already_subscribed"
```

### A DJ who isn't on Gelatin yet

When the organizer wants a DJ your catalog doesn't have, take the DJ's name and email and send them with the organizer and event you'd send for a booking. Gelatin emails the DJ an invitation that names the organizer, the event, the date and the venue, and quotes the note. Gelatin sends the only email, so send none yourself. The invite carries no offer: you book the DJ the usual way once they can be booked. It needs the `requests:write` scope and counts against your write quota.

```ts
const result = await gelatin.inviteTalent("event_123", {
  organizer, // the same Organizer a booking sends
  event,     // the same EventDetails, plus an optional `city`
  talent: { name: "Marcus Webb", email: "marcus@example.com" },
  note: "Two hours of house to open the night.", // optional, up to 500 characters
});

if (result.status === "already_on_gelatin") {
  // Already in your catalog, and not emailed. result.dj_id is ready for submitBookingRequests.
} else {
  // "sent" or "already_invited"; result.invite_id
}
```

Three refusals are worth showing the organizer, each a `PartnerApiError` the client does not retry:

| `code` | Status | What happened |
| --- | --- | --- |
| `invite_limit_reached` | 409 | The organizer has sent ten invites in 24 hours, or the event already has five open invites. |
| `event_started` | 400 | The event's `starts_at` isn't in the future. |
| `conflict` | 409 | This `external_event_id` belongs to another organizer. |

An invite expires when the event starts, and Gelatin sends no reminder. The answer never says whether an address already has a Gelatin account: unless the DJ is in your catalog, it is `sent`.

`getEventTalentInvites` lists an event's invites and where each stands. It needs `bookings:read`.

```ts
const read = await gelatin.getEventTalentInvites("event_123", { ifNoneMatch: lastEtag });
if (read.modified) {
  for (const invite of read.data.invites) {
    // invite.status: "invited" | "joined" | "bookable" | "expired"
    // invite.dj_id: the catalog id at "bookable", otherwise null
  }
}
```

`joined` means the DJ has a Gelatin profile but can't be booked yet, usually because payouts aren't set up. At `bookable` they are in your catalog and `dj_id` goes straight into a booking request. Before that you get back only the name and email you sent. Gelatin emails the organizer once when a DJ they invited becomes bookable, so read this while the organizer's page is open and not on a timer in the background.

### Filtering by budget

`@gelatinbookings/partner-sdk/budget` exports `BUDGET_BANDS`: under $300, $300–600, $600–1,000 and $1,000+, each with a `key`, a display `label` and its cent bounds. Show them as checkboxes and pass the ticked keys as `listDjs({ budget })`; several bands return DJs in any of them, and no bands means any budget.

A DJ is in a band when the minimum rate they really charge is at least its lower bound and below its upper bound, so $300 exactly is in $300–600, $600 in $600–1,000 and $1,000 in $1,000+. DJs who keep their rate private are filtered on that same rate, so they still appear when they're affordable, but their `published_rate_cents` stays null. A DJ with no rate on file is in no band. Budget combines with `city` and `date`, and a `next_cursor` only continues the same bands.

```ts
import { BUDGET_BANDS } from "@gelatinbookings/partner-sdk/budget";

const djs = await gelatin.listDjs({ city: "Atlanta, GA", date: "2026-11-14", budget: ["300_to_600", "600_to_1000"] });
```

### Choosing a genre

Each catalog DJ carries `genres`: up to six from the DJ's profile, in the DJ's own order (an empty array when the DJ lists none). `listGenres({ city, budget })` returns the genres your DJs in that city (and budget bands, when given) list, busiest first, each with `dj_count`: how many DJs `listDjs({ city, budget, genre })` returns for its `name`. Only genres with DJs are listed, so a typeahead built from it never offers a term that finds nobody. Ask again when the city changes, and drop a picked genre the new city doesn't have.

`listDjs({ genre })` ignores case, accents, spaces and punctuation, so `"Deep-House"` and `"deep house"` find the same DJs. There is no synonym list yet: `"D&B"` does not find `"Drum and Bass"`. A genre no DJ lists returns an empty page. `@gelatinbookings/partner-sdk/genres` applies the same rule with no request: `genreKey`, `filterGenres(directory, query)` for the typeahead, and `findGenre(directory, picked)` to check a picked genre against a new city.

```ts
import { findGenre } from "@gelatinbookings/partner-sdk/genres";

const directory = await gelatin.listGenres({ city: "Atlanta, GA" });
// Drop a genre picked for another city that Atlanta's DJs don't list.
const genre = picked && findGenre(directory, picked) ? picked : undefined;
const djs = await gelatin.listDjs({ city: "Atlanta, GA", genre, date: "2026-11-14" });
```

### One DJ's profile and calendar

When an organizer opens a DJ from your list, `getDj(dj.id)` returns everything public about them:
- bio, photo and gallery (cover image, set artwork and public video links);
- every genre, verified draw and published rate;
- rating and up to ten recent reviews;
- where to listen, every public social (Instagram and TikTok included);
- upcoming public nights and the profile links.

It never returns contact details. There's no email or phone, and emails, phone numbers and chat links typed into a bio or review come back as `[removed]`. Reviews carry their words, day and venue only, never who wrote them. A DJ you can't list (unknown, excluded or inactive) is a `404 not_found`, the same as an unknown id.

`getDjAvailability(dj.id, { from, to })` returns each day in the range, `available` or `unavailable`, by the same rules as `listDjs`' `available`. The range is at most 90 days, starting no earlier than yesterday. It never says why a day is busy. Pass the event's `time_zone` to judge each day midnight to midnight there, as a set window is judged. Like the catalog it's advisory: Gelatin checks again when you send the request.

```ts
const dj = await gelatin.getDj(picked.id);
if (dj.modified) render(dj.data); // keep dj.etag and pass it as ifNoneMatch next time

const calendar = await gelatin.getDjAvailability(picked.id, { from: "2026-11-01", to: "2026-11-30", time_zone: "America/New_York" });
if (calendar.modified) markBusy(calendar.data.days.filter((day) => day.status === "unavailable").map((day) => day.date));
```

### After a DJ passes

When a request ends without a booking (`getEventBookings` status `declined`, `expired` or `cancelled`), don't leave the slot empty. `listAlternates(eventId, requestId)` returns up to five DJs who are open that night. They're in the event's city (by name, or by a service radius that reaches a bundled city) and either publish a rate within the organizer's last offered fee plus a fifth or publish none. The DJ who passed and every DJ already asked for this event are left out. A request that is still live answers `409 request_active`.

The result also carries the night, the city, the budget and your own event details, so Offer can start your usual request flow pre-filled. Reading alternates books, holds and charges nothing.

```ts
const alternates = await gelatin.listAlternates(event.external_event_id, request.request_id);
// alternates.items: PublicDj[]; alternates.event: { name, venue_name, venue_address, starts_at, ends_at, time_zone }
```

Gelatin's own booking page shows the same list. Its Offer button returns the organizer to the `return_url` you registered, with `gelatin_request_id` (the lost request) and `gelatin_offer_dj` (the chosen DJ) added. Check that the request is one of yours, then start a new request for that DJ, for example by calling `listAlternates` again.

### A public event page

For a public event page, read the lineup rather than the status feed. It carries names, profile links and photos, a confirmed DJ's set time and sound when known, and no prices:

```ts
const lineup = await gelatin.getEventLineup("event_123", { includePending: true, ifNoneMatch: lastEtag });
if (lineup.modified) renderLineup(lineup.data.entries); // each entry: dj_id, name, status, profile_page_url, profile_url (deprecated), image_url, set_starts_at, set_ends_at, sound
```

When the organizer chooses a DJ's set time in your flow, pass it to `listDjs({ set: { starts_at, ends_at, time_zone } })` in place of `date`, so `available` answers for that window, and send the same `set_starts_at` and `set_ends_at` on the DJ's request. The DJ names their own `sound` on their booking; the lineup returns it once they are confirmed, and nothing on a `pending` entry.

### Values that depend on your partner settings

Three behaviours are set per partner by Gelatin and default to the full integration; ask Gelatin to change them. Field names and types never change, only the values:

- `profile_page_url` opens the DJ's co-branded page on your registered portal origin, or Gelatin's own `/djs/{slug}` page when you have none or choose Gelatin links. The deprecated `profile_url` is the same page.
- `city` in `listDjs`, `listGenres` and alternates, and the counts in `listCities`, include other spellings of the city and DJs whose service radius covers it. With exact-name matching, only DJs whose profile city is exactly the text you send match.
- After a DJ passes, Gelatin's booking page can send the organizer back to your `return_url` with an Offer link (default), show the list only, or let the organizer send the offer to another DJ right there, so you need no code for alternates.

## Request and response shapes

Every shape is a named, commented type in [`src/types.ts`](src/types.ts), in the same order as the journey. Each nested object has its own name, so you can build a request from parts:

```ts
import type { BookingRequest, DjRequest, EventDetails, Organizer } from "@gelatinbookings/partner-sdk/types";

const organizer: Organizer = { external_user_id: "user_7", email: "organizer@example.com" };
const event: EventDetails = {
  name: "Friday Social",
  starts_at: "2026-11-14T22:00:00-05:00",
  ends_at: "2026-11-15T02:00:00-05:00",
  time_zone: "America/New_York",
  venue_name: "The Warehouse",
};
const requests: DjRequest[] = [
  { dj_id: "<PublicDj.id>", initial_offer: { currency: "usd", dj_fee_cents: 30000 } },
];
const body: BookingRequest = {
  external_event_id: "event_123",
  organizer,
  event,
  requests,
  authorization_placement: "partner_event_flow",
  return_url: "https://your-site.example/events/event_123",
};
```

| Call | Sends | Gets back |
| --- | --- | --- |
| `listDjs` | `DjCatalogQuery` | `DjCatalogPage` of `PublicDj` |
| `submitBookingRequests` | `BookingRequest` (`Organizer`, `EventDetails`, `DjRequest` with `DjOffer`) | `BookingRequestResult`, one `BookingRequestEngagement` per DJ |
| `createPaymentSession` | `PaymentSessionRequest` | `PaymentSessionResult` |
| `createPortalLaunch` | `PortalLaunchRequest` (`LaunchResource`) | `PortalLaunchResult` |
| `getEventBookings` | your event ID | `ConditionalEventBookings`: `EventBookings` → `PartnerBooking` → `DjBookingStatus` |
| `getOrganizerStanding` | your community ID | `OrganizerStanding` with `OwedAmount` entries (Make a Deal only) |

The old names `DjRequestSubmission`, `LaunchSessionRequest`, `LaunchSessionResult` and `EventBookingProjection` still work as aliases.

## IDs you send (proposed)

A submission needs two of your IDs: `external_event_id` and the organizer's `external_user_id`.
- `external_booking_id` is optional. Send it if you already have one: Gelatin accepts it once.
- Each `external_request_id` is optional. A missing one is derived as `gelatin:…`, returned in `engagements[].external_request_id`, and named in a `409 dj_unavailable` along with `dj_id`. Use `request_id` for later calls.
- `external_submission_id` is deprecated: Gelatin accepts and ignores it.

Without a booking ID, the `Idempotency-Key` is what makes a retry the same booking, and a send under a new key is a new booking on the same event. That's how you add DJs later. The SDK's default key is a hash of the request, so a retry is safe. One consequence: asking the same DJ again later with an identical request returns the first booking. Pass your own `idempotencyKey` (or a booking ID) for a deliberate second ask.

## Cancelling a booking

`previewCancellation(bookingId)` says what cancelling one DJ's booking would do now; show its `rule.text` and amounts to the organizer before they confirm. `cancelBooking(bookingId)` applies the same plan. `bookingId` is the engagement's `booking_id` from `submitBookingRequests`.

```ts
const preview = await gelatin.previewCancellation(bookingId);
if (preview.cancellable && (await confirmWithOrganizer(preview.rule.text, preview.refund_cents))) {
  await gelatin.cancelBooking(bookingId); // key defaults to `cancel:{bookingId}`; a resend returns the same answer
}
```

Before the DJ accepts, cancelling is free and the card hold is released. After the charge: 7 or more days out, everything is refunded except card processing; between 48 hours and 7 days, the DJ keeps half their fee; inside 48 hours, the DJ keeps all of it. Once the event starts, `cancelBooking` fails with `409 not_cancellable`. On Make a Deal nothing is refunded, and `dj_keeps_cents` is what the organizer owes the DJ directly. Afterwards `getEventBookings` shows the request as `cancelled` and `getEventLineup` drops the DJ. To change the date, cancel and send a new request.

## Paying on your page

`createPaymentSession` answers `{ client_secret, publishable_key, total_cents, currency }` for the organizer's own request. Send `client_secret` and `publishable_key` to that organizer's browser only (never log them), and mount Stripe's checkout with [`@stripe/stripe-js`](https://www.npmjs.com/package/@stripe/stripe-js):

```ts
import { loadStripe } from "@stripe/stripe-js";

const stripe = await loadStripe(publishableKey);
const checkout = await stripe!.createEmbeddedCheckoutPage({
  fetchClientSecret: async () => clientSecret,
  onComplete: () => showConfirming(), // then re-read status from your server
});
checkout.mount("#gelatin-checkout");
// Call checkout.destroy() before mounting another: Stripe allows one per page.
```

- Card details go straight to Stripe. The form shows the DJ fee, Gelatin's service fee and card processing, and names Gelatin as the seller.
- Finishing the form doesn't place the hold by itself. Gelatin records the hold when Stripe confirms it, usually within seconds, and `getEventBookings` then shows `requested` instead of `authorization_required`.
- It only works for the offer the organizer submitted. For a DJ's counteroffer the call answers `409 portal_required`: create a portal launch and send the organizer to Gelatin.
- If your site sets a Content Security Policy, allow Stripe's [documented sources](https://docs.stripe.com/security/guide#content-security-policy).

## Make a Deal and organizer standing

> **Off by default.** Make a Deal is a per-partner setting that Gelatin turns on only by agreement. Until it is on for your integration, none of this section applies: a request with `deal: "make_a_deal"` is refused with `400 invalid_request`, and `getOrganizerStanding` answers `404 not_found`. Bookings work exactly as described above.

When Gelatin enables Make a Deal for your integration, a request can say `deal: "make_a_deal"` instead of the default `confirm_and_book`. There is no card hold and no Gelatin charge: the DJ sees the offer straight away, accepting confirms the booking, and the organizer pays the DJ directly. Make a Deal needs `organizer.community_ref`, your ID for the community that runs the event.

What makes the organizer pay is their community's standing. After the night, the DJ tells Gelatin whether they were paid. While a community owes a DJ, a booking request for any event it runs, or from the organizer who owes, fails with `403 organizer_owes`. Gate your own "Add talent" control on the standing instead of waiting for that refusal:

```ts
const standing = await gelatin.getOrganizerStanding(communityId, { externalUserId: userId });
if (!standing.may_add_talent) showOwed(standing.owed); // each DJ, amount and due date, oldest first
```

The block lifts as soon as the DJ confirms payment. A booked DJ is never cancelled because money is owed. There is no standing webhook; read it when you need it. It needs the `bookings:read` scope.

## Idempotency and retries

| Call | Default `Idempotency-Key` | Why it's safe |
| --- | --- | --- |
| `submitBookingRequests` | `submission:<sha-256 of the request>`, or `booking:<external_booking_id>` when you send one | The same request always gets the same key, so a retry returns the original result, and different content never shares a key. With a booking ID, Gelatin accepts it once: a resend returns the original result; a different body gets `409 conflict`. |
| `cancelBooking` | `cancel:<bookingId>` | One cancellation per booking: a resend returns the same answer. |
| `createPortalLaunch` | a fresh random key per call | Every click needs its own one-use link. Retries of that call reuse its key. |
| `createPaymentSession` | a fresh random key per call | Gelatin keeps one open hold per offer and returns it whichever key asks, so a second click gets the same checkout. |

Pass `{ idempotencyKey }` to use your own. `idempotencyKeyFor("booking", id)` joins IDs safely: it escapes each part and rejects blank parts, line breaks and keys over 255 characters.

Every call retries network errors, timeouts, `429` and `503`, up to 3 attempts, with the same key each time. It honours `Retry-After` up to 10 seconds and otherwise backs off with jitter. Each attempt times out after 15 seconds. Other `4xx` responses are never retried, and aborting your `signal` stops retrying at once.

```ts
createPartnerClient({ baseUrl, apiKey, retries: { maxAttempts: 1 }, timeoutMs: 30_000 });
```

## Errors

Failed calls throw `PartnerApiError` with `status`, a safe `code` and the `requestId` to quote to Gelatin support. Raw response bodies are not kept.

| Status | `code` | Meaning |
| --- | --- | --- |
| 400 | `invalid_request`, `invalid_query` | The input failed validation, including a `return_url` outside your registered sites. Fix it; don't retry. |
| 401 | `unauthorized` | The key is wrong, revoked, or from the other environment |
| 403 | `forbidden_scope` | The key lacks the scope for this call |
| 403 | `organizer_owes` | Make a Deal only: the organizer's community owes a DJ. Read `getOrganizerStanding`; don't retry. |
| 404 | `resource_unavailable` | The launch target doesn't exist for your partner |
| 404 | `not_found` | `getOrganizerStanding` while Make a Deal is off for your integration |
| 409 | `dj_unavailable` | A DJ can't take the event; `externalRequestId` names the request and, on a submission, `djId` names the DJ. Nothing in the submission was saved. |
| 409 | `not_cancellable` | `cancelBooking` after the event has started |
| 409 | `conflict`, `idempotency_conflict` | An ID or key was reused with different content |
| 409 | `portal_required` | `createPaymentSession` on a DJ's counteroffer: send the organizer to Gelatin with a portal launch |
| 409 | `offer_changed` | The offer changed, was already paid or expired; read status |
| 409 | `event_checkout_unavailable` | One checkout for every DJ isn't on for you, or the event's card already refused a DJ who still needs payment; pay that DJ per DJ or through a portal launch |
| 409 | `nothing_to_pay` | `createEventPaymentSession` when every DJ on the event is held or being held; read status |
| 429 | `rate_limited` | Retried automatically after `Retry-After` |
| 503 | `temporarily_unavailable` | Retried automatically |

## Browser status refresh

```ts
import { startStatusWatcher } from "@gelatinbookings/partner-sdk/browser";

const watcher = startStatusWatcher({
  // Call your own backend route. Never call Gelatin with the key from the browser.
  // Resolve to { modified: false, etag } or { modified: true, etag, data }.
  read: (etag, signal) => readStatusFromYourBackend("event_123", { etag, signal }),
  onUpdate: (snapshot) => render(snapshot),
});

watcher.stop(); // when the screen closes
```

The watcher prevents overlapping reads, passes ETags through and pauses while the tab is hidden.

## Not available yet

`updateEvent` and `recordAttendance` are typed for an upcoming release and call routes that aren't live yet. `submitDjRequests` and `createLaunchSession` are older names for `submitBookingRequests` and `createPortalLaunch`.

## Development

```sh
npm install
npm test
npm run build
```

## License

[MIT](LICENSE) © GelatinBookings, LLC
