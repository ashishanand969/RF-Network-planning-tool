# LoRa / LoRaWAN RF Network Planner

Browser-only planning tool for indoor, outdoor and hybrid LoRa deployments. IN865 (WPC G.S.R. 853(E)) is the default band, with EU868, US915 and AS923 presets. It has a multi-wall ray engine, vendor antenna file import, uplink and downlink link budgets, and gateway auto-placement that accounts for redundancy.

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # 56 unit tests (vitest)
npm run build      # static bundle in dist/ — no backend
npm run build:single  # one self-contained HTML in dist-single/ (enables standalone sharing)
```

Click **Load sample warehouse** for a 120 × 80 m distribution centre. It comes with an office block, an insulated cold room, four dense racking bays, a press line, an electrical room, docks, a mezzanine node on floor 1 and antenna profiles for a fictional vendor. Sample antenna files to try uploading are in `public/samples/` (`.msi`, `.csv`, `.json`, `.s1p`, `.s2p`).

## Architecture

```
src/lib/            pure, strictly-typed, UI-free (all unit-tested)
  types.ts          domain model (plan-pixel geometry, metres in physics)
  geometry.ts       ray–segment intersection, grazing angle, polygon clipping, bearings, snapping
  lora.ts           SNR floors, sensitivity, Semtech Time-on-Air, min viable SF
  regulatory.ts     IN865/EU868/US915/AS923 presets, EIRP→ERP, ERP/EIRP/conducted/duty-cycle/dwell checks
  antenna.ts        G(az,el) lookup + 1° LUT, CSV/JSON/MSI/Touchstone parsers, presets, 3GPP scalar fallback
  propagation.ts    path-loss models, wall/zone/slab engine with caps, UL+DL link budget
  heatmap.ts        coarse coverage grid (UL/DL RSSI, margin, achievable SF, redundancy) + colour maps
  analysis.ts       per-node evaluation, compliance, ranked remediation suggestions
  optimizer.ts      redundancy-aware gateway placement, MAPL, ray-marched effective reach
  measurements.ts   survey CSV import, residuals, regularised least-squares model calibration
  share.ts          compressed #plan= links, standalone-file embedding
  wallDetect.ts     Otsu threshold → run-length bands → collinear merge → corner joining →
                    text/blob/fixture rejection → exterior-vs-interior material guess
  sample.ts / defaults.ts / validation.ts / report.ts
src/state/store.tsx React context: project, undo/redo, profiles & scenarios (localStorage)
src/components/     Intake, PlanCanvas (HTML5 canvas, 60 fps), CalibrationWizard, Inspector,
                    Diagnostics, Optimizer, AntennaLibrary (+PolarPlot), Settings, Scenarios
```

## Formulas

| Quantity | Formula |
|---|---|
| EIRP / ERP | `EIRP = P_tx + G_peak − L_cable − L_file` · `ERP = EIRP − 2.15` |
| Noise floor | `N = −174 + 10·log10(BW_Hz) + NF` |
| Sensitivity | `S = N + SNR_min(SF)`, SNR_min = −7.5, −10, −12.5, −15, −17.5, −20 dB for SF7…12 |
| FSPL (1 m) | `20·log10(f_MHz) − 27.55` |
| Log-distance | `PL(d) = FSPL(1 m) + 10·n·log10(d)`; `n = n_clean` (≈2.0–2.2) when walls/zones are drawn, else `n_bulk` |
| Outdoor two-ray | beyond `d_bp = 4·h_t·h_r/λ` the slope becomes 40 dB/decade |
| Wall | `L_i = min(L_mat · m_i, C_obs)`, `m_i = min(1/sin θ, k_graze)` for thick walls (θ = grazing angle), 1 otherwise |
| Zone | `min(α·ℓ_inside, C_obs)` (dB/m) or `min(flat, C_obs)` |
| Obstacle cap | `L_obs = min(Σ L_wall + Σ L_zone, C_total)` (diffraction / flanking) |
| Slabs | `|floor_gw − floor_node| · L_slab` |
| Antenna gain | `G(az,el) = G_peak + A(az − heading) + E(el + downtilt)`, or bilinear on a 2-D grid; floor −40 dB |
| RSSI_UL | `P_node + G_node − L_node − L_body − PL − L_obs − L_slab + G_gw − L_gw` |
| RSSI_DL | `P_gw + G_gw − L_gw − PL − L_obs − L_slab + G_node − L_node − L_body` |
| Margin / SNR | `M = RSSI − S(SF,BW,NF_rx)`, `SNR = RSSI − N` |
| Time-on-Air | Semtech AN1200.13 (LDRO auto when T_sym ≥ 16 ms) |

Defaults: per-obstacle cap 38 dB; total cap 60 dB indoor and 55 dB outdoor; grazing cap 2.0× indoor and 1.5× outdoor; slab 15 dB.

## Gateway placement and redundancy

`optimizer.ts` evaluates a candidate grid with the full engine, in both link directions. It then runs a greedy weighted set-cover. Under-redundant nodes come first (each node must be heard by ≥ R gateways at the fade margin), then area coverage. Local search refines the result. Gateways are kept at least `max(10 m, 20 % of the plan diagonal)` apart so that redundant links fail independently. **Find minimum** increases K until every node meets R.

The **distance budget** card marches 72 rays from the gateway through the real walls and zones. It reports the worst and median reach, which is a more useful gateway↔node spacing guide than a free-space MAPL range.

## Layout calibration notes

- The reference length accepts `5.9`, `590 cm`, `19'4"`, `19 ft 4 in` or US plan notation `19/4` (feet/inches).
- Auto-detection finds horizontal and vertical walls. It rejects text, fixture outlines and filled blobs (fireplaces, columns), and joins corners onto wall centrelines. A wall is guessed **exterior** when perpendicular rays from it reach the plan edge without crossing another wall; everything else starts as an interior partition. Confirm or bulk-reassign materials in step 2.
- Window glazing (thin double lines) isn't auto-detected. Trace it with the wall tool (W) and pick *Glass*.

## Multi-floor plans

Use the **F0 / F1 / ＋** switcher in the header or the **Floors** tab to add storeys above or below. Each storey can have its own plan image, aligned to the ground floor by pixels-per-metre and an X/Y offset (the ground floor shows faintly underneath). You can also auto-detect its walls, or copy the walls from another floor. Walls, zones and devices you draw go on the floor you're viewing.

Physics: a link between floors adds `|Δfloor| × slab loss` and uses the 3-D distance (storey height). Walls and zones on **both** endpoint floors are counted at **half weight**, since the path spends roughly half its horizontal run in each storey. Same-floor links only see that floor's walls. The heatmap shows coverage for a sensor on the floor you're viewing.

## Survey calibration (live measurements)

On the **Survey** tab, import a CSV of walk-test readings: `x,y,rssi` in metres from the plan's top-left (or `x_px,y_px`), plus optional `floor, gateway, direction (ul|dl), snr, label`. Each reading is marked on the plan with its measured − predicted error.

**Fit model to readings** minimises

    J = mean(RSSI_meas − RSSI_pred)² + λk·Σ(k_c − 1)² + λn·(n − n₀)²

over the path-loss exponent `n`, a system-loss offset, and a loss scale `k_c` for each wall material and zone type the survey rays actually cross. It uses bounded coordinate descent with golden-section line searches. The regularisation keeps classes that only a few readings cross close to their defaults, and the panel flags them. **Apply** writes the fitted values back into the model (undo with ⌘Z). **Synthetic demo survey** generates clearly labelled fake readings from a lossier "true" building, so you can try the workflow.

## Sharing

On the **Share** tab:

- **Copy share link:** the whole project (plan image included) is deflate-compressed into the URL `#plan=` fragment. The fragment is never sent to the server, and nothing is uploaded. Typical plans produce links of 10–300 KB; links over about 2 MB are refused.
- **Download standalone file:** the single-file build (`npm run build:single`) with the project embedded. Teammates open it by double-clicking, fully offline, and can re-share from it.

Anyone with a link or file can see the floor-plan image, so share them only with people who should see the layout.

## Diagonal walls

After horizontal and vertical walls are found, their pixels are erased. A Hough transform over the remaining ink then finds thick straight strokes at least 10° off-axis. Peaks are extracted greedily, and each run is accepted only if its measured stroke width is at least half the typical wall thickness, so door swings, hatching and text are rejected. Diagonal endpoints snap onto neighbouring walls.
