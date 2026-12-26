import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react-native";

jest.mock("@/services/api/events", () => ({}));
jest.mock("@/services/api/eventContent", () => ({ fetchEventDescription: jest.fn() }));
jest.mock("@/services/padaPagesApi", () => ({
  fetchPadaPage: jest.fn(),
  fetchEventProseSnapshot: jest.fn(),
}));

import { fetchPadaPage } from "@/services/padaPagesApi";
import { usePadaPage } from "@/hooks/api/useEventsApi";
import { queryKeys } from "@/lib/queryKeys";
import { STALE_TIME } from "@/constants/cache";

const fetchMock = fetchPadaPage as jest.Mock;

const snapshot = {
  title: "About",
  contentHtml: "<p>Hello</p>",
  extractedText: "Hello",
  fetchedAt: "2026-12-20T12:00:00.000Z",
  source: "live",
};

function makeClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
}

function wrapperFor(client: QueryClient) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

beforeEach(() => {
  fetchMock.mockReset();
});

describe("usePadaPage", () => {
  it("fetches and caches a page snapshot for 7 days", async () => {
    const client = makeClient();
    fetchMock.mockResolvedValue(snapshot);

    const { result } = await renderHook(() => usePadaPage("about"), {
      wrapper: wrapperFor(client),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual(snapshot);
    expect(fetchMock).toHaveBeenCalledWith("about", expect.anything());

    // Persisted / cached snapshots satisfy the query without a second request.
    const cached = client
      .getQueryCache()
      .find({ queryKey: queryKeys.padaPage("about") }) as unknown as { options: { staleTime?: number } } | undefined;
    expect(cached?.options.staleTime).toBe(STALE_TIME.padaPage);
    await renderHook(() => usePadaPage("about"), { wrapper: wrapperFor(client) });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("stays idle without a slug", async () => {
    const client = makeClient();
    const { result } = await renderHook(() => usePadaPage(undefined), {
      wrapper: wrapperFor(client),
    });
    expect(result.current.fetchStatus).toBe("idle");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("treats a null snapshot (edge miss) as a successful empty result", async () => {
    const client = makeClient();
    fetchMock.mockResolvedValue(null);

    const { result } = await renderHook(() => usePadaPage("about"), {
      wrapper: wrapperFor(client),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toBeNull();
  });
});
