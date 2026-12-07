import React from "react";
import { View, TouchableOpacity, type ViewProps } from "react-native";
import { cn } from "@/utils/cn";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { useColors } from "@/lib/tokens";
import { Section, Eyebrow } from "./Typography";

interface PageHeaderProps {
  title: string;
  subtitle?: string;
  back?: (() => void) | true;
  left?: React.ReactNode;
  right?: React.ReactNode;
  large?: boolean;
  className?: string;
}

export function PageHeader({
  title,
  subtitle,
  back,
  left,
  right,
  large = false,
  className,
}: PageHeaderProps) {
  const colors = useColors();
  const handleBack = () => {
    if (typeof back === "function") back();
    else router.back();
  };
  return (
    <View className={cn("px-5 pt-3 pb-3 bg-bg border-b border-surface-border", className)}>
      <View className="flex-row items-center justify-between">
        <View className="flex-row items-center flex-1">
          {back && (
            <TouchableOpacity
              onPress={handleBack}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel="back"
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              className="mr-3 w-10 h-10 items-center justify-center"
            >
              <Ionicons name="chevron-back" size={26} color={colors.txtPrimary} />
            </TouchableOpacity>
          )}
          {left && <View className="mr-3">{left}</View>}
          <View className="flex-1">
            <Section
              numberOfLines={1}
              style={/pada/i.test(title) ? { textTransform: "none" } : undefined}
            >
              {/pada/i.test(title) ? title.toLowerCase().replace(/pada/gi, "PADA") : title}
            </Section>
            {subtitle && (
              <Eyebrow tone="secondary" className="mt-1">
                {subtitle}
              </Eyebrow>
            )}
          </View>
        </View>
        {right}
      </View>
    </View>
  );
}

export function Divider({ className }: { className?: string }) {
  return <View className={cn("h-px bg-surface-border w-full", className)} />;
}

export function IconChip({
  name,
  color,
  background,
  size = 18,
}: {
  name: keyof typeof Ionicons.glyphMap;
  color?: string;
  background?: string;
  size?: number;
}) {
  const colors = useColors();
  const bg = background ?? colors.surfaceOverlay;
  return (
    <View
      className="w-9 h-9 items-center justify-center border border-surface-border"
      style={{ backgroundColor: bg }}
    >
      <Ionicons name={name} size={size} color={color ?? colors.txtPrimary} />
    </View>
  );
}

export function SectionLabel({
  children,
  action,
  className,
}: {
  children: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <View className={cn("flex-row items-center justify-between mb-3", className)}>
      <View className="flex-row items-center gap-2">
        <View className="h-1 w-4 bg-primary" />
        <Eyebrow tone="primary">{children}</Eyebrow>
      </View>
      {action}
    </View>
  );
}