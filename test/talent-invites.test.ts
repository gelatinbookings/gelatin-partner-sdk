import { describe, expect, it, vi } from "vitest";
import { createPartnerClient } from "../src/server.js";
import type { EventDetails, Organizer, TalentInviteRequest } from "../src/types.js";

const client = (response: Response | (() => Response)) => {
  const fetcher = vi.fn(async () => (typeof response === "function" ? response() : response)) as unknown as typeof fetch;
  return { fetcher, gelatin: createPartnerClient({ baseUrl: "https://api.gelatin.example/v1/partners/example-partner", apiKey: "gel_test_private", fetch: fetcher }) };
};

// The organizer and event a booking sends are the ones an invite takes.
const organizer: Organizer = { external_user_id: "user_7", email: "organizer@example.test", display_name: "Jade Ellis", community_ref: "community_42" };
const event: EventDetails = { name: "River Street Social", starts_at: "2027-03-12T21:00:00-05:00", ends_at: "2027-03-13T01:00:00-05:00", time_zone: "America/New_York", venue_name: "The Landing" };
const invite: TalentInviteRequest = { organizer, event: { ...event, city: "Savannah, GA" }, talent: { name: "Marcus Webb", email: "marcus@example.test" }, note: "Two hours of house to open the night." };
const UUID = "0b9f7f0a-2f0c-4c55-9a39-0f0c7a1d2e3f";

describe("inviteTalent", () => {
  it("posts the invite to the event's talent-invites route with an idempotency key", async () => {
    const { fetcher, gelatin } = client(Response.json({ invite_id: "inv_1", status: "sent", email: "never-read@example.test" }, { status: 201 }));
    expect(await gelatin.inviteTalent("event_123", invite)).toEqual({ status: "sent", invite_id: "inv_1" });
    const [url, init] = vi.mocked(fetcher).mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.gelatin.example/v1/partners/example-partner/events/event_123/talent-invites");
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("idempotency-key")).toMatch(/.+/);
    expect(JSON.parse(String(init.body))).toEqual(invite);
  });

  it("sends the caller's idempotency key when given one", async () => {
    const { fetcher, gelatin } = client(Response.json({ invite_id: "inv_1", status: "sent" }, { status: 201 }));
    await gelatin.inviteTalent("event_123", invite, { idempotencyKey: "invite-event_123-marcus" });
    const [, init] = vi.mocked(fetcher).mock.calls[0] as unknown as [string, RequestInit];
    expect(new Headers(init.headers).get("idempotency-key")).toBe("invite-event_123-marcus");
  });

  it("reads a repeat as already_invited, and a DJ already in the catalog as already_on_gelatin with their id", async () => {
    expect(await client(Response.json({ invite_id: "inv_1", status: "already_invited" })).gelatin.inviteTalent("event_123", invite))
      .toEqual({ status: "already_invited", invite_id: "inv_1" });
    expect(await client(Response.json({ status: "already_on_gelatin", dj_id: UUID })).gelatin.inviteTalent("event_123", invite))
      .toEqual({ status: "already_on_gelatin", dj_id: UUID });
  });

  it.each([
    { status: "sent" },
    { status: "already_on_gelatin" },
    { status: "already_on_gelatin", invite_id: "inv_1" },
    { status: "queued", invite_id: "inv_1" },
    { invite_id: "inv_1" },
  ])("rejects a malformed answer %#", async (body) => {
    await expect(client(Response.json(body, { status: 201 })).gelatin.inviteTalent("event_123", invite)).rejects.toMatchObject({ code: "invalid_response" });
  });

  it.each([
    [409, "invite_limit_reached"],
    [409, "conflict"],
    [400, "event_started"],
  ])("surfaces %i %s by its code, without retrying", async (status, code) => {
    const { fetcher, gelatin } = client(() => Response.json({ error: { code, message: "refused" } }, { status }));
    await expect(gelatin.inviteTalent("event_123", invite)).rejects.toMatchObject({ status, code });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("refuses an event id it could not put in a path before sending anything", async () => {
    const { fetcher, gelatin } = client(Response.json({}));
    await expect(gelatin.inviteTalent("", invite)).rejects.toBeInstanceOf(TypeError);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("getEventTalentInvites", () => {
  const rows = [
    { invite_id: "inv_1", name: "Marcus Webb", email: "marcus@example.test", sent_at: "2026-12-15T18:04:00.000Z", status: "bookable", dj_id: UUID },
    { invite_id: "inv_2", name: "Nia Cole", email: "nia@example.test", sent_at: "2026-12-15T18:05:00.000Z", status: "joined" },
    { invite_id: "inv_3", name: "Sam Ortiz", email: "sam@example.test", sent_at: "2026-12-15T18:06:00.000Z", status: "invited", phone: "never-read" },
    { invite_id: "inv_4", name: "Lee Park", email: "lee@example.test", sent_at: "2026-12-01T18:06:00.000Z", status: "expired" },
  ];

  it("reads an event's invites, with a DJ id only once they can be booked", async () => {
    const { fetcher, gelatin } = client(Response.json({ external_event_id: "event_123", invites: rows }, { headers: { ETag: '"invites-1"' } }));
    expect(await gelatin.getEventTalentInvites("event_123")).toEqual({
      modified: true, etag: '"invites-1"',
      data: {
        external_event_id: "event_123",
        invites: [
          { invite_id: "inv_1", name: "Marcus Webb", email: "marcus@example.test", sent_at: "2026-12-15T18:04:00.000Z", status: "bookable", dj_id: UUID },
          { invite_id: "inv_2", name: "Nia Cole", email: "nia@example.test", sent_at: "2026-12-15T18:05:00.000Z", status: "joined", dj_id: null },
          { invite_id: "inv_3", name: "Sam Ortiz", email: "sam@example.test", sent_at: "2026-12-15T18:06:00.000Z", status: "invited", dj_id: null },
          { invite_id: "inv_4", name: "Lee Park", email: "lee@example.test", sent_at: "2026-12-01T18:06:00.000Z", status: "expired", dj_id: null },
        ],
      },
    });
    const [url, init] = vi.mocked(fetcher).mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.gelatin.example/v1/partners/example-partner/events/event_123/talent-invites");
    expect(init.method).toBe("GET");
  });

  it("revalidates with ifNoneMatch", async () => {
    const { fetcher, gelatin } = client(new Response(null, { status: 304, headers: { ETag: '"invites-1"' } }));
    expect(await gelatin.getEventTalentInvites("event_123", { ifNoneMatch: '"invites-1"' })).toEqual({ modified: false, etag: '"invites-1"' });
    const [, init] = vi.mocked(fetcher).mock.calls[0] as unknown as [string, RequestInit];
    expect(new Headers(init.headers).get("If-None-Match")).toBe('"invites-1"');
  });

  it("reads an event nobody was invited to as an empty list", async () => {
    const result = await client(Response.json({ external_event_id: "event_9", invites: [] })).gelatin.getEventTalentInvites("event_9");
    expect(result).toMatchObject({ modified: true, data: { external_event_id: "event_9", invites: [] } });
  });

  it.each([
    { invites: rows },
    { external_event_id: "event_123", invites: [{ ...rows[1], status: "pending" }] },
    { external_event_id: "event_123", invites: [{ ...rows[2], dj_id: UUID }] },
    { external_event_id: "event_123", invites: [{ ...rows[0], dj_id: undefined }] },
    { external_event_id: "event_123", invites: [{ ...rows[1], email: undefined }] },
  ])("rejects a malformed answer %#", async (body) => {
    await expect(client(Response.json(body)).gelatin.getEventTalentInvites("event_123")).rejects.toMatchObject({ code: "invalid_response" });
  });
});
