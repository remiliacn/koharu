'use client'

import { create } from 'zustand'
import { persist } from 'zustand/middleware'

import type {
  Bounds,
  LayerId,
  PageId,
  PipelineEvent,
  RunId,
  Size,
  Stage,
  Tool,
  Transfer,
  Typed,
} from '@koharu/ipc/protocol'

import { toolKeys } from './shortcuts'

export type CanvasTool = Tool
export const MIN_BRUSH_DIAMETER = 1
export function maxBrushDiameter(size: Size): number {
  // Assume that for all sizes below 2048 width, 128 is sufficient.
  // For anything above, scale by percentage greater than 2048 width.
  return Math.round(Math.max(size.width / 2048, 1.0) * 128)
}

/** What a single key does: picks a tool, fits the page to the window, or shows the masks. */
export type ShortcutAction = CanvasTool | 'fit' | 'masks'
export type Shortcuts = Record<ShortcutAction, string>

/** The single keys Settings can rebind: each tool's, then 0 to fit the page, as Photoshop's Ctrl+0
 * does, and Q to show the masks, as Photoshop's Quick Mask. */
export const defaultShortcuts: Shortcuts = { ...toolKeys, fit: '0', masks: 'q' }

export interface CanvasBrush {
  diameter: number
  color: string
}

/** Where the page shows: a page point `p` sits at `p * zoom + (x, y)` in CSS pixels from the
 * canvas element's corner, as the native canvas publishes it. */
export interface Camera {
  zoom: number
  x: number
  y: number
}

/** What opens a Layers row's opacity and words. */
export const layerOpenings = ['click', 'double_click'] as const
export type LayerOpening = (typeof layerOpenings)[number]

export const pipelineScopes = ['selected-pages', 'project'] as const
export type PipelineScope = (typeof pipelineScopes)[number]
/** The stages as the interface lists them, translation before inpainting as the fork listed them;
 * a run still takes them in the pipeline's own order. */
export const pipelineStages: readonly Stage[] = ['detect', 'recognize', 'translate', 'inpaint']

/** A pipeline run as the activity center shows it, from the pipeline's events. */
export interface Job {
  id: RunId
  state: 'running' | 'done' | 'failed' | 'stopped'
  /** The page stages done, of `total`. */
  completed: number
  total: number
  /** The stage started last, and its page. */
  stage: Stage | null
  page: PageId | null
  error: string | null
  /** The pages a stage failed on. */
  failed: PageId[]
}

interface KoharuStore {
  initialized: boolean
  jobs: Record<string, Job>
  downloads: Record<string, Transfer>
  camera: Camera
  /** Where the area the canvas's marquee and lasso marked lies on the page. */
  area: Bounds | null
  /** The text the canvas is typing into, and its selected characters' style. */
  typing: Typed | null
  /** The colour the canvas's picker picked last, numbered so a repeat counts. */
  picked: { color: string; serial: number } | null
  selectedLayers: LayerId[]
  /** The selection the canvas has, so one it published isn't sent back to it. */
  canvasSelection: LayerId[]
  selectedPages: PageId[]
  tool: CanvasTool
  brush: CanvasBrush
  /** Whether the page's inpainting masks show on the canvas, taking the brush and the eraser. */
  masksShown: boolean
  /** That the eraser showed the masks, which leaving it hides again. */
  eraserShowedMasks: boolean
  processingScope: PipelineScope
  processingStages: Stage[]
  settingsOpen: boolean
  /** Whether the canvas shows the page's scan alone. */
  original: boolean
  /** Whether the History window shows over the canvas. */
  historyOpen: boolean
  shortcuts: Shortcuts
  layerOpening: LayerOpening
  setLayerOpening: (opening: LayerOpening) => void
  /** Whether the main window reads the open project, not edits it. */
  reading: boolean
  selectPages: (pages: PageId[]) => void
  setProcessingScope: (scope: PipelineScope) => void
  setProcessingStages: (stages: Stage[]) => void
  setSettingsOpen: (open: boolean) => void
  setOriginal: (original: boolean) => void
  setHistoryOpen: (open: boolean) => void
  setShortcut: (action: ShortcutAction, key: string) => void
  setReading: (reading: boolean) => void
  selectLayers: (layers: LayerId[]) => void
  setTool: (tool: CanvasTool) => void
  setBrush: (brush: CanvasBrush) => void
  setMasksShown: (shown: boolean) => void
  dismissJob: (id: string) => void
  dismissDownload: (id: number) => void
}

/** What outlives a restart. */
type Persisted = Pick<
  KoharuStore,
  'shortcuts' | 'tool' | 'brush' | 'processingScope' | 'processingStages' | 'layerOpening'
>

export const useKoharuStore = create<KoharuStore>()(
  persist(
    (set) => ({
      initialized: false,
      jobs: {},
      downloads: {},
      camera: { zoom: 1, x: 0, y: 0 },
      area: null,
      typing: null,
      picked: null,
      selectedLayers: [],
      canvasSelection: [],
      selectedPages: [],
      tool: 'select',
      brush: { diameter: 48, color: '#FFFFFF' },
      masksShown: false,
      eraserShowedMasks: false,
      processingScope: 'selected-pages',
      processingStages: [...pipelineStages],
      settingsOpen: false,
      original: false,
      historyOpen: false,
      reading: false,
      shortcuts: defaultShortcuts,
      layerOpening: 'click',
      setLayerOpening: (layerOpening) => set({ layerOpening }),
      selectPages: (selectedPages) => set({ selectedPages: [...new Set(selectedPages)] }),
      setProcessingScope: (processingScope) => set({ processingScope }),
      setProcessingStages: (processingStages) => set({ processingStages }),
      setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
      setOriginal: (original) => set({ original }),
      setHistoryOpen: (historyOpen) => set({ historyOpen }),
      setReading: (reading) => set({ reading }),
      setShortcut: (action, key) =>
        set((state) => ({
          shortcuts: { ...state.shortcuts, [action]: key.toLowerCase().slice(0, 1) },
        })),
      selectLayers: (selectedLayers) => set({ selectedLayers: [...new Set(selectedLayers)] }),
      // The eraser shows the masks it edits and hides them again on leaving, unless the user
      // chose whether they show meanwhile.
      setTool: (tool) =>
        set((state) => {
          if (tool === state.tool) return { tool }
          if (tool === 'eraser' && !state.masksShown) {
            return { tool, masksShown: true, eraserShowedMasks: true }
          }
          if (state.eraserShowedMasks) return { tool, masksShown: false, eraserShowedMasks: false }
          return { tool }
        }),
      setBrush: (brush) => set({ brush }),
      setMasksShown: (masksShown) => set({ masksShown, eraserShowedMasks: false }),
      dismissJob: (id) =>
        set((state) => {
          const jobs = { ...state.jobs }
          delete jobs[id]
          return { jobs }
        }),
      dismissDownload: (id) =>
        set((state) => {
          const downloads = { ...state.downloads }
          delete downloads[String(id)]
          return { downloads }
        }),
    }),
    {
      // What a user chooses once and expects again next time, as Photoshop keeps its tool and
      // brush, outlives a restart: the shortcuts, the tool and brush, the processing choices, what
      // opens a Layers row; what's selected, running, or open starts
      // afresh. Upstream keeps its share in `koharu.workspace`; the fork keeps all of it in the
      // entry its shortcuts were saved in first. A value saved that isn't one any more keeps its
      // default, a binding for an action that's gone is dropped, and with no stage left a run does
      // every stage.
      name: 'koharu-shortcuts',
      partialize: (state) => ({
        shortcuts: state.shortcuts,
        tool: state.tool,
        brush: state.brush,
        processingScope: state.processingScope,
        processingStages: state.processingStages,
        layerOpening: state.layerOpening,
      }),
      merge: (persisted, current) => {
        const saved = persisted as Partial<Persisted> | undefined
        const shortcuts = { ...current.shortcuts }
        for (const action of Object.keys(shortcuts) as ShortcutAction[]) {
          if (typeof saved?.shortcuts?.[action] === 'string') {
            shortcuts[action] = saved.shortcuts[action]
          }
        }
        const stages = Array.isArray(saved?.processingStages) ? saved.processingStages : []
        const processingStages = pipelineStages.filter((stage) => stages.includes(stage))
        const tool = (Object.keys(toolKeys) as CanvasTool[]).find((tool) => tool === saved?.tool)
        const brush = saved?.brush
        return {
          ...current,
          shortcuts,
          // The eraser comes back as choosing it shows it, with the masks it edits.
          ...(tool && {
            tool,
            masksShown: tool === 'eraser',
            eraserShowedMasks: tool === 'eraser',
          }),
          brush:
            typeof brush?.diameter === 'number' &&
            brush.diameter >= MIN_BRUSH_DIAMETER &&
            typeof brush.color === 'string'
              ? { diameter: brush.diameter, color: brush.color }
              : current.brush,
          processingScope:
            pipelineScopes.find((scope) => scope === saved?.processingScope) ??
            current.processingScope,
          processingStages:
            processingStages.length > 0 ? processingStages : current.processingStages,
          layerOpening:
            layerOpenings.find((opening) => opening === saved?.layerOpening) ??
            current.layerOpening,
        }
      },
    },
  ),
)

/** Every run's events so far, as the editor loads. */
export function receiveRuns(events: PipelineEvent[]): void {
  const jobs: Record<string, Job> = {}
  for (const event of events) jobs[String(event.run)] = fold(jobs[String(event.run)], event)
  useKoharuStore.setState({ initialized: true, jobs })
}

export function receivePipeline(event: PipelineEvent): void {
  useKoharuStore.setState((state) => ({
    jobs: { ...state.jobs, [String(event.run)]: fold(state.jobs[String(event.run)], event) },
  }))
}

/** `job` with a page a stage failed on, which shows once the run ends. */
function failed(job: Job, { page, reason }: { page: PageId; reason: string }): Job {
  return { ...job, error: reason, failed: [...job.failed, page] }
}

function fold(job: Job | undefined, event: PipelineEvent): Job {
  const current: Job = job ?? {
    id: event.run,
    state: 'running',
    completed: 0,
    total: 0,
    stage: null,
    page: null,
    error: null,
    failed: [],
  }
  switch (event.kind) {
    case 'queued':
      return { ...current, total: event.steps }
    case 'started':
      return { ...current, stage: event.stage, page: event.page }
    case 'finished':
      return { ...current, completed: current.completed + 1 }
    case 'failed':
      return { ...failed(current, event), completed: current.completed + 1 }
    case 'ended': {
      const { outcome } = event
      const ended = outcome.kind === 'failed' ? failed(current, outcome) : current
      return { ...ended, state: ended.failed.length > 0 ? 'failed' : outcome.kind }
    }
  }
}

export function receiveDownload(download: Transfer): void {
  useKoharuStore.setState((state) => {
    const downloads = { ...state.downloads }
    if (download.state === 'Finished') delete downloads[String(download.id)]
    else downloads[String(download.id)] = download
    return { downloads }
  })
}

/** A selection the canvas made. */
export function receiveCanvasSelection(layers: LayerId[]): void {
  useKoharuStore.setState({ selectedLayers: [...new Set(layers)], canvasSelection: layers })
}

export function receivePickedColor(color: string): void {
  useKoharuStore.setState((state) => ({
    picked: { color, serial: (state.picked?.serial ?? 0) + 1 },
  }))
}
