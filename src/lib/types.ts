/**
 * Shared domain types for the LoRa RF planner.
 *
 * Coordinate conventions
 * ----------------------
 *  - Plan geometry (walls, zones, devices) is stored in *plan pixels* (the pixel space of the
 *    uploaded layout image). Physics converts to metres with `pixelsPerMeter`, so re-calibrating
 *    the scale never moves anything on the drawing.
 *  - Screen/plan y grows downward. Bearings/headings are compass style: 0° = up ("north"),
 *    90° = right ("east"), clockwise positive.
 *  - Elevation: +90° = straight up, 0° = horizon, −90° = straight down.
 *    Antenna `downtiltDeg` > 0 tilts the main beam below the horizon.
 */

export interface Vec2 {
  x: number;
  y: number;
}

export type EnvironmentKind = 'indoor' | 'outdoor' | 'hybrid';

export type RegionId = 'IN865' | 'EU868' | 'US915' | 'AS923';

export type SpreadingFactor = 7 | 8 | 9 | 10 | 11 | 12;
export type BandwidthKHz = 125 | 250 | 500;
/** Coding rate 4/(4+cr): 1 → 4/5 … 4 → 4/8 */
export type CodingRate = 1 | 2 | 3 | 4;

export interface Material {
  id: string;
  name: string;
  /** Attenuation for a perpendicular crossing at the active frequency, dB. */
  lossDb: number;
  /** Thick walls get the grazing-angle (1/sin θ) penalty. */
  thick: boolean;
  color: string;
}

export interface Wall {
  id: string;
  a: Vec2;
  b: Vec2;
  materialId: string;
  /** Optional per-wall override of material loss, dB. */
  lossOverrideDb?: number;
  /** True while the wall is an unaccepted auto-detect proposal. */
  draft?: boolean;
  /** Floor index the wall belongs to (default 0). */
  floor?: number;
}

export type ZoneLossMode = 'perMeter' | 'flat';

export interface ZoneType {
  id: string;
  name: string;
  mode: ZoneLossMode;
  /** dB per metre of path inside the zone (perMeter) or dB once (flat). */
  value: number;
  color: string;
}

export interface Zone {
  id: string;
  name: string;
  typeId: string;
  polygon: Vec2[];
  /** Optional override of the zone type's value. */
  valueOverride?: number;
  /** Floor index the zone belongs to (default 0). */
  floor?: number;
}

/**
 * An additional storey's layout image. All geometry stays in the base (floor-0) pixel frame;
 * this image is drawn transformed: base_px = offsetPx + image_px · scale.
 */
export interface FloorLayer {
  floor: number;
  name: string;
  image: PlanImage | null;
  /** base pixels per image pixel */
  scale: number;
  /** image origin in base pixels */
  offsetPx: Vec2;
}

export type DeviceRole = 'gateway' | 'node';

export interface Device {
  id: string;
  name: string;
  role: DeviceRole;
  pos: Vec2;
  /** Mounting height above the device's floor, metres. */
  heightM: number;
  /** Floor index (0 = ground). Slab count = |floorA − floorB|. */
  floor: number;
  /** Compass heading of the antenna boresight, degrees. */
  headingDeg: number;
  /** Mechanical downtilt, degrees (positive = below horizon). */
  downtiltDeg: number;
  profileId: string;
  /** Node only: configured spreading factor. */
  sf?: SpreadingFactor;
  /** Optional conducted TX power override (else profile default), dBm. */
  txPowerDbm?: number;
}

/** Angular pattern; all relative values are ≤ 0 dB (normalised to peak). */
export interface AntennaPattern {
  peakGainDbi: number;
  /** [compassAzimuthDeg (relative to boresight), relativeDb] */
  azimuth?: Array<[number, number]>;
  /** [elevationDeg −90..90 (relative to boresight), relativeDb] */
  elevation?: Array<[number, number]>;
  /** Full 2-D table: rows = elevation, cols = azimuth. */
  grid?: { az: number[]; el: number[]; relDb: number[][] };
}

export interface RfFileInfo {
  kind: 'csv' | 'json' | 'msi' | 's1p' | 's2p' | 'preset' | 'scalar';
  fileName?: string;
  /** Human readable summary of what the file actually provides. */
  provides: string[];
  frequencyMHz?: number;
  /** From Touchstone: |S11| return loss at the target frequency, dB (positive). */
  returnLossDb?: number;
  vswr?: number;
  /** Mismatch loss derived from S11, dB. */
  mismatchLossDb?: number;
  /** From S21 (if 2-port): insertion loss, dB (positive). */
  insertionLossDb?: number;
  warnings: string[];
}

export interface DeviceProfile {
  id: string;
  name: string;
  company: string;
  role: DeviceRole | 'any';
  pattern: AntennaPattern;
  file: RfFileInfo;
  /** Default conducted TX power, dBm. */
  txPowerDbm: number;
  /** Cable + connector loss, dB (Touchstone losses are added on top). */
  cableLossDb: number;
  /** Receiver noise figure, dB. */
  noiseFigureDb: number;
  /** Node only: body / wall-mount proximity penalty, dB. */
  bodyLossDb: number;
  builtIn?: boolean;
}

export interface PhySettings {
  bandwidthKHz: BandwidthKHz;
  codingRate: CodingRate;
  payloadBytes: number;
  preambleSymbols: number;
  explicitHeader: boolean;
  crc: boolean;
  /** Spreading factor used for heatmaps (achievable-SF layer ignores it). */
  planningSf: SpreadingFactor;
  fadeMarginDb: number;
  /** Uplinks per device per hour, for duty-cycle checks. */
  uplinksPerHour: number;
  sfMin: SpreadingFactor;
  sfMax: SpreadingFactor;
}

export type PathLossModelId = 'logDistance' | 'twoRayBreakpoint';

export interface PropagationSettings {
  model: PathLossModelId;
  /** Exponent used when walls/zones are modelled explicitly (clean LoS baseline). */
  exponentClean: number;
  /** Bulk exponent used when no explicit obstacles exist (clutter folded in). */
  exponentBulk: number;
  /** Concrete slab loss per floor, dB. */
  slabLossDb: number;
  /** Storey height used for the vertical component of the path, m. */
  floorHeightM: number;
  /** Max grazing multiplier for thick walls (1/sin θ is capped to this). */
  grazingCap: number;
  /** Max loss attributed to any single obstruction (wall or zone), dB. */
  perObstacleCapDb: number;
  /** Max cumulative obstruction loss along a ray (diffraction/flanking), dB. */
  totalObstacleCapDb: number;
  /** Extra system loss fitted from measurements (unmodelled cable/body/clutter), dB. Default 0. */
  calibrationOffsetDb?: number;
}

/** One drive-test / site-survey reading. */
export interface Measurement {
  id: string;
  /** plan pixels (base floor frame) */
  pos: Vec2;
  floor: number;
  rssiDbm: number;
  snrDb?: number;
  /** Gateway the reading belongs to (id); if absent the best gateway is assumed. */
  gatewayId?: string;
  /** uplink = measured at the gateway from a node at `pos`; downlink = measured by a device at `pos`. */
  direction: 'uplink' | 'downlink';
  label?: string;
}

export interface RegulatorySettings {
  region: RegionId;
  categoryId: string;
}

export interface PlanImage {
  /** data: URL or object URL */
  src: string;
  width: number;
  height: number;
  fileName: string;
}

export interface Project {
  name: string;
  environment: EnvironmentKind;
  image: PlanImage | null;
  /** null until the user calibrates the scale. */
  pixelsPerMeter: number | null;
  walls: Wall[];
  zones: Zone[];
  devices: Device[];
  materials: Material[];
  zoneTypes: ZoneType[];
  phy: PhySettings;
  propagation: PropagationSettings;
  regulatory: RegulatorySettings;
  optimization: 'range' | 'battery';
  calibrationDone: boolean;
  /** Profile + height of the virtual node used for heatmap cells. */
  referenceNodeProfileId: string;
  referenceNodeHeightM: number;
  /** Required number of gateways hearing each node at the fade margin. */
  redundancyTarget: number;
  /** Imported survey readings (optional for older project files). */
  measurements?: Measurement[];
  /** Upper/lower storeys (floor 0 uses `image`). Optional for older project files. */
  floors?: FloorLayer[];
}

export type HeatmapLayer = 'none' | 'ulRssi' | 'dlRssi' | 'margin' | 'sf' | 'redundancy';
