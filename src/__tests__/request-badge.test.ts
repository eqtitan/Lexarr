import { describe, it, expect } from "vitest";
import { deriveBadge, statusHint } from "@/lib/request-badge";

describe("My Requests badge", () => {
  it("shows a cancelled request as Cancelled with the admin's note, not the old poller error", () => {
    expect(
      deriveBadge({
        status: "cancelled",
        lastError: "No releases found after 88d — indexers returned nothing",
        adminNote: "Wrong film, cancelled",
      }),
    ).toEqual({ label: "Cancelled", tooltip: "Wrong film, cancelled" });
  });

  it("falls back to a plain reason when the admin left no note", () => {
    expect(deriveBadge({ status: "cancelled", adminNote: null })).toEqual({
      label: "Cancelled",
      tooltip: "Cancelled by an admin",
    });
    expect(deriveBadge({ status: "denied", adminNote: "  " }).tooltip).toBe("Not approved by an admin");
  });

  it("keeps the existing reasons for stalled and unreleased requests", () => {
    expect(deriveBadge({ status: "stalled", lastError: "No releases found after 3d" }).label).toBe("Not found yet");
    expect(deriveBadge({ status: "approved", lastError: "Awaiting release: 2026-11-17" }).label).toBe("Not out yet");
  });

  it("tells failed ('Couldn't find it') apart from stalled ('Not found yet')", () => {
    expect(deriveBadge({ status: "failed", lastError: "No releases found after 60h" }).label).toBe("Couldn't find it");
    expect(deriveBadge({ status: "stalled", lastError: "No releases found after 12h" }).label).toBe("Not found yet");
  });

  it("uses plain words, not *arr terms", () => {
    expect(deriveBadge({ status: "pending" }).label).toBe("Waiting for approval");
    expect(deriveBadge({ status: "available" }).label).toBe("Ready");
    expect(deriveBadge({ status: "denied" }).label).toBe("Not approved");
    expect(deriveBadge({ status: "failed", lastError: "Tracker drift: arrId 4 gone" }).label).toBe("Request again");
    expect(deriveBadge({ status: "stalled", lastError: "Download partial at 40%" }).label).toBe("Partly downloaded");
  });

  it("keeps the technical reason in the tooltip", () => {
    const err = "No releases found after 3d — indexers returned nothing";
    expect(deriveBadge({ status: "stalled", lastError: err }).tooltip).toBe(err);
  });
});

describe("My Requests status hint", () => {
  it("tells the requester what's happening and whether to act", () => {
    expect(statusHint({ status: "pending" })).toMatch(/admin needs to approve/);
    expect(statusHint({ status: "approved" })).toMatch(/looking for it/);
    expect(statusHint({ status: "approved", lastError: "Awaiting release: 2027-01-01" })).toMatch(/isn't out yet/);
    expect(statusHint({ status: "downloading" })).toBe("On its way.");
    expect(statusHint({ status: "available" })).toBeNull();
    expect(statusHint({ status: "stalled", lastError: "No releases found after 3d" })).toMatch(/Nothing found yet/);
    expect(statusHint({ status: "failed", lastError: "Tracker drift" })).toMatch(/Request it again/);
    expect(statusHint({ status: "failed", lastError: "boom" })).toMatch(/Ask an admin/);
  });

  it("leaves denied and cancelled to the admin's note", () => {
    expect(statusHint({ status: "denied", adminNote: "no" })).toBeNull();
    expect(statusHint({ status: "cancelled" })).toBeNull();
  });
});
