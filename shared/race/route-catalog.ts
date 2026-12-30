import { buildTrack, GATES, sampleTrack, TRACK, TRACK_LENGTH } from "./track";
import { COURT, EAST, PERIMETER, WEST } from "./routes/campus";

export type TrackId = 0 | 1 | 2 | 3 | 4;
export type RaceTrack = ReturnType<typeof buildTrack> & Readonly<{
  id: TrackId;
  name: string;
  nameEn: string;
}>;

export const RACE_TRACKS: readonly RaceTrack[] = Object.freeze([
  Object.freeze({ id: 0, name: "Strahovský okruh", nameEn: "Strahov Circuit",
    track: TRACK, gates: GATES, length: TRACK_LENGTH, sampleTrack }),
  Object.freeze({ id: 1, name: "Kolem kolejí", nameEn: "Campus Loop", ...buildTrack(PERIMETER) }),
  Object.freeze({ id: 2, name: "Západní bloky", nameEn: "West Halls", ...buildTrack(WEST) }),
  Object.freeze({ id: 3, name: "Východní bloky", nameEn: "East Halls", ...buildTrack(EAST) }),
  Object.freeze({ id: 4, name: "Kolejní dvůr", nameEn: "Campus Courtyard", ...buildTrack(COURT) }),
]);

export function isTrackId(value: unknown): value is TrackId {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value < RACE_TRACKS.length;
}

export function raceTrack(trackId = 0): RaceTrack {
  if (!isTrackId(trackId)) throw new RangeError("Unknown race track");
  return RACE_TRACKS[trackId];
}
