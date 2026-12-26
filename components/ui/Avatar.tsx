import React from "react";
import { View } from "react-native";
import { Image } from "expo-image";
import { cn } from "@/utils/cn";
import { useColors } from "@/lib/tokens";
import { useImageFallback } from "@/lib/imageFallback";
import { Label } from "./Typography";

interface AvatarProps {
  uri?: string;
  name?: string;
  size?: "xs" | "sm" | "md" | "lg" | "xl";
  className?: string;
  border?: boolean;
  accent?: string;
}

// Explicit pixel sizes — `className` does not reach expo-image reliably, so
// sizes must ride on `style` or the avatar renders at zero size.
const sizePx = {
  xs: 28,
  sm: 36,
  md: 48,
  lg: 64,
  xl: 96,
} as const;
const sizeText = {
  xs: "text-[10px]",
  sm: "text-xs",
  md: "text-sm",
  lg: "text-lg",
  xl: "text-2xl",
} as const;

function getInitials(name?: string): string {
  if (!name) return "?";
  const parts = name.trim().split(/\s+/);
  if (parts.length === 0 || !parts[0]) return "?";
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }
  return parts[0][0].toUpperCase();
}

const FALLBACK_FILLS = [
  "primary",
  "secondary",
  "success",
  "warning",
  "magenta",
  "purple",
] as const;

type FallbackKey = (typeof FALLBACK_FILLS)[number];

function seedColorKey(name?: string): FallbackKey {
  if (!name) return FALLBACK_FILLS[0];
  let code = 0;
  for (let i = 0; i < name.length; i++) code += name.charCodeAt(i);
  return FALLBACK_FILLS[code % FALLBACK_FILLS.length];
}

export const Avatar = React.memo(function Avatar({
  uri,
  name,
  size = "md",
  className,
  border = true,
  accent,
}: AvatarProps) {
  const colors = useColors();
  const borderColor = colors.surfaceBorder;
  const borderStyle = border ? { borderColor, borderWidth: 2 } : undefined;
  const px = sizePx[size];
  const box = { width: px, height: px, borderRadius: px / 2 } as const;
  const { uri: currentUri, exhausted, onError } = useImageFallback(uri);

  if (uri && currentUri && !exhausted) {
    return (
      <Image
        source={{ uri: currentUri }}
        className={cn("overflow-hidden", className)}
        style={[box, { backgroundColor: colors.surfaceOverlay }, borderStyle]}
        transition={200}
        cachePolicy="memory-disk"
        contentFit="cover"
        onError={() => {
          if (__DEV__) console.warn("Failed to load avatar image:", currentUri);
          onError();
        }}
        recyclingKey={currentUri}
      />
    );
  }

  const fallbackKey = seedColorKey(name);
  const bg = accent ?? colors[fallbackKey];

  return (
    <View
      className={cn("overflow-hidden items-center justify-center", className)}
      style={[box, { backgroundColor: bg }, borderStyle]}
    >
      <Label tone="inverse" className={cn(sizeText[size])}>
        {getInitials(name)}
      </Label>
    </View>
  );
});
