import React from "react";
import { View, type ViewProps, type DimensionValue } from "react-native";

/**
 * Lightweight layout-matched loading placeholder (plan §9). Only shown when a
 * section has no cached data; existing content is never replaced by a skeleton
 * during stale-while-revalidate.
 */
export interface SkeletonProps extends ViewProps {
  width?: DimensionValue;
  height?: DimensionValue;
  radius?: number;
  className?: string;
}

export const Skeleton = React.memo(function Skeleton({
  width = "100%",
  height = 16,
  radius = 4,
  className,
  style,
  ...rest
}: SkeletonProps) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className={`bg-surface-overlay ${className ?? ""}`}
      style={[{ width, height, borderRadius: radius }, style]}
      {...rest}
    />
  );
});

export function SkeletonRows({ rows = 3, rowHeight = 56 }: { rows?: number; rowHeight?: number }) {
  return (
    <View className="gap-2">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} height={rowHeight} radius={6} />
      ))}
    </View>
  );
}

export function SkeletonCard({ height = 204, width = 168 }: { height?: number; width?: number }) {
  return <Skeleton width={width} height={height} radius={6} className="mr-3" />;
}

export function SkeletonGrid({ count = 4 }: { count?: number }) {
  return (
    <View className="flex-row flex-wrap gap-3">
      {Array.from({ length: count }, (_, i) => (
        <Skeleton key={i} width="47%" height={104} radius={6} />
      ))}
    </View>
  );
}
