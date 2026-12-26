import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  ScrollView,
  View,
  type LayoutChangeEvent,
  type ScrollViewProps,
  type ViewProps,
} from "react-native";

/**
 * Below-the-fold deferral (plan §6.7 / §6.8).
 *
 * `DeferredScrollView` publishes scroll position + viewport height through a
 * context; `LazySection` / `useLazyVisible` reveal their content (and let
 * callers gate queries) once the section is within `threshold` px of the
 * viewport. Once revealed, a section stays mounted.
 */

interface ScrollMetrics {
  scrollY: number;
  viewportHeight: number;
}

const ScrollMetricsContext = createContext<ScrollMetrics>({ scrollY: 0, viewportHeight: 0 });

type DeferredScrollViewProps = ScrollViewProps & { children?: React.ReactNode };

export const DeferredScrollView = React.forwardRef<
  React.ComponentRef<typeof ScrollView>,
  DeferredScrollViewProps
>(
  function DeferredScrollView({ onScroll, onLayout, ...rest }, ref) {
    const [scrollY, setScrollY] = useState(0);
    const [viewportHeight, setViewportHeight] = useState(0);
    const metrics = useMemo(() => ({ scrollY, viewportHeight }), [scrollY, viewportHeight]);

    return (
      <ScrollMetricsContext.Provider value={metrics}>
        <ScrollView
          ref={ref}
          scrollEventThrottle={16}
          {...rest}
          onLayout={(event) => {
            setViewportHeight(event.nativeEvent.layout.height);
            onLayout?.(event);
          }}
          onScroll={(event) => {
            setScrollY(event.nativeEvent.contentOffset.y);
            onScroll?.(event);
          }}
        />
      </ScrollMetricsContext.Provider>
    );
  },
);

export interface LazyVisibleResult {
  revealed: boolean;
  onLayout: (event: LayoutChangeEvent) => void;
}

export function useLazyVisible(threshold: number = 280): LazyVisibleResult {
  const { scrollY, viewportHeight } = useContext(ScrollMetricsContext);
  const [y, setY] = useState<number | null>(null);
  const [revealed, setRevealed] = useState(false);

  const onLayout = useCallback((event: LayoutChangeEvent) => {
    setY(event.nativeEvent.layout.y);
  }, []);

  const near =
    !revealed &&
    y !== null &&
    viewportHeight > 0 &&
    scrollY + viewportHeight + threshold >= y;

  useEffect(() => {
    if (near && !revealed) setRevealed(true);
  }, [near, revealed]);

  return { revealed, onLayout };
}

export interface LazySectionProps extends ViewProps {
  children?: React.ReactNode;
  /** Optional layout-matched placeholder shown before reveal. */
  fallback?: React.ReactNode;
  threshold?: number;
}

export function LazySection({
  children,
  fallback = null,
  threshold = 280,
  onLayout,
  ...rest
}: LazySectionProps) {
  const lazy = useLazyVisible(threshold);
  return (
    <View
      {...rest}
      onLayout={(event) => {
        lazy.onLayout(event);
        onLayout?.(event);
      }}
    >
      {lazy.revealed ? children : fallback}
    </View>
  );
}
