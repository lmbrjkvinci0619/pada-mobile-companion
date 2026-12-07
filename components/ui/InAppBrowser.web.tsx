import React, { useMemo } from "react";
import { Linking, View } from "react-native";
import { useColors } from "@/lib/tokens";
import { Button } from "@/components/ui/Button";
import { Body, EyebrowTight } from "@/components/ui";
import { sanitizeWebUrl } from "./inAppBrowserUtils";

export { sanitizeWebUrl, hostFromUrl } from "./inAppBrowserUtils";

interface InAppBrowserProps {
  url: string;
}

/**
 * The native app renders pada.org inside a WebView and strips the page down
 * to its main content column. There is no WebView on the web, so the page is
 * offered as an external link instead.
 */
export default function InAppBrowser({ url }: InAppBrowserProps) {
  const colors = useColors();
  const safeUrl = useMemo(() => sanitizeWebUrl(url), [url]);

  if (!safeUrl) {
    return null;
  }

  return (
    <View className="flex-1 items-center justify-center gap-4 px-6">
      <EyebrowTight tone="secondary" className="tracking-[0.16em]">
        pada.org
      </EyebrowTight>
      <Body tone="secondary" className="text-center">
        Open this page on pada.org.
      </Body>
      <Button
        variant="primary"
        label="Open page"
        onPress={() => {
          Linking.openURL(safeUrl).catch(() => undefined);
        }}
      />
    </View>
  );
}
