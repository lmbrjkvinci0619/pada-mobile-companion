import {
  resolveGameLocation,
  formatLocationAddress,
  buildGoogleMapsUrl,
} from "./maps";
import type { Event, Location } from "@/types";

const edgelyField: Location = {
  id: "10",
  name: "Edgely",
  address: "4001 Belmont Ave",
  city: "Philadelphia",
  state: "PA",
  zip: "19104",
  latitude: 39.9896,
  longitude: -75.2063,
};

const baseGame: Event = {
  id: "g1",
  type: "game",
  status: "scheduled",
  title: "Home vs Away",
  fieldName: "Edgely 3",
  location: {
    id: "field",
    name: "Edgely 3",
    address: "",
    city: "",
  },
};

describe("maps & field location helpers", () => {
  it("resolves field address and coordinates from event fields by prefix match", () => {
    const resolved = resolveGameLocation(baseGame, [edgelyField]);
    expect(resolved?.address).toBe("4001 Belmont Ave");
    expect(resolved?.city).toBe("Philadelphia");
    expect(resolved?.latitude).toBe(39.9896);
    expect(resolved?.name).toBe("Edgely 3");
  });

  it("formats full address without duplicating repeated tokens", () => {
    expect(
      formatLocationAddress({
        id: "1",
        name: "Philadelphia",
        address: "4001 Belmont Ave",
        city: "Philadelphia",
        state: "PA",
        zip: "19104",
      }),
    ).toBe("4001 Belmont Ave, Philadelphia, PA, 19104");
  });

  it("builds Google Maps URL from coordinates when valid, or full formatted address otherwise", () => {
    expect(buildGoogleMapsUrl(edgelyField)).toBe(
      "https://www.google.com/maps/dir/?api=1&destination=39.9896,-75.2063",
    );

    const noCoords: Location = {
      ...edgelyField,
      latitude: 0,
      longitude: 0,
    };
    expect(buildGoogleMapsUrl(noCoords)).toBe(
      "https://www.google.com/maps/dir/?api=1&destination=4001%20Belmont%20Ave%2C%20Philadelphia%2C%20PA%2C%2019104",
    );
  });
});
