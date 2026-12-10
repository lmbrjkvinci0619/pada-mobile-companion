import { fieldMapFor } from "./fields";

describe("fieldMapFor", () => {
  it("matches Edgely letter fields", () => {
    expect(fieldMapFor("Edgely A")?.id).toBe("edgely-a-d");
    expect(fieldMapFor("edgely-d")?.id).toBe("edgely-a-d");
    expect(fieldMapFor("Edgley A")?.id).toBe("edgely-a-d");
    expect(fieldMapFor("Edgley C")?.id).toBe("edgely-a-d");
  });

  it("matches Edgely numbered fields", () => {
    expect(fieldMapFor("Edgely 1")?.id).toBe("edgely-1-7");
    expect(fieldMapFor("Edgely 7")?.id).toBe("edgely-1-7");
    expect(fieldMapFor("edgely-3")?.id).toBe("edgely-1-7");
  });

  it("returns the numeric map when the suffix is unclear", () => {
    expect(fieldMapFor("Edgely")?.id).toBe("edgely-1-7");
  });

  it("returns undefined for fields without a published map", () => {
    expect(fieldMapFor("Delaware Field House")).toBeUndefined();
    expect(fieldMapFor("")).toBeUndefined();
    expect(fieldMapFor(undefined)).toBeUndefined();
    expect(fieldMapFor(null)).toBeUndefined();
  });
});
