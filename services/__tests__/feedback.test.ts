import { submitFeedback } from "../feedback";
import { supabase, isSupabaseConfigured } from "../supabase";

jest.mock("../supabase", () => ({
  supabase: { from: jest.fn() },
  isSupabaseConfigured: jest.fn(() => true),
}));

describe("Feedback Service", () => {
  const insert = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    (isSupabaseConfigured as jest.Mock).mockReturnValue(true);
    (supabase.from as jest.Mock).mockReturnValue({ insert });
    insert.mockResolvedValue({ data: { id: "feedback-1" }, error: null });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("rejects submissions without a subject or description", async () => {
    const result = await submitFeedback({ category: "bug", subject: "  ", description: "details" });
    expect(result.ok).toBe(false);
    expect(insert).not.toHaveBeenCalled();
  });

  it("inserts feedback into the feedback table", async () => {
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
    expect(supabase.from).toHaveBeenCalledWith("feedback");
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({
        category: "feature",
        subject: "Add field filter",
        description: "It would help on game days",
        app_version: "1.0.0",
        platform: "ios",
        os_version: "18.0",
        topscore_person_id: "user-123",
      })
    );

    nowSpy.mockRestore();
  });

  it("returns a friendly error when the insert fails", async () => {
    const nowSpy = jest.spyOn(Date, "now").mockReturnValue(2_000_000);
    insert.mockResolvedValueOnce({ data: null, error: { message: "boom" } });

    const result = await submitFeedback({
      category: "bug",
      subject: "Crash on launch",
      description: "The app closes immediately",
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBe("We couldn't send your feedback. Please try again.");

    nowSpy.mockRestore();
  });

  it("reports when Supabase is not configured", async () => {
    (isSupabaseConfigured as jest.Mock).mockReturnValue(false);

    const result = await submitFeedback({
      category: "bug",
      subject: "Crash on launch",
      description: "The app closes immediately",
    });

    expect(result.ok).toBe(false);
    expect(insert).not.toHaveBeenCalled();
  });
});
