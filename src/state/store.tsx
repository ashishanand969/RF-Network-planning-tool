import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { DeviceProfile, HeatmapLayer, Project } from '../lib/types';
import { builtInProfiles, newProject } from '../lib/defaults';
import { evaluateProject, type Evaluation } from '../lib/analysis';

export type Tool = 'select' | 'wall' | 'zoneRect' | 'zonePoly' | 'gateway' | 'node' | 'scale' | 'pan';
export type Selection = { kind: 'device' | 'wall' | 'zone'; id: string } | null;

export interface Scenario {
  id: string;
  name: string;
  savedAt: string;
  project: Project;
}

interface Ctx {
  project: Project;
  /** Update project; `commit` = push an undo snapshot (default true). */
  update: (fn: (p: Project) => Project, commit?: boolean) => void;
  replace: (p: Project) => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  beginGesture: () => void;
  profiles: DeviceProfile[];
  saveProfile: (p: DeviceProfile) => void;
  deleteProfile: (id: string) => void;
  scenarios: Scenario[];
  setScenarios: (s: Scenario[]) => void;
  selection: Selection;
  setSelection: (s: Selection) => void;
  tool: Tool;
  setTool: (t: Tool) => void;
  layer: HeatmapLayer;
  setLayer: (l: HeatmapLayer) => void;
  wallMaterial: string;
  setWallMaterial: (m: string) => void;
  zoneType: string;
  setZoneType: (z: string) => void;
  cellM: number;
  setCellM: (c: number) => void;
  evaluation: Evaluation | null;
  dragging: boolean;
  setDragging: (d: boolean) => void;
  /** Last drawn scale reference line length in plan px. */
  scaleLinePx: number | null;
  setScaleLinePx: (v: number | null) => void;
  wizardOpen: boolean;
  setWizardOpen: (v: boolean) => void;
  started: boolean;
  setStarted: (v: boolean) => void;
  canvasRef: React.MutableRefObject<HTMLCanvasElement | null>;
  ghostGateways: Array<{ x: number; y: number }>;
  setGhostGateways: (g: Array<{ x: number; y: number }>) => void;
  /** Floor currently shown/edited on the canvas. */
  activeFloor: number;
  setActiveFloor: (f: number) => void;
  showResiduals: boolean;
  setShowResiduals: (v: boolean) => void;
  /** Banner text (e.g. "Opened shared plan"). */
  notice: string | null;
  setNotice: (n: string | null) => void;
}

const AppContext = createContext<Ctx | null>(null);
const LS_PROFILES = 'lora-planner.profiles.v1';
const LS_SCENARIOS = 'lora-planner.scenarios.v1';

function loadJson<T>(key: string, fallback: T): T {
  try {
    const s = localStorage.getItem(key);
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [project, setProject] = useState<Project>(() => newProject('indoor'));
  const past = useRef<Project[]>([]);
  const future = useRef<Project[]>([]);
  const [, force] = useState(0);
  const [userProfiles, setUserProfiles] = useState<DeviceProfile[]>(() => loadJson(LS_PROFILES, []));
  const builtIns = useMemo(() => builtInProfiles(), []);
  const profiles = useMemo(() => [...builtIns, ...userProfiles], [builtIns, userProfiles]);
  const [scenarios, setScenariosState] = useState<Scenario[]>(() => loadJson(LS_SCENARIOS, []));
  const [selection, setSelection] = useState<Selection>(null);
  const [tool, setTool] = useState<Tool>('select');
  const [layer, setLayer] = useState<HeatmapLayer>('margin');
  const [wallMaterial, setWallMaterial] = useState('drywall');
  const [zoneType, setZoneType] = useState('racking');
  const [cellM, setCellM] = useState(1);
  const [dragging, setDragging] = useState(false);
  const [scaleLinePx, setScaleLinePx] = useState<number | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [started, setStarted] = useState(false);
  const [ghostGateways, setGhostGateways] = useState<Array<{ x: number; y: number }>>([]);
  const [activeFloor, setActiveFloor] = useState(0);
  const [showResiduals, setShowResiduals] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const gestureOpen = useRef(false);

  const pushPast = (p: Project) => {
    past.current.push(p);
    if (past.current.length > 60) past.current.shift();
    future.current = [];
  };

  const projRef = useRef(project);
  const commitState = (next: Project) => {
    projRef.current = next;
    setProject(next);
  };

  const update = useCallback((fn: (p: Project) => Project, commit = true) => {
    const prev = projRef.current;
    const next = fn(prev);
    if (next === prev) return;
    if (commit && !gestureOpen.current) pushPast(prev);
    commitState(next);
    if (commit) force((x) => x + 1);
  }, []);

  /** Call at the start of a drag: snapshot once, then stream uncommitted updates. */
  const beginGesture = useCallback(() => {
    pushPast(projRef.current);
    gestureOpen.current = true;
    const end = () => {
      gestureOpen.current = false;
      window.removeEventListener('pointerup', end);
      force((x) => x + 1);
    };
    window.addEventListener('pointerup', end);
  }, []);

  const replace = useCallback((p: Project) => {
    pushPast(projRef.current);
    commitState(p);
    setSelection(null);
    setActiveFloor(0);
    force((x) => x + 1);
  }, []);

  const undo = useCallback(() => {
    const prev = past.current.pop();
    if (!prev) return;
    future.current.push(projRef.current);
    commitState(prev);
    force((x) => x + 1);
  }, []);
  const redo = useCallback(() => {
    const nxt = future.current.pop();
    if (!nxt) return;
    past.current.push(projRef.current);
    commitState(nxt);
    force((x) => x + 1);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(LS_PROFILES, JSON.stringify(userProfiles));
    } catch {
      /* quota — ignore */
    }
  }, [userProfiles]);

  const setScenarios = useCallback((s: Scenario[]) => {
    setScenariosState(s);
    try {
      localStorage.setItem(LS_SCENARIOS, JSON.stringify(s));
    } catch {
      console.warn('Scenario storage quota exceeded; scenarios kept for this session only.');
    }
  }, []);

  const saveProfile = useCallback((p: DeviceProfile) => {
    setUserProfiles((list) => [...list.filter((x) => x.id !== p.id), { ...p, builtIn: false }]);
  }, []);
  const deleteProfile = useCallback((id: string) => setUserProfiles((list) => list.filter((x) => x.id !== id)), []);

  const evaluation = useMemo(() => {
    if (!project.pixelsPerMeter || !project.image) return null;
    try {
      return evaluateProject(project, profiles);
    } catch (e) {
      console.error(e);
      return null;
    }
  }, [project, profiles]);

  const value: Ctx = {
    project,
    update,
    replace,
    undo,
    redo,
    canUndo: past.current.length > 0,
    canRedo: future.current.length > 0,
    beginGesture,
    profiles,
    saveProfile,
    deleteProfile,
    scenarios,
    setScenarios,
    selection,
    setSelection,
    tool,
    setTool,
    layer,
    setLayer,
    wallMaterial,
    setWallMaterial,
    zoneType,
    setZoneType,
    cellM,
    setCellM,
    evaluation,
    dragging,
    setDragging,
    scaleLinePx,
    setScaleLinePx,
    wizardOpen,
    setWizardOpen,
    started,
    setStarted,
    canvasRef,
    ghostGateways,
    setGhostGateways,
    activeFloor,
    setActiveFloor,
    showResiduals,
    setShowResiduals,
    notice,
    setNotice,
  };
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): Ctx {
  const c = useContext(AppContext);
  if (!c) throw new Error('useApp outside provider');
  return c;
}
