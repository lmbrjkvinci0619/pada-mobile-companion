import React from "react";
import { View, type StyleProp, type ImageStyle, type ViewStyle } from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import { useColors } from "@/lib/tokens";
import { useImageFallback } from "@/lib/imageFallback";

interface RemoteImageProps {
  uri?: string;
  style?: StyleProp<ImageStyle>;
  contentFit?: "cover" | "contain" | "fill" | "none" | "scale-down";
  transition?: number;
  accessibilityLabel?: string;
  /** Ionicons name shown when every size variant fails. */
  fallbackIcon?: React.ComponentProps<typeof Ionicons>["name"];
  fallbackIconSize?: number;
  /** Stable key for recycled list cells (expo-image recyclingKey). */
  recyclingKey?: string;
  /** Load priority; use "high" for above-the-fold heroes/logos. */
  priority?: "low" | "normal" | "high";
}

/**
 * expo-image wrapper that walks the TopScore size-variant URLs on error
 * (370 → 280 → 200 → 40) and shows a placeholder icon when the asset
 * can't be loaded at all.
 */
export function RemoteImage({
  uri,
  style,
  contentFit = "cover",
  transition = 200,
  accessibilityLabel,
  fallbackIcon = "trophy-outline",
  fallbackIconSize = 24,
  recyclingKey,
  priority,
}: RemoteImageProps) {
  const colors = useColors();
  const { uri: current, exhausted, onError } = useImageFallback(uri);

  if (exhausted || !current) {
    return (
      <View
        style={[
          { backgroundColor: colors.surfaceOverlay, alignItems: "center", justifyContent: "center" },
          style as StyleProp<ViewStyle>,
        ]}
        accessibilityRole="image"
        accessibilityLabel={accessibilityLabel}
      >
        <Ionicons name={fallbackIcon} size={fallbackIconSize} color={colors.txtMuted} />
      </View>
    );
  }

  return (
    <Image
      source={{ uri: current }}
      style={[{ backgroundColor: colors.surfaceOverlay }, style]}
      contentFit={contentFit}
      transition={transition}
      cachePolicy="memory-disk"
      recyclingKey={recyclingKey ?? current}
      priority={priority}
      accessibilityRole="image"
      accessibilityLabel={accessibilityLabel}
      onError={(event) => {
        if (__DEV__) console.warn("remote image failed:", current);
        onError();
      }}
    />
  );
}
