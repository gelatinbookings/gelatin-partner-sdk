import type {
  Money,
  AttendanceAggregate,
  AttendanceResult,
  AuthorizationAction,
  BookingActionKind,
  BookingRequest,
  BookingRequestResult,
  CancellationPreview,
  CancellationResult,
  CityDirectory,
  CityWaitlistRequest,
  CityWaitlistResult,
  ConditionalEventBookings,
  ConditionalDjAvailability,
  ConditionalEventLineup,
  ConditionalEventTalentInvites,
  ConditionalPartnerDj,
  DjAlternates,
  DjAvailability,
  DjAvailabilityQuery,
  DjLinkPlatform,
  DjCatalogPage,
  DjCatalogQuery,
  EventBookings,
  EventChange,
  EventChangeResult,
  EventLineup,
  EventTalentInvites,
  GenreDirectory,
  GenreQuery,
  LineupStatus,
  OrganizerStanding,
  EventQuote,
  NightTerms,
  PartnerDeal,
  PortalLaunchRequest,
  PortalLaunchResult,
  EventCheckoutError,
  EventPaymentSessionRequest,
  EventPaymentSessionResult,
  PaymentSessionRequest,
  PaymentSessionResult,
  PartnerBookingStatus,
  PartnerDjDetail,
  PublicDj,
  SubmissionResult,
  TalentInviteRequest,
  TalentInviteResult,
  TalentInviteStatus,
} from "./types.js";

export type PartnerClientOptions = {
  /** Full partner API base, for example https://api.example/v1/partners/example. */
  baseUrl: string;
  /** Server-only, partner-scoped key. Never pass this client to browser code. */
  apiKey: string;
  fetch?: typeof globalThis.fetch;
  /**
   * Automatic retries for network errors, timeouts, 429 and 503. Every attempt
   * reuses the same idempotency key, so a retried write never happens twice.
   * `maxAttempts: 1` turns retrying off.
   */
  retries?: { maxAttempts?: number; maxDelayMs?: number };
  /** Per-attempt time limit. An attempt that runs over is retried. */
  timeoutMs?: number;
};

export type WriteOptions = { idempotencyKey: string; signal?: AbortSignal };
/** `idempotencyKey` defaults per route; pass one to make your own retries line up. */
export type DefaultedWriteOptions = { idempotencyKey?: string; signal?: AbortSignal };
export type ReadOptions = { signal?: AbortSignal };

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_MAX_DELAY_MS = 10_000;
const DEFAULT_TIMEOUT_MS = 15_000;
const BASE_DELAY_MS = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class PartnerApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message = "Partner API request failed",
    readonly requestId: string | null = null,
    /** Set on `dj_unavailable`: the `external_request_id` whose DJ cannot take the event. */
    readonly externalRequestId: string | null = null,
    /** Set on a submission's `dj_unavailable`: the `dj_id` that cannot take the event. */
    readonly djId: string | null = null,
  ) {
    super(message);
    this.name = "PartnerApiError";
  }

  toJSON() {
    return { status: this.status, code: this.code, message: this.message, requestId: this.requestId, externalRequestId: this.externalRequestId, djId: this.djId };
  }
}

const STATUSES = new Set<PartnerBookingStatus>([
  "authorization_required", "requested", "negotiating", "reauthorization_required",
  "confirmed", "declined", "expired", "cancelled",
]);
const TIERS = new Set(["verified", "top_performer", "resident", "city_pillar"]);
const ACTIONS = new Set(["authorize", "review_terms", "reauthorize", "view_booking"]);
const LINEUP_STATUSES = new Set<LineupStatus>(["confirmed", "pending"]);

function invalidResponse(): never {
  throw new PartnerApiError(502, "invalid_response", "Partner API returned an invalid response");
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalidResponse();
  return value as Record<string, unknown>;
}

function string(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) return invalidResponse();
  return value;
}

function integer(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return invalidResponse();
  return value;
}

function optionalString(value: unknown): string | null {
  return value === null ? null : string(value);
}

function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) return invalidResponse();
  return value;
}

function literal<T extends string>(value: unknown, allowed: Set<T>): T {
  if (typeof value !== "string" || !allowed.has(value as T)) return invalidResponse();
  return value as T;
}

function amount(value: unknown): Money {
  const row = object(value);
  return {
    currency: string(row.currency),
    total_cents: integer(row.total_cents),
    // Make a Deal only; an older server and Confirm & Book send neither.
    ...(row.gelatin_charge_cents === undefined ? {} : { gelatin_charge_cents: integer(row.gelatin_charge_cents) }),
    ...(row.paid_directly_cents === undefined ? {} : { paid_directly_cents: integer(row.paid_directly_cents) }),
  };
}

function publicDj(item: unknown): PublicDj {
  const row = object(item);
  const draw = row.draw === null ? null : object(row.draw);
  if (typeof row.available !== "boolean") return invalidResponse();
  return {
    id: string(row.id),
    name: string(row.name),
    city: string(row.city),
    tier: literal(row.tier, TIERS) as PublicDj["tier"],
    profile_url: string(row.profile_url),
    // Additive: a server that predates it sends only profile_url.
    profile_page_url: row.profile_page_url === undefined ? string(row.profile_url) : string(row.profile_page_url),
    image_url: optionalString(row.image_url),
    // avg is newer than min/max/window, so an API that doesn't send it still parses.
    draw: draw ? { min: integer(draw.min), max: integer(draw.max), avg: draw.avg === undefined ? null : integer(draw.avg), window: string(draw.window) } : null,
    // Additive field: a server that predates it sends none.
    genres: row.genres === undefined ? [] : array(row.genres).map(string).slice(0, 6),
    published_rate_cents: row.published_rate_cents === null ? null : integer(row.published_rate_cents),
    available: row.available,
  };
}

function catalog(value: unknown): DjCatalogPage {
  const body = object(value);
  return { items: array(body.items).map(publicDj), next_cursor: optionalString(body.next_cursor) };
}

function djAlternates(value: unknown): DjAlternates {
  const body = object(value);
  const budget = object(body.budget);
  const event = object(body.event);
  if (typeof body.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.date)) return invalidResponse();
  return {
    request_id: string(body.request_id),
    dj_id: string(body.dj_id),
    date: body.date,
    city: optionalString(body.city),
    budget: { currency: string(budget.currency), dj_fee_cents: integer(budget.dj_fee_cents) },
    event: {
      name: string(event.name), venue_name: string(event.venue_name), venue_address: optionalString(event.venue_address),
      starts_at: string(event.starts_at), ends_at: string(event.ends_at), time_zone: string(event.time_zone),
    },
    items: array(body.items).map(publicDj),
  };
}

function cityDirectory(value: unknown): CityDirectory {
  const body = object(value);
  return {
    countries: array(body.countries).map((item) => {
      const country = object(item);
      return {
        code: optionalString(country.code),
        name: string(country.name),
        regions: array(country.regions).map((entry) => {
          const region = object(entry);
          return {
            code: optionalString(region.code),
            name: string(region.name),
            cities: array(region.cities).map((city) => {
              const row = object(city);
              return { name: string(row.name), label: string(row.label), dj_count: integer(row.dj_count) };
            }),
          };
        }),
      };
    }),
  };
}

function cityWaitlistResult(value: unknown): CityWaitlistResult {
  const body = object(value);
  if (body.status !== "subscribed" && body.status !== "already_subscribed") return invalidResponse();
  const city = object(body.city);
  return { status: body.status, city: { name: string(city.name), region: string(city.region), label: string(city.label) } };
}

const TALENT_INVITE_STATUSES = new Set<TalentInviteStatus>(["invited", "joined", "bookable", "expired"]);

function talentInviteResult(value: unknown): TalentInviteResult {
  const body = object(value);
  if (body.status === "already_on_gelatin") {
    if (body.invite_id !== undefined) return invalidResponse();
    return { status: body.status, dj_id: string(body.dj_id) };
  }
  if (body.status !== "sent" && body.status !== "already_invited") return invalidResponse();
  return { status: body.status, invite_id: string(body.invite_id) };
}

function eventTalentInvites(value: unknown): EventTalentInvites {
  const body = object(value);
  return {
    external_event_id: string(body.external_event_id),
    invites: array(body.invites).map((item) => {
      const row = object(item);
      const status = literal(row.status, TALENT_INVITE_STATUSES);
      // A DJ id comes with `bookable` and never before it.
      if ((status === "bookable") !== (row.dj_id !== undefined && row.dj_id !== null)) return invalidResponse();
      return {
        invite_id: string(row.invite_id),
        name: string(row.name),
        email: string(row.email),
        sent_at: string(row.sent_at),
        status,
        dj_id: status === "bookable" ? string(row.dj_id) : null,
      };
    }),
  };
}

function genreDirectory(value: unknown): GenreDirectory {
  const body = object(value);
  return {
    genres: array(body.genres).map((item) => {
      const row = object(item);
      return { name: string(row.name), dj_count: integer(row.dj_count) };
    }),
  };
}

function submissionResult(value: unknown): SubmissionResult {
  const body = object(value);
  return {
    submission_id: string(body.submission_id),
    partner_booking_id: string(body.partner_booking_id),
    requests: array(body.requests).map((item) => {
      const row = object(item);
      const action = object(row.authorization);
      const kind = literal(action.kind, new Set<AuthorizationAction["kind"]>(["portal", "in_flow"]));
      return {
        request_id: string(row.request_id),
        dj_id: string(row.dj_id),
        status: literal(row.status, new Set(["authorization_required"])),
        offer_revision: integer(row.offer_revision),
        amount: amount(row.amount),
        authorization: kind === "portal"
          ? { kind, url: string(action.url), expires_at: string(action.expires_at) }
          : { kind, bootstrap_url: string(action.bootstrap_url), expires_at: string(action.expires_at) },
        portal_url: string(row.portal_url),
      };
    }),
  };
}

function bookingRequestResult(value: unknown): BookingRequestResult {
  const body = object(value);
  return {
    group_id: string(body.group_id),
    event_id: string(body.event_id),
    engagements: array(body.engagements).map((item) => {
      const row = object(item);
      return {
        id: string(row.id),
        external_request_id: string(row.external_request_id),
        dj_id: string(row.dj_id),
        request_id: string(row.request_id),
        booking_id: string(row.booking_id),
        offer_id: string(row.offer_id),
        revision: integer(row.revision),
        total_cents: integer(row.total_cents),
        currency: string(row.currency),
        ...dealOf(row.deal),
      };
    }),
    ...(body.event_checkout === undefined ? {} : { event_checkout: eventPaymentSessionResult(body.event_checkout) }),
    ...(body.event_checkout_error === undefined ? {} : { event_checkout_error: eventCheckoutError(body.event_checkout_error) }),
  };
}

const EVENT_CHECKOUT_ERRORS = new Set(["nothing_to_pay", "event_checkout_unavailable", "resource_unavailable", "temporarily_unavailable"] as const);
function eventCheckoutError(value: unknown): EventCheckoutError {
  const body = object(value);
  return { code: literal(body.code, EVENT_CHECKOUT_ERRORS), message: string(body.message) };
}

/** Absent from servers older than Make a Deal; an unknown value is a bad response. */
function dealOf(value: unknown): { deal?: PartnerDeal } {
  return value === undefined ? {} : { deal: literal(value, DEALS) };
}
const DEALS = new Set<PartnerDeal>(["confirm_and_book", "make_a_deal"]);

function organizerStanding(value: unknown): OrganizerStanding {
  const body = object(value);
  if (typeof body.may_add_talent !== "boolean") return invalidResponse();
  return {
    community_ref: string(body.community_ref),
    may_add_talent: body.may_add_talent,
    amount_owed: amount(body.amount_owed),
    owed: array(body.owed).map((item) => {
      const row = object(item);
      return {
        external_request_id: string(row.external_request_id),
        dj_id: string(row.dj_id),
        reason: literal(row.reason, new Set(["unpaid_fee", "cancellation"] as const)),
        amount: amount(row.amount),
        due_at: string(row.due_at),
      };
    }),
  };
}

const CANCELLATION_BLOCKS = new Set(["event_started", "already_cancelled", "already_completed", "not_cancellable"] as const);
const CANCELLATION_RULES = new Set(["free_before_acceptance", "full_refund_7_days", "half_2_to_7_days", "dj_keeps_fee_under_48_hours"] as const);

const DOOR_TAKERS = new Set(["artist", "room", "split"] as const);
const PROVIDED_ITEMS = new Set(["sound", "booth", "lighting", "hospitality", "guest_list"] as const);

/** An offer's terms of the night; refuses anything outside the published shape. */
function nightTerms(value: unknown): NightTerms {
  const body = object(value);
  const terms: NightTerms = {};
  const note = (raw: unknown) => (raw === undefined ? {} : { note: string(raw) });
  if (body.bar_share !== undefined) {
    const share = object(body.bar_share);
    terms.bar_share = { percent: integer(share.percent), minimum_cents: integer(share.minimum_cents) };
  }
  if (body.door !== undefined) {
    const door = object(body.door);
    terms.door = { taker: literal(door.taker, DOOR_TAKERS), ...note(door.note) };
  }
  if (body.provided !== undefined) {
    const provided = object(body.provided);
    terms.provided = { items: array(provided.items).map((item) => literal(item, PROVIDED_ITEMS)), ...note(provided.note) };
  }
  return terms;
}

function eventQuote(value: unknown): EventQuote {
  const body = object(value);
  const event = object(body.event);
  return {
    external_event_id: string(body.external_event_id),
    quote_number: string(body.quote_number),
    issued_at: string(body.issued_at),
    valid_until: optionalString(body.valid_until),
    currency: string(body.currency),
    event: { name: string(event.name), venue_name: string(event.venue_name), time_zone: string(event.time_zone) },
    djs: array(body.djs).map((item) => {
      const row = object(item);
      return {
        external_request_id: string(row.external_request_id),
        request_id: string(row.request_id),
        dj_id: string(row.dj_id),
        dj_name: string(row.dj_name),
        starts_at: string(row.starts_at),
        ends_at: string(row.ends_at),
        dj_fee_cents: integer(row.dj_fee_cents),
        service_fee_cents: integer(row.service_fee_cents),
        processing_fee_cents: integer(row.processing_fee_cents),
        total_cents: integer(row.total_cents),
        charged: literal(row.charged, new Set(["dj_accepts", "on_hold"] as const)),
        respond_by: string(row.respond_by),
        // An older server sends no terms: read that as a flat fee.
        terms: row.terms === undefined || row.terms === null ? null : nightTerms(row.terms),
        // A Make a Deal line holds Gelatin's service fee alone; the DJ's fee is paid directly.
        // An older server sends neither: its lines are all Confirm & Book.
        deal: row.deal === undefined ? "confirm_and_book" as const : literal(row.deal, DEALS),
        paid_directly_cents: row.paid_directly_cents === undefined ? 0 : integer(row.paid_directly_cents),
      };
    }),
    dj_fee_cents: integer(body.dj_fee_cents),
    service_fee_cents: integer(body.service_fee_cents),
    processing_fee_cents: integer(body.processing_fee_cents),
    total_cents: integer(body.total_cents),
    payment_steps: array(body.payment_steps).map(string),
    cancellation_terms: array(body.cancellation_terms).map((item) => {
      const term = object(item);
      return { code: string(term.code), when: string(term.when), text: string(term.text) };
    }),
    terms_url: string(body.terms_url),
  };
}

function cancellationPreview(value: unknown): CancellationPreview {
  const body = object(value);
  const rule = object(body.rule);
  if (typeof body.cancellable !== "boolean" || typeof body.hold_released !== "boolean") return invalidResponse();
  return {
    booking_id: string(body.booking_id),
    deal: literal(body.deal, new Set(["confirm_and_book", "make_a_deal"] as const)),
    cancellable: body.cancellable,
    blocked_reason: body.blocked_reason === null ? null : literal(body.blocked_reason, CANCELLATION_BLOCKS),
    currency: string(body.currency),
    charged_cents: integer(body.charged_cents),
    refund_cents: integer(body.refund_cents),
    dj_keeps_cents: integer(body.dj_keeps_cents),
    gelatin_keeps_cents: integer(body.gelatin_keeps_cents),
    hold_released: body.hold_released,
    rule: { code: literal(rule.code, CANCELLATION_RULES), text: string(rule.text) },
  };
}

function cancellationResult(value: unknown): CancellationResult {
  const body = object(value);
  if (body.status !== "cancelled" || typeof body.already_cancelled !== "boolean") return invalidResponse();
  return { ...cancellationPreview(body), status: "cancelled", already_cancelled: body.already_cancelled };
}

function launchResult(value: unknown): PortalLaunchResult {
  const body = object(value);
  // Additive: a server that predates launch_url sends only url.
  return { launch_url: body.launch_url === undefined ? string(body.url) : string(body.launch_url), url: string(body.url), expires_at: string(body.expires_at) };
}

function paymentSessionResult(value: unknown): PaymentSessionResult {
  const body = object(value);
  return {
    client_secret: string(body.client_secret),
    publishable_key: string(body.publishable_key),
    total_cents: integer(body.total_cents),
    currency: string(body.currency),
  };
}

function eventPaymentSessionResult(value: unknown): EventPaymentSessionResult {
  const body = object(value);
  const djCount = integer(body.dj_count);
  if (djCount < 1) return invalidResponse();
  return { ...paymentSessionResult(body), dj_count: djCount };
}

function eventBookings(value: unknown): EventBookings {
  const body = object(value);
  return {
    external_event_id: string(body.external_event_id),
    revision: integer(body.revision),
    bookings: array(body.bookings).map((booking) => {
      const group = object(booking);
      return {
        partner_booking_id: string(group.partner_booking_id),
        external_booking_id: string(group.external_booking_id),
        requests: array(group.requests).map((item) => {
          const row = object(item);
          return {
            external_request_id: string(row.external_request_id),
            request_id: string(row.request_id),
            // Additive: a server that predates booking_id sends none.
            booking_id: row.booking_id === undefined ? null : string(row.booking_id),
            dj_id: string(row.dj_id),
            status: literal(row.status, STATUSES),
            offer_revision: integer(row.offer_revision),
            // Absent from older servers: treat missing as settled (null).
            pending_party: row.pending_party === "organizer" || row.pending_party === "dj" ? row.pending_party : null,
            amount: row.amount === null ? null : amount(row.amount),
            ...dealOf(row.deal),
            actions: array(row.actions).map((item) => {
              const action = object(item);
              return { kind: literal(action.kind, ACTIONS) as BookingActionKind, url: string(action.url) };
            }),
          };
        }),
      };
    }),
  };
}

const LEVELS = new Set(["newbie", "intermediate", "pro"]);
const GALLERY_KINDS = new Set(["image", "video"]);
const GIG_SOURCES = new Set(["gelatin", "self_listed"]);
const DAY_STATUSES = new Set(["available", "unavailable"]);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function day(value: unknown): string {
  if (typeof value !== "string" || !DAY.test(value)) return invalidResponse();
  return value;
}

/** A platform this SDK doesn't know yet still parses; show it as a plain link. */
function platform(value: unknown): DjLinkPlatform {
  return string(value) as DjLinkPlatform;
}

function partnerDj(value: unknown): PartnerDjDetail {
  const row = object(value);
  const card = publicDj({ ...row, available: false });
  const rating = row.rating === null ? null : object(row.rating);
  if (rating && (typeof rating.average !== "number" || !Number.isFinite(rating.average))) return invalidResponse();
  return {
    id: card.id, slug: string(row.slug), name: card.name, city: card.city,
    bio: optionalString(row.bio), tier: card.tier,
    experience_level: literal(row.experience_level, LEVELS) as PartnerDjDetail["experience_level"],
    image_url: card.image_url,
    gallery: array(row.gallery).map((item) => {
      const entry = object(item);
      return { kind: literal(entry.kind, GALLERY_KINDS) as "image" | "video", url: string(entry.url), caption: optionalString(entry.caption) };
    }),
    genres: array(row.genres).map(string),
    draw: card.draw,
    published_rate_cents: card.published_rate_cents,
    rating: rating ? { average: rating.average as number, count: integer(rating.count) } : null,
    reviews: array(row.reviews).map((item) => {
      const review = object(item);
      return { text: string(review.text), date: day(review.date), venue_name: optionalString(review.venue_name) };
    }),
    listen: array(row.listen).map((item) => {
      const link = object(item);
      return { platform: platform(link.platform), url: string(link.url) };
    }),
    socials: array(row.socials).map((item) => {
      const link = object(item);
      return { platform: platform(link.platform), handle: optionalString(link.handle), url: string(link.url) };
    }),
    upcoming_gigs: array(row.upcoming_gigs).map((item) => {
      const gig = object(item);
      return {
        title: string(gig.title), venue_name: optionalString(gig.venue_name), city: optionalString(gig.city),
        starts_at: string(gig.starts_at), ends_at: optionalString(gig.ends_at), time_zone: string(gig.time_zone),
        source: literal(gig.source, GIG_SOURCES) as "gelatin" | "self_listed", ticket_url: optionalString(gig.ticket_url),
      };
    }),
    profile_page_url: card.profile_page_url,
    profile_url: card.profile_url,
  };
}

function djAvailability(value: unknown): DjAvailability {
  const body = object(value);
  return {
    dj_id: string(body.dj_id), from: day(body.from), to: day(body.to), time_zone: optionalString(body.time_zone),
    days: array(body.days).map((item) => {
      const entry = object(item);
      return { date: day(entry.date), status: literal(entry.status, DAY_STATUSES) as "available" | "unavailable" };
    }),
  };
}

function djRef(value: string): string {
  if (!UUID.test(value)) throw new TypeError("A DJ id is Gelatin's DJ ID, as PublicDj.id returns it");
  return encodeURIComponent(value);
}

function eventLineup(value: unknown): EventLineup {
  const body = object(value);
  return {
    external_event_id: string(body.external_event_id),
    entries: array(body.entries).map((item) => {
      const row = object(item);
      return {
        dj_id: string(row.dj_id),
        name: string(row.name),
        status: literal(row.status, LINEUP_STATUSES),
        profile_url: string(row.profile_url),
        // Additive: a server that predates it sends only profile_url.
        profile_page_url: row.profile_page_url === undefined ? string(row.profile_url) : string(row.profile_page_url),
        image_url: optionalString(row.image_url),
        // Additive fields: a server that predates them sends none.
        set_starts_at: row.set_starts_at === undefined ? null : optionalString(row.set_starts_at),
        set_ends_at: row.set_ends_at === undefined ? null : optionalString(row.set_ends_at),
        sound: row.sound === undefined ? null : optionalString(row.sound),
      };
    }),
  };
}

function eventChangeResult(value: unknown): EventChangeResult {
  const body = object(value);
  return {
    external_event_id: string(body.external_event_id),
    revision: integer(body.revision),
    status: literal(body.status, new Set(["updated", "cancelled"])),
  };
}

function attendanceResult(value: unknown): AttendanceResult {
  const body = object(value);
  if (body.recorded !== true) return invalidResponse();
  return {
    external_event_id: string(body.external_event_id),
    recorded: true,
  };
}

function baseUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new TypeError("A valid partner API base URL is required"); }
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new TypeError("Partner API base URL must use HTTPS outside loopback development");
  }
  if (url.username || url.password || url.search || url.hash) throw new TypeError("Partner API base URL cannot include credentials, query, or fragment");
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/`;
  return url;
}

function writeKey(value: string): string {
  if (!value || !value.trim() || value.length > 255 || /[\r\n]/.test(value)) {
    throw new TypeError("A stable idempotency key is required for partner writes");
  }
  return value;
}

/**
 * Build a stable idempotency key from IDs you already store, for example
 * `idempotencyKeyFor(eventId, "cancel", revision)`. Each part is escaped, so
 * parts that contain `:` cannot collide.
 */
export function idempotencyKeyFor(...parts: string[]): string {
  if (parts.length === 0) throw new TypeError("At least one stable ID is required for an idempotency key");
  for (const part of parts) {
    if (typeof part !== "string" || !part.trim() || /[\r\n]/.test(part)) {
      throw new TypeError("Idempotency key parts must be non-blank strings without line breaks");
    }
  }
  const key = parts.map((part) => encodeURIComponent(part)).join(":");
  if (key.length > 255) throw new TypeError("An idempotency key cannot exceed 255 characters");
  return key;
}

/** Key order and absent fields never change the hash; anything else does. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

async function contentHash(value: unknown): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new TypeError("crypto.subtle is unavailable; pass an idempotencyKey");
  const digest = await subtle.digest("SHA-256", new TextEncoder().encode(canonicalJson(value)));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function randomKey(): string {
  const generate = globalThis.crypto?.randomUUID;
  if (typeof generate !== "function") throw new TypeError("crypto.randomUUID is unavailable; pass an idempotencyKey");
  return generate.call(globalThis.crypto);
}

function retryAfterMs(response: Response): number | null {
  const value = response.headers.get("Retry-After");
  if (!value) return null;
  if (/^\d+$/.test(value.trim())) return Number(value.trim()) * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - Date.now());
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, ms);
    function onAbort() { clearTimeout(timer); reject(signal!.reason); }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** A booking's `booking_id`: Gelatin's UUID, checked before any request. */
function bookingRef(value: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) throw new TypeError("A booking_id UUID is required");
  return value;
}

function externalId(value: string): string {
  if (!value || !value.trim()) throw new TypeError("An external event ID is required");
  return encodeURIComponent(value);
}

/** A thin, server-only HTTP wrapper. The documented HTTP API is authoritative. */
export function createPartnerClient(options: PartnerClientOptions) {
  if (typeof window !== "undefined") {
    throw new TypeError("The credentialed partner client is server-only");
  }
  const root = baseUrl(options.baseUrl);
  if (!options.apiKey || !options.apiKey.trim() || /[\r\n]/.test(options.apiKey)) throw new TypeError("A server-side partner API key is required");
  const fetcher = options.fetch ?? globalThis.fetch;
  if (!fetcher) throw new TypeError("A fetch implementation is required");
  const maxAttempts = options.retries?.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const maxDelayMs = options.retries?.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) throw new TypeError("retries.maxAttempts must be a positive integer");
  if (!Number.isFinite(maxDelayMs) || maxDelayMs < 0) throw new TypeError("retries.maxDelayMs must be a non-negative number");
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new TypeError("timeoutMs must be a positive number");

  async function request(path: string, method: "GET" | "POST" | "PATCH", input?: unknown, settings?: {
    idempotencyKey?: string;
    ifNoneMatch?: string;
    signal?: AbortSignal;
  }): Promise<Response> {
    const headers = new Headers({ Authorization: `Bearer ${options.apiKey}`, Accept: "application/json" });
    if (input !== undefined) headers.set("Content-Type", "application/json");
    if (method !== "GET") headers.set("Idempotency-Key", writeKey(settings?.idempotencyKey ?? ""));
    if (settings?.ifNoneMatch) headers.set("If-None-Match", settings.ifNoneMatch);
    const url = new URL(path, root).toString();
    const body = input === undefined ? undefined : JSON.stringify(input);
    const signal = settings?.signal;

    for (let attempt = 1; ; attempt += 1) {
      if (signal?.aborted) throw signal.reason;
      const attemptController = new AbortController();
      const onAbort = () => attemptController.abort(signal!.reason);
      signal?.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => attemptController.abort(new DOMException("Partner API attempt timed out", "TimeoutError")), timeoutMs);
      let response: Response | null = null;
      let failure: unknown = null;
      try {
        response = await fetcher(url, {
          method,
          headers,
          ...(body === undefined ? {} : { body }),
          credentials: "omit",
          redirect: "error",
          cache: "no-store",
          signal: attemptController.signal,
        });
      } catch (error) {
        failure = error;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      }
      // A caller abort ends the request; it is never retried.
      if (signal?.aborted) throw signal.reason;
      const retryable = response === null || response.status === 429 || response.status === 503;
      if (retryable && attempt < maxAttempts) {
        const hinted = response ? retryAfterMs(response) : null;
        const delay = hinted !== null
          ? Math.min(hinted, maxDelayMs)
          : Math.random() * Math.min(maxDelayMs, BASE_DELAY_MS * 2 ** (attempt - 1));
        await response?.body?.cancel().catch(() => undefined);
        await sleep(delay, signal);
        continue;
      }
      if (response === null) throw failure;
      return await settle(response);
    }
  }

  async function settle(response: Response): Promise<Response> {
    if (!response.ok && response.status !== 304) {
      let code = "http_error";
      let requestId = response.headers.get("X-Request-Id");
      let externalRequestId: string | null = null;
      let djId: string | null = null;
      try {
        const payload = object(await response.json());
        const error = object(payload.error);
        if (typeof error.code === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(error.code)) code = error.code;
        if (!requestId && typeof error.request_id === "string") requestId = error.request_id;
        if (typeof error.external_request_id === "string" && error.external_request_id.length > 0 && error.external_request_id.length <= 200) {
          externalRequestId = error.external_request_id;
        }
        if (typeof error.dj_id === "string" && UUID.test(error.dj_id)) djId = error.dj_id;
      } catch { /* Do not expose untrusted response bodies. */ }
      throw new PartnerApiError(response.status, code, "Partner API request failed", requestId, externalRequestId, djId);
    }
    return response;
  }

  async function json<T>(response: Response, parse: (input: unknown) => T): Promise<T> {
    let value: unknown;
    try { value = await response.json(); } catch { return invalidResponse(); }
    return parse(value);
  }

  return {
    async listDjs(query: DjCatalogQuery = {}, options: ReadOptions = {}): Promise<DjCatalogPage> {
      const params = new URLSearchParams();
      if (query.city) params.set("city", query.city);
      if (query.genre) params.set("genre", query.genre);
      if (query.date) params.set("date", query.date);
      if (query.set) {
        params.set("set_starts_at", query.set.starts_at);
        params.set("set_ends_at", query.set.ends_at);
        params.set("time_zone", query.set.time_zone);
      }
      if (query.available) params.set("available", "true");
      // Gelatin checks the band keys and answers 400 invalid_query for an unknown one.
      if (query.budget?.length) params.set("budget", [...new Set(query.budget)].join(","));
      if (query.cursor) params.set("cursor", query.cursor);
      if (query.limit !== undefined) params.set("limit", String(query.limit));
      const path = `djs${params.size ? `?${params}` : ""}`;
      return json(await request(path, "GET", undefined, options), catalog);
    },
    /**
     * Mounted route. Everything public about one DJ from `listDjs`: bio,
     * gallery, genres, draw, rate, rating, anonymous reviews, listen links,
     * socials and upcoming public nights. Never contact details. A DJ you
     * can't list (unknown, excluded or inactive) is a 404 `not_found`.
     * Pass the last `etag` as `ifNoneMatch` to get `{ modified: false }`.
     */
    async getDj(djId: string, options: ReadOptions & { ifNoneMatch?: string } = {}): Promise<ConditionalPartnerDj> {
      const response = await request(`djs/${djRef(djId)}`, "GET", undefined, options);
      const etag = response.headers.get("ETag");
      if (response.status === 304) return { modified: false, etag };
      return { modified: true, etag, data: await json(response, partnerDj) };
    },
    /**
     * Mounted route. Each day from `from` to `to` (at most 90), `available` or
     * `unavailable`, by the same rules as `listDjs`' `available`. Never says
     * why. Advisory: Gelatin checks again when you send the request. Pass the
     * event's `time_zone` to judge each day midnight to midnight there.
     */
    async getDjAvailability(djId: string, query: DjAvailabilityQuery, options: ReadOptions & { ifNoneMatch?: string } = {}): Promise<ConditionalDjAvailability> {
      if (!DAY.test(query.from) || !DAY.test(query.to)) throw new TypeError("from and to are YYYY-MM-DD dates");
      const params = new URLSearchParams({ from: query.from, to: query.to });
      if (query.time_zone) params.set("time_zone", query.time_zone);
      const response = await request(`djs/${djRef(djId)}/availability?${params}`, "GET", undefined, options);
      const etag = response.headers.get("ETag");
      if (response.status === 304) return { modified: false, etag };
      return { modified: true, etag, data: await json(response, djAvailability) };
    },
    /**
     * Mounted route. Every US state with its major cities (`US_MAJOR_CITIES`
     * from `@gelatinbookings/partner-sdk/places`), plus any other city your
     * catalog has a DJ in, each with your DJ count. Pass a city's `label` to
     * `listDjs`; narrow the list with `filterCityDirectory`.
     */
    async listCities(options: ReadOptions = {}): Promise<CityDirectory> {
      return json(await request("cities", "GET", undefined, options), cityDirectory);
    },
    /**
     * Mounted route. When an organizer picks a city with `dj_count: 0`, offer
     * to tell them when DJs arrive and send their email here once they say
     * yes. A repeat for the same email and city answers `already_subscribed`.
     * Gelatin never returns the email or anyone else's sign-up. Needs the
     * `requests:write` scope and counts against your write quota.
     */
    async joinCityWaitlist(input: CityWaitlistRequest, options: DefaultedWriteOptions = {}): Promise<CityWaitlistResult> {
      const idempotencyKey = options.idempotencyKey ?? randomKey();
      return json(await request("city-waitlist", "POST", input, { ...options, idempotencyKey }), cityWaitlistResult);
    },
    /**
     * Mounted route. An organizer wants a DJ who isn't in your catalog: send
     * the DJ's name and email and Gelatin emails them an invitation naming
     * the organizer, the event and the date. Gelatin sends the only email;
     * send none yourself. The invite carries no offer: once the DJ is
     * `bookable` (see `getEventTalentInvites`), book them like any catalog DJ.
     *
     * A DJ already in your catalog answers `already_on_gelatin` with their
     * `dj_id` and is not emailed. A repeat for the same event and email
     * answers `already_invited`. Refusals to show the organizer, by
     * `PartnerApiError.code`: `invite_limit_reached` (409; an organizer sends
     * at most 10 a day and an event holds at most 5 open invites),
     * `event_started` (400) and `conflict` (409; the event belongs to
     * another organizer). None is retried. Needs the `requests:write` scope
     * and counts against your write quota.
     */
    async inviteTalent(eventId: string, input: TalentInviteRequest, options: DefaultedWriteOptions = {}): Promise<TalentInviteResult> {
      const idempotencyKey = options.idempotencyKey ?? randomKey();
      return json(await request(`events/${externalId(eventId)}/talent-invites`, "POST", input, { ...options, idempotencyKey }), talentInviteResult);
    },
    /**
     * Mounted route. Every invite sent for one event and where each stands:
     * `invited`, `joined`, `bookable` or `expired`. Before `bookable` you get
     * back only the name and email you sent; at `bookable`, `dj_id` is the
     * id `listDjs` returns. An event with no invites answers an empty list.
     * Gelatin emails the organizer once when a DJ becomes bookable, so poll
     * this only while the organizer's page is open. Needs `bookings:read`.
     */
    async getEventTalentInvites(eventId: string, options: ReadOptions & { ifNoneMatch?: string } = {}): Promise<ConditionalEventTalentInvites> {
      const response = await request(`events/${externalId(eventId)}/talent-invites`, "GET", undefined, options);
      const etag = response.headers.get("ETag");
      if (response.status === 304) return { modified: false, etag };
      return { modified: true, etag, data: await json(response, eventTalentInvites) };
    },
    /**
     * Mounted route. The genres your catalog's DJs list, each with its DJ
     * count, busiest first. With `city`, only DJs `listDjs({ city })` returns
     * are counted, so every genre listed finds at least one DJ there. Pass a
     * genre's `name` to `listDjs({ genre })`.
     */
    async listGenres(query: GenreQuery = {}, options: ReadOptions = {}): Promise<GenreDirectory> {
      const params = new URLSearchParams();
      if (query.city) params.set("city", query.city);
      if (query.budget?.length) params.set("budget", [...new Set(query.budget)].join(","));
      return json(await request(`genres${params.size ? `?${params}` : ""}`, "GET", undefined, options), genreDirectory);
    },
    /**
     * Mounted route. Use `partner_event_flow` placement when your page takes the
     * first card hold (`createPaymentSession`), or `gelatin_portal_handoff` to
     * send the organizer to Gelatin. The key defaults to
     * `booking:<external_booking_id>` when you send a booking ID: Gelatin accepts
     * each one once, so a resend returns the original result. Without one, it is
     * `submission:<sha-256 of the request>`, so a retry of the same request is
     * the same submission and different content never shares a key.
     */
    async submitBookingRequests(input: BookingRequest, options: DefaultedWriteOptions = {}): Promise<BookingRequestResult> {
      const idempotencyKey = options.idempotencyKey
        ?? (input.external_booking_id !== undefined ? `booking:${input.external_booking_id}` : `submission:${await contentHash(input)}`);
      return json(await request("booking-requests", "POST", input, { ...options, idempotencyKey }), bookingRequestResult);
    },
    /**
     * Mounted route. Redirect the organizer to the returned one-use URL
     * immediately; never log it. The key defaults to a fresh UUID per call, so
     * each click gets a new link; built-in retries reuse it.
     */
    async createPortalLaunch(input: PortalLaunchRequest, options: DefaultedWriteOptions = {}): Promise<PortalLaunchResult> {
      const idempotencyKey = options.idempotencyKey ?? randomKey();
      return json(await request("portal-launches", "POST", input, { ...options, idempotencyKey }), launchResult);
    },
    /**
     * Mounted route. Starts, or resumes, the card hold for the organizer's
     * initial offer as an embedded Stripe checkout your page mounts. The key
     * defaults to a fresh UUID per call: Gelatin resumes the same open hold
     * whichever key asks. A DJ's counteroffer answers `409 portal_required`;
     * create a portal launch instead.
     */
    async createPaymentSession(input: PaymentSessionRequest, options: DefaultedWriteOptions = {}): Promise<PaymentSessionResult> {
      const idempotencyKey = options.idempotencyKey ?? randomKey();
      return json(await request("payment-sessions", "POST", input, { ...options, idempotencyKey }), paymentSessionResult);
    },
    /**
     * Mounted route. One checkout for every DJ on the organizer's event: it
     * saves a card for this event, and Gelatin then holds each DJ in the
     * background, and any DJ added to the event later. Every event gets its
     * own checkout. Mount it like `createPaymentSession`'s. Needs saved cards
     * on for you; otherwise `409 event_checkout_unavailable`, so create a
     * payment session for each DJ. Once the event's card is saved it answers
     * `409 nothing_to_pay`. Any key resumes the same open checkout. To book
     * and pay in one call, send `payment: "event_checkout"` with
     * `submitBookingRequests` instead.
     */
    async createEventPaymentSession(input: EventPaymentSessionRequest, options: DefaultedWriteOptions = {}): Promise<EventPaymentSessionResult> {
      const idempotencyKey = options.idempotencyKey ?? randomKey();
      return json(await request("payment-sessions", "POST", { ...input, resource: { kind: "event" } }, { ...options, idempotencyKey }), eventPaymentSessionResult);
    },
    /** Proposed alpha route; not mounted. Use `submitBookingRequests`. */
    async submitDjRequests(input: BookingRequest, options: WriteOptions): Promise<SubmissionResult> {
      return json(await request("dj-request-submissions", "POST", input, options), submissionResult);
    },
    /** Proposed alpha route; not mounted. Use `createPortalLaunch`. */
    async createLaunchSession(input: PortalLaunchRequest, options: WriteOptions): Promise<PortalLaunchResult> {
      return json(await request("launch-sessions", "POST", input, options), launchResult);
    },
    async getEventBookings(eventId: string, options: ReadOptions & { ifNoneMatch?: string } = {}): Promise<ConditionalEventBookings> {
      const response = await request(`events/${externalId(eventId)}/dj-bookings`, "GET", undefined, options);
      const etag = response.headers.get("ETag");
      if (response.status === 304) return { modified: false, etag };
      return { modified: true, etag, data: await json(response, eventBookings) };
    },
    /**
     * Mounted route. After a request is lost (`declined`, `expired` or
     * `cancelled`), who else is open that night in that city at about that
     * budget, with the event details to prefill a new request. A live request
     * answers `409 request_active`. Reading this books and holds nothing.
     */
    async listAlternates(eventId: string, requestId: string, options: ReadOptions = {}): Promise<DjAlternates> {
      return json(await request(`events/${externalId(eventId)}/dj-bookings/${encodeURIComponent(requestId)}/alternates`, "GET", undefined, options), djAlternates);
    },
    /**
     * Mounted route. Confirmed DJs only, unless `includePending` adds offers
     * the DJ is still answering (for a "TBA" slot). Display data only.
     */
    async getEventLineup(eventId: string, options: ReadOptions & { ifNoneMatch?: string; includePending?: boolean } = {}): Promise<ConditionalEventLineup> {
      const { includePending, ...settings } = options;
      const response = await request(`events/${externalId(eventId)}/lineup${includePending ? "?include=pending" : ""}`, "GET", undefined, settings);
      const etag = response.headers.get("ETag");
      if (response.status === 304) return { modified: false, etag };
      return { modified: true, etag, data: await json(response, eventLineup) };
    },
    /**
     * Mounted route. What cancelling one DJ's booking would do now: the
     * refund, what the DJ keeps, and the rule in words to show the organizer
     * before they confirm. `bookingId` is the engagement's `booking_id`.
     * Reading this cancels nothing.
     */
    async previewCancellation(bookingId: string, options: DefaultedWriteOptions = {}): Promise<CancellationPreview> {
      const idempotencyKey = options.idempotencyKey ?? randomKey();
      return json(await request(`bookings/${bookingRef(bookingId)}/cancel/preview`, "POST", undefined, { ...options, idempotencyKey }), cancellationPreview);
    },
    /**
     * Mounted route. Cancel one DJ's booking under the partner policy. The key
     * defaults to `cancel:{bookingId}`, so a resend returns the original answer
     * and money moves once. Refunds are queued and sent by Gelatin.
     */
    async cancelBooking(bookingId: string, options: DefaultedWriteOptions = {}): Promise<CancellationResult> {
      const idempotencyKey = options.idempotencyKey ?? `cancel:${bookingId}`;
      return json(await request(`bookings/${bookingRef(bookingId)}/cancel`, "POST", undefined, { ...options, idempotencyKey }), cancellationResult);
    },
    /**
     * Whether a community may add talent, and what it owes DJs directly (Make
     * a Deal). Pass the organizer's `externalUserId` to include their own record
     * on your platform, exactly as a booking request is checked.
     */
    /**
     * The quote for an event before the organizer pays: every DJ still waiting
     * for a payment hold, each fee line and the total, what happens to the
     * money and the cancellation terms. Show it before the organizer pays; its
     * figures are the ones the hold uses.
     */
    async getEventQuote(eventId: string, options: ReadOptions = {}): Promise<EventQuote> {
      return json(await request(`events/${externalId(eventId)}/quote`, "GET", undefined, options), eventQuote);
    },
    async getOrganizerStanding(communityRef: string, options: ReadOptions & { externalUserId?: string } = {}): Promise<OrganizerStanding> {
      const { externalUserId, ...settings } = options;
      if (!communityRef || !communityRef.trim()) throw new TypeError("A community reference is required");
      const query = externalUserId ? `?external_user_id=${encodeURIComponent(externalUserId)}` : "";
      return json(await request(`organizers/${encodeURIComponent(communityRef)}/standing${query}`, "GET", undefined, settings), organizerStanding);
    },
    async updateEvent(eventId: string, change: EventChange, options: WriteOptions): Promise<EventChangeResult> {
      if (!Number.isSafeInteger(change.revision) || change.revision < 1) throw new TypeError("A positive event revision is required");
      return json(await request(`events/${externalId(eventId)}`, "PATCH", change, options), eventChangeResult);
    },
    async recordAttendance(eventId: string, aggregate: AttendanceAggregate, options: WriteOptions): Promise<AttendanceResult> {
      if (!Number.isSafeInteger(aggregate.count) || aggregate.count < 0) throw new TypeError("Attendance count must be a non-negative integer");
      return json(await request(`events/${externalId(eventId)}/attendance`, "POST", aggregate, options), attendanceResult);
    },
  };
}
