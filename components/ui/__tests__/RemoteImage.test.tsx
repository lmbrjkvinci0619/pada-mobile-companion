import React from "react";
import { View } from "react-native";
import { render, fireEvent } from "@testing-library/react-native";

const loaded: string[] = [];

jest.mock("expo-image", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    Image: ({ source, onError }: { source: { uri: string }; onError?: (e: unknown) => void }) => {
      loaded.push(source.uri);
      return React.createElement(View, { testID: `img:${source.uri}`, onError });
    },
  };
});

import { RemoteImage } from "@/components/ui/RemoteImage";

const BASE = "https://d36m266ykvepgv.cloudfront.net/uploads/media/abc123";

describe("RemoteImage", () => {
  beforeEach(() => {
    loaded.length = 0;
  });

  it("renders the primary size first", async () => {
    await render(<RemoteImage uri={`${BASE}/s-370-370/logo.png`} />);
    expect(loaded).toEqual([`${BASE}/s-370-370/logo.png`]);
  });

  it("walks the size variants on error, then shows the fallback without further loads", async () => {
    const r = await render(<RemoteImage uri={`${BASE}/s-370-370/logo.png`} />);
    expect(loaded).toEqual([`${BASE}/s-370-370/logo.png`]);

    await fireEvent(r.getByTestId(`img:${BASE}/s-370-370/logo.png`), "error");
    expect(loaded[loaded.length - 1]).toBe(`${BASE}/s-280-280/logo.png`);

    await fireEvent(r.getByTestId(`img:${BASE}/s-280-280/logo.png`), "error");
    expect(loaded[loaded.length - 1]).toBe(`${BASE}/s-200-200/logo.png`);

    await fireEvent(r.getByTestId(`img:${BASE}/s-200-200/logo.png`), "error");
    expect(loaded[loaded.length - 1]).toBe(`${BASE}/s-40-40/logo.png`);

    await fireEvent(r.getByTestId(`img:${BASE}/s-40-40/logo.png`), "error");
    // All variants exhausted: no further image components render.
    expect(loaded.filter((u) => u.includes("s-370-370")).length).toBe(1);
    expect(r.queryByTestId(`img:${BASE}/s-40-40/logo.png`)).toBeNull();
  });

  it("renders the fallback immediately when no uri is provided", async () => {
    await render(<RemoteImage uri={undefined} />);
    expect(loaded).toEqual([]);
  });
});
