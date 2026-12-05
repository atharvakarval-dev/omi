import { CaptureConsentSchema } from "@omi/contracts";
import { describe, expect, it } from "vitest";
import type { CaptureCapability, CaptureProviderStatus } from "./index";

describe("capture SDK contracts", () => {
  it("accepts explicit one-time screen consent", () => {
    const consent = CaptureConsentSchema.parse({
      media: "screen",
      granted: true,
      decidedAt: new Date().toISOString(),
      scope: "once",
    });
    expect(consent.scope).toBe("once");
  });

  it("keeps provider capabilities explicit and typed", () => {
    const capability: CaptureCapability = "manual";
    const status: CaptureProviderStatus = {
      state: "idle",
      capabilities: [capability],
    };
    expect(status.capabilities).toEqual(["manual"]);
  });
});
