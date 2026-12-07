import React from "react";
import { View, TouchableOpacity } from "react-native";
import { openUrl, EXTERNAL_URLS } from "@/lib/urlUtils";
import { Meta, Label } from "./Typography";

export const DonateFooter = React.memo(function DonateFooter() {
  return (
    <View className="items-center gap-1 py-4 bg-bg border-t border-surface-border">
      <Meta tone="secondary">toss a coin to your developer</Meta>
      <View className="flex-row items-center gap-4 mt-1">
        <TouchableOpacity
          onPress={() => openUrl(EXTERNAL_URLS.devDonateKofi)}
          activeOpacity={0.7}
          accessibilityRole="link"
          accessibilityLabel="tip the developer on Ko-fi"
        >
          <Label tone="primaryAccent">ko-fi</Label>
        </TouchableOpacity>
      </View>
    </View>
  );
});