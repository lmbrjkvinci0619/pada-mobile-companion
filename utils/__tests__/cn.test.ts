import { cn } from "../cn";

describe("cn", () => {
  it("drops falsy values", () => {
    expect(cn("flex", undefined, null, false, "items-center")).toBe(
      "flex items-center"
    );
  });

  it("resolves conflicting Tailwind utilities in favour of the last one", () => {
    expect(cn("p-2", "p-4")).toBe("p-4");
    expect(cn("mt-1", "mt-4")).toBe("mt-4");
    expect(cn("bg-red-500", "bg-blue-500")).toBe("bg-blue-500");
  });

  it("keeps utilities that do not conflict", () => {
    expect(cn("flex-row", "items-center")).toBe("flex-row items-center");
  });

  it("returns an empty string when nothing is passed", () => {
    expect(cn()).toBe("");
    expect(cn(undefined, null, false)).toBe("");
  });
});
