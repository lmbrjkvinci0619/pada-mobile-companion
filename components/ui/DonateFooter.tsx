import React from "react";
import { View, TouchableOpacity } from "react-native";
import { openUrl, EXTERNAL_URLS } from "@/lib/urlUtils";
import { Meta, Label } from "./Typography";

export const DonateFooter = React.memo(function DonateFooter() {
  return (
    <View className="flex-row items-center justify-center gap-2 py-2 bg-bg border-t border-surface-border">
      <Meta tone="secondary">toss a coin to your developer</Meta>
      <TouchableOpacity
        onPress={() => openUrl(EXTERNAL_URLS.devDonateKofi)}
        activeOpacity={0.7}
        accessibilityRole="link"
        accessibilityLabel="tip the developer on Ko-fi"
        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
      >
        <Label tone="primaryAccent">ko-fi</Label>
      </TouchableOpacity>
    </View>
  );
});