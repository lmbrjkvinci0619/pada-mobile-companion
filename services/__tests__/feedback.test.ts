import { submitFeedback } from "../feedback";
import { invokeEdge, isApiConfigured } from "@/lib/edge";

const mockInvoke = jest.fn();
let mockConfigured = true;

jest.mock("@/lib/edge", () => ({
  invokeEdge: (...args: unknown[]) => mockInvoke(...args),
  isApiConfigured: () => mockConfigured,
}));

describe("Feedback Service", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockConfigured = true;
    mockInvoke.mockReset();
    mockInvoke.mockResolvedValue({ data: { success: true }, error: null });
  });

  it("rejects submissions without a subject or description", async () => {
    const result = await submitFeedback({ category: "bug", subject: "  ", description: "details" });
    expect(result.ok).toBe(false);
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("posts feedback through the feedback route", async () => {
    const nowSpy = jest.spyOn(Date, "now").mockReturnValue(1_000_000);

    const result = await submitFeedback({
      category: "feature",
      subject: "Add field filter",
      description: "It would help on game days",
      appVersion: "1.0.0",
      platform: "ios",
      osVersion: "18.0",
      userId: "user-123",
    });

    expect(result.ok).toBe(true);
    expect(mockInvoke).toHaveBeenCalledWith(
      "feedback",
      expect.objectContaining({
        category: "feature",
        subject: "Add field filter",
        description: "It would help on game days",
        appVersion: "1.0.0",
        platform: "ios",
        osVersion: "18.0",
        userId: "user-123",
      }),
    );

    nowSpy.mockRestore();
  });

  it("returns a friendly error when the route fails", async () => {
    const nowSpy = jest.spyOn(Date, "now").mockReturnValue(2_000_000);
    mockInvoke.mockResolvedValueOnce({ data: null, error: new Error("boom") });

    const result = await submitFeedback({
      category: "bug",
      subject: "Crash on launch",
      description: "The app closes immediately",
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBe("We couldn't send your feedback. Please try again.");

    nowSpy.mockRestore();
  });

  it("reports when the API is not configured", async () => {
    mockConfigured = false;

    const result = await submitFeedback({
      category: "bug",
      subject: "Crash on launch",
      description: "The app closes immediately",
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBe("Feedback is unavailable right now. Please try again later.");
    expect(mockInvoke).not.toHaveBeenCalled();
  });
});

// Keep imports referenced for mocks type expectations.
void isApiConfigured;
void invokeEdge;
