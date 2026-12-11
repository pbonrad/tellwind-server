import type { BoatDetails, BoatDetailField } from '../src/api/schema.gen.ts'

/** A boat's details with nothing entered or reported, no home harbour (the fields every `UserBoat` carries). */
export const NO_DETAILS: { details: BoatDetails; detailsFromSignalK: BoatDetailField[]; signalkDetails: null; home: null; planningSpeed: null; averageSpeed: null } = {
  details: { model: null, homePort: null, yearBuilt: null, mmsi: null, callsign: null, length: null, beam: null, draft: null, airHeight: null },
  detailsFromSignalK: [],
  signalkDetails: null,
  home: null,
  planningSpeed: null,
  averageSpeed: null,
}
