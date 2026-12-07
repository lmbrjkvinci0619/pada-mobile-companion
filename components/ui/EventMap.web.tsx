import React from "react";

interface EventMapProps {
  latitude: number;
  longitude: number;
  title?: string;
  height?: number;
}

/**
 * `react-native-maps` has no web implementation — importing it in a browser
 * throws `codegenNativeComponent is not a function` at module load. Metro picks
 * this file over `EventMap.tsx` on web, so the native module is never bundled.
 */
export default function EventMap(_props: EventMapProps) {
  return null;
}
