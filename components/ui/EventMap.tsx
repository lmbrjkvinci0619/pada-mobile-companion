import React from "react";
import { View } from "react-native";
import MapView, { Marker } from "react-native-maps";

interface EventMapProps {
  latitude: number;
  longitude: number;
  title?: string;
  height?: number;
}

export default function EventMap({ latitude, longitude, title, height = 160 }: EventMapProps) {
  return (
    <View style={{ height, width: "100%" }}>
      <MapView
        style={{ flex: 1 }}
        initialRegion={{
          latitude,
          longitude,
          latitudeDelta: 0.01,
          longitudeDelta: 0.01,
        }}
        scrollEnabled={false}
        zoomEnabled={false}
        accessibilityElementsHidden
        importantForAccessibility="no"
      >
        <Marker coordinate={{ latitude, longitude }} title={title} />
      </MapView>
    </View>
  );
}
