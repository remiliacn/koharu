'use client'

import { useMutation } from '@tanstack/react-query'
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  ChevronDown,
  Italic,
  Minus,
  Pilcrow,
  Plus,
  RefreshCw,
  RemoveFormatting,
} from 'lucide-react'
import {
  type ComponentProps,
  type CSSProperties,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useHotkeys } from 'react-hotkeys-hook'
import { useTranslation } from 'react-i18next'

import { ColorWell } from '@/components/controls/ColorWell'
import { FontPicker } from '@/components/controls/FontPicker'
import { RubyField } from '@/components/controls/RubyField'
import { toHex, toRgba } from '@/lib/color'
import {
  expandLayerSelection,
  isBlockLayer,
  isTextLayer,
  letteringOf,
  walkLayers,
} from '@/lib/document'
import { readPage, send, useFonts, usePage, useProject } from '@/lib/queries'
import { setFit, setStyle, updateLayer, updateStyle } from '@/lib/scene'
import { shortcutLabel, shortcuts } from '@/lib/shortcuts'
import { useKoharuStore } from '@/lib/store'
import {
  BOLD,
  KERNELS,
  SEMIBOLD,
  cellOf,
  faceIn,
  faceOf,
  heaviest,
  scriptOfText,
  usableFontWeights,
} from '@/lib/styles'
import {
  commands,
  type Align,
  type CharKey,
  type CharStyle,
  type Direction,
  type Emphasis,
  type FontFamily,
  type Kernel,
  type Layer,
  type LayerId,
  type Orientation,
  type Text,
  type TextStyle,
  type Value,
} from '@koharu/ipc/protocol'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@koharu/ui/components/dropdown-menu'
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from '@koharu/ui/components/number-field'
import { ScrollArea } from '@koharu/ui/components/scroll-area'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@koharu/ui/components/select'
import { Toggle } from '@koharu/ui/components/toggle'
import { Tooltip, TooltipContent, TooltipTrigger } from '@koharu/ui/components/tooltip'
import { cn } from '@koharu/ui/lib/utils'

/** The renderer's last font when no face names one. */
const FALLBACK_FONT = 'Arial'
const BLACK = '#000000'
const WHITE = '#FFFFFF'

/** The selected texts' type settings in the Properties panel, as Photoshop's Character panel
 * shows them: every setting a text's lettering has, its kernel style, bold/italic (real or faux),
 * vertical orientation, ruby, emphasis marks, direction, alignment, border, and its frame's fit,
 * disabled while no text is selected. While the canvas types, a character setting styles the
 * selected characters, or the next ones typed at a caret; otherwise every character of every text
 * and block selected. A value the characters don't share shows empty. */
export function TypePanel() {
  const { t } = useTranslation()
  const borderWidthId = useId()
  const page = usePage().data
  const selectedIds = useKoharuStore((state) => state.selectedLayers)
  const styles = useProject().data?.meta.styles
  const availableFonts = useFonts().data
  const targets = useMemo(() => {
    if (!page) return []
    const leaves = expandLayerSelection(page.layers, selectedIds)
    return walkLayers(page.layers)
      .map(({ layer }) => layer)
      .filter((layer) => leaves.includes(layer.id) && (isTextLayer(layer) || isBlockLayer(layer)))
  }, [page, selectedIds])
  const current = targets[0]
  const lettering: Text | null = current ? letteringOf(current) : null
  // What the first text's kernel gives it where its own style sets nothing; a new text being typed
  // has no language yet, which reads as Latin.
  const face = useMemo(
    () => (lettering ? faceOf(lettering, styles) : faceIn('Latn', null, styles)),
    [lettering, styles],
  )
  const defaultFont = face.family ?? FALLBACK_FONT
  const typing = useKoharuStore((state) => state.typing)
  // The newest style asked for shows on the first target until the page is read with it.
  const restyle = useMutation({
    mutationFn: (edit: {
      layer: LayerId
      style: TextStyle
      targets: Layer[]
      patches: TextStyle | ((layer: Layer) => TextStyle)
    }) => setStyle(edit.targets, edit.patches),
    onSettled: readPage,
  })

  // While typing, what the canvas says its selected characters share; otherwise what every
  // character of the selected texts shares.
  const shared = useMemo(
    () => typing ?? sharedChars(targets.flatMap((layer) => letteringOf(layer) ?? [])),
    [typing, targets],
  )
  const drafted =
    current && restyle.isPending && restyle.variables.layer === current.id
      ? restyle.variables.style
      : null
  const style: TextStyle = {
    ...lettering?.style,
    ...drafted,
    chars: { ...shared.chars, ...drafted?.chars },
  }
  const chars = style.chars ?? {}
  const mixed = new Set(shared.mixed.filter((key) => drafted?.chars?.[key] === undefined))
  // A box and a path fit their text alike, a balloon's translation in a path; point text has no fit.
  const fits = targets.flatMap((layer) => {
    const frame = letteringOf(layer)?.frame
    return typeof frame === 'object' ? [(frame.box ?? frame.path)?.fit] : []
  })
  const fitted = fits.length > 0
  const autoFit = fitted && fits.every((fit) => fit === 'best')
  // Frames that don't share Auto share no size.
  const mixedFit = !autoFit && fits.includes('best')

  /** Merges `patches`, or each target's own, into each target's style, shown at once on the first. */
  const apply = (patches: TextStyle | ((layer: Layer) => TextStyle)) => {
    if (!current) return
    const patch = typeof patches === 'function' ? patches(current) : patches
    restyle.mutate({
      layer: current.id,
      style: { ...style, ...patch, chars: { ...chars, ...patch.chars } },
      targets,
      patches,
    })
  }

  /** A character setting: while typing, the canvas styles the selected characters, or holds it
   * for the next ones typed at a caret; otherwise every character of each target takes it. */
  const applyChars = (patch: CharStyle) => {
    if (!typing) return apply({ chars: patch })
    // A mark can't unset a value, so no border on some characters is a border no wide.
    const marked = patch.stroke === null ? { ...patch, stroke: undefined, stroke_width: 0 } : patch
    send(commands.styleTyping, marked)
  }

  /** Merges `patch` into each target's lettering: a text's own values, a block's translation's. */
  const update = (patch: { [key in string]: Value }) => {
    for (const layer of targets) {
      send(updateLayer, layer.id, isBlockLayer(layer) ? { translation: patch } : patch)
    }
  }

  const families = useMemo(() => {
    const available = availableFonts ?? []
    return available.some((family) => sameFont(family.name, defaultFont))
      ? available
      : [...available, placeholderFamily(defaultFont)]
  }, [availableFonts, defaultFont])
  const family = mixed.has('family') ? '' : (chars.family ?? defaultFont)
  const selectedFamily = families.find((candidate) => sameFont(candidate.name, family))
  const italic = Boolean(chars.italic ?? face.italic)
  const weight = chars.weight ?? face.weight ?? 400
  const bold = !mixed.has('weight') && weight >= SEMIBOLD
  const weights = usableFontWeights(selectedFamily)
  // What the selected family has no face for, the renderer fakes.
  const faux = fauxStyles(selectedFamily, italic)
  const size = mixed.has('size') || mixedFit ? null : Math.round((chars.size ?? 24) * 100) / 100
  const strokeWidth = chars.stroke_width ?? 0
  const stroke = chars.stroke ?? null
  const strokeEnabled = stroke !== null && stroke[3] > 0 && strokeWidth > 0
  const direction: Direction = lettering?.direction ?? 'horizontal'
  const align: Align = style.align ?? (direction === 'vertical' ? 'start' : 'center')

  // A new text being typed has no layer yet for its paragraph to go to.
  const paragraph = targets.length > 0
  const disabled = !(targets.length || typing)

  // A text's kernel shows `+` while its own values or marks set what its kernel's face does, as
  // Photoshop marks a character style with overrides. A text with no kernel is antique's.
  const kernels = new Set(
    targets.map((layer): Kernel => letteringOf(layer)?.style?.kernel ?? 'antique'),
  )
  const kernel = kernels.size === 1 ? [...kernels][0] : undefined
  const own = (value: CharStyle | null | undefined) =>
    value?.family != null || value?.weight != null || value?.italic != null
  const overridden = targets.some((layer) => {
    const text = letteringOf(layer)
    return own(text?.style?.chars) || (text?.content ?? []).some((span) => own(span.attributes))
  })
  /** Redefines the first text's style from its own values, as Google Docs' Update 'Heading 1' to
   * match does, which every text of that style then takes. */
  const updateToMatch = () => {
    if (!lettering || !kernel) return
    const script = scriptOfText(lettering)
    const currentStyle = cellOf(kernel, script, styles)
    const ownChars = lettering.style?.chars
    send(updateStyle, targets, kernel, script, {
      family: ownChars?.family ?? currentStyle?.family ?? null,
      weight: ownChars?.weight ?? currentStyle?.weight ?? null,
      italic: ownChars?.italic ?? currentStyle?.italic ?? null,
    })
  }

  const toggleBold = () => applyChars({ weight: bold ? 400 : BOLD })
  const toggleItalic = () => applyChars({ italic: !italic })
  const styling = { enabled: !disabled, preventDefault: true, useKey: true }
  useHotkeys(shortcuts.bold, toggleBold, styling)
  useHotkeys(shortcuts.italic, toggleItalic, styling)

  const cell =
    'flex h-6 gap-px rounded-md border border-input bg-background p-px *:h-full *:min-w-0 *:flex-1 *:rounded-[calc(var(--radius-md)-2px)] *:border-0'
  const toggle =
    'h-full min-w-0 px-0 text-muted-foreground data-[pressed]:bg-primary data-[pressed]:text-primary-foreground data-[pressed]:hover:bg-primary/90'
  return (
    <div
      className='grid min-w-0 gap-1.5 p-2 [&_.lucide-chevron-down]:size-2.5!'
      data-testid='type-panel'
      aria-disabled={disabled}
    >
      <div className='grid min-w-0 grid-cols-[minmax(0,1fr)_2.5rem] gap-1.5'>
        <TypeField label={t('styles.kernel')}>
          <DropdownMenu>
            <DropdownMenuTrigger
              disabled={!paragraph}
              aria-label={t('styles.kernel')}
              className='flex h-6 w-full min-w-0 items-center justify-between gap-1 rounded-md border border-input bg-background pr-1.5 pl-1 text-[11px] outline-none hover:bg-muted focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-40'
            >
              <span className='flex min-w-0 items-center gap-1'>
                <span className='grid size-4 shrink-0 place-items-center rounded-xs bg-primary/10 text-primary'>
                  <Pilcrow className='size-2.5' />
                </span>
                <span className='truncate'>
                  {kernel ? `${t(`styles.kernels.${kernel}`)}${overridden ? '+' : ''}` : ''}
                </span>
              </span>
              <ChevronDown className='size-3 shrink-0 text-muted-foreground' />
            </DropdownMenuTrigger>
            <DropdownMenuContent align='start' className={`min-w-fit ${gutter}`}>
              {kernel && (
                <>
                  <DropdownMenuItem
                    className='text-[11px]'
                    disabled={!own(lettering?.style?.chars)}
                    onClick={updateToMatch}
                  >
                    <RefreshCw className='size-3 text-muted-foreground' />
                    {t('styles.updateToMatch', { name: t(`styles.kernels.${kernel}`) })}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className='text-[11px]'
                    disabled={!overridden}
                    onClick={() => apply({ chars: { family: null, weight: null, italic: null } })}
                  >
                    <RemoveFormatting className='size-3 text-muted-foreground' />
                    {t('styles.clearOverrides')}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                </>
              )}
              <ScrollArea viewportClassName='max-h-60'>
                <DropdownMenuRadioGroup
                  value={kernel ?? ''}
                  onValueChange={(next) =>
                    apply({
                      kernel: next as Kernel,
                      chars: { family: null, weight: null, italic: null },
                    })
                  }
                >
                  {KERNELS.map((value) => (
                    <DropdownMenuRadioItem key={value} value={value} className={item}>
                      {t(`styles.kernels.${value}`)}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </ScrollArea>
            </DropdownMenuContent>
          </DropdownMenu>
        </TypeField>
        <TypeField label={t('inspector.color')}>
          <ColorWell
            label={t('inspector.textColor')}
            size='sm'
            disabled={disabled}
            value={mixed.has('fill') ? '' : chars.fill ? toHex(chars.fill) : BLACK}
            onChange={(color) => color && applyChars({ fill: toRgba(color) })}
          />
        </TypeField>
      </div>

      <TypeField label={t('inspector.font')}>
        <FontPicker
          value={family}
          families={families}
          disabled={disabled}
          size='sm'
          onChange={(next) => applyChars({ family: next })}
        />
      </TypeField>

      <div className='grid min-w-0 grid-cols-[minmax(0,1fr)_4.25rem] gap-1.5'>
        <TypeField label={t('inspector.fontSize')}>
          <FontSizeField
            // A size typed but not applied belongs to the text it was typed for.
            key={current?.id ?? ''}
            disabled={disabled}
            value={size}
            autoFit={autoFit}
            canAutoFit={fitted}
            onChange={(next) => {
              applyChars({ size: next })
              // A typed size is the size the text draws at, as in Photoshop and Clip Studio Paint,
              // so a frame that shrinks or grows its text stops fitting it; a growing box keeps the
              // size.
              if (fitted) send(setFit, targets, 'none')
            }}
            onAutoFit={() => fitted && send(setFit, targets, 'best')}
          />
        </TypeField>
        <TypeField label={t('inspector.fontWeight')}>
          <Select
            disabled={disabled}
            value={mixed.has('weight') ? '' : String(nearestFontWeight(weights, weight))}
            onValueChange={(next) => next && applyChars({ weight: Number(next) })}
          >
            <SelectTrigger
              size='sm'
              aria-label={t('inspector.fontWeight')}
              className='w-full min-w-0'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {weights.map((value) => (
                <SelectItem key={value} value={String(value)}>
                  {value}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </TypeField>
      </div>

      <div className='grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] gap-1.5'>
        <TypeField label={t('inspector.fontStyles.bold')}>
          <div className={cell}>
            {(
              [
                [
                  shortcuts.bold,
                  Bold,
                  faux.bold ? t('inspector.fontStyles.fauxBold') : t('inspector.fontStyles.bold'),
                  bold,
                  toggleBold,
                ],
                [
                  shortcuts.italic,
                  Italic,
                  faux.italic
                    ? t('inspector.fontStyles.fauxItalic')
                    : t('inspector.fontStyles.italic'),
                  italic,
                  toggleItalic,
                ],
              ] as const
            ).map(([shortcut, Icon, label, pressed, onToggle]) => (
              <Tooltip key={shortcut}>
                <TooltipTrigger
                  render={
                    <Toggle
                      size='sm'
                      aria-label={label}
                      className={toggle}
                      disabled={disabled}
                      pressed={pressed}
                      onPressedChange={onToggle}
                    />
                  }
                >
                  <Icon className='size-3.5' />
                </TooltipTrigger>
                <TooltipContent>
                  {label}
                  <span className='ml-2 opacity-60'>{shortcutLabel(shortcut)}</span>
                </TooltipContent>
              </Tooltip>
            ))}
          </div>
        </TypeField>
        <TypeField label={t('inspector.alignment')}>
          <div role='group' aria-label={t('inspector.alignment')} className={cell}>
            {(
              [
                [
                  'start',
                  AlignLeft,
                  direction === 'vertical' ? t('inspector.alignTop') : t('inspector.alignLeft'),
                ],
                [
                  'center',
                  AlignCenter,
                  direction === 'vertical'
                    ? t('inspector.alignMiddle')
                    : t('inspector.alignCenter'),
                ],
                [
                  'end',
                  AlignRight,
                  direction === 'vertical' ? t('inspector.alignBottom') : t('inspector.alignRight'),
                ],
              ] as const
            ).map(([value, Icon, label]) => (
              <Tooltip key={value}>
                <TooltipTrigger
                  render={
                    <button
                      type='button'
                      aria-label={label}
                      aria-pressed={align === value}
                      data-active={align === value}
                      disabled={!paragraph}
                      className='grid place-items-center rounded-[4px] text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 data-[active=true]:bg-primary data-[active=true]:text-primary-foreground data-[active=true]:hover:bg-primary/90'
                      onClick={() => apply({ align: value })}
                    />
                  }
                >
                  <Icon className='size-3' />
                </TooltipTrigger>
                <TooltipContent>{label}</TooltipContent>
              </Tooltip>
            ))}
          </div>
        </TypeField>
      </div>

      <div className='grid min-w-0 grid-cols-[minmax(5.5rem,0.9fr)_minmax(0,1.1fr)] gap-1.5'>
        <TypeField label={t('inspector.textDirection')}>
          <Select
            disabled={!paragraph}
            value={direction}
            onValueChange={(next) => next && update({ direction: next })}
          >
            <SelectTrigger size='sm' aria-label={t('inspector.textDirection')} className='w-full'>
              <SelectValue>{t(`inspector.${direction}`)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='horizontal'>{t('inspector.horizontal')}</SelectItem>
              <SelectItem value='vertical'>{t('inspector.vertical')}</SelectItem>
            </SelectContent>
          </Select>
        </TypeField>
        <TypeField label={t('inspector.orientation')}>
          <div className={cell}>
            <SampleMenu
              label={t('inspector.orientation')}
              values={ORIENTATIONS}
              value={mixed.has('orientation') ? null : (chars.orientation ?? 'mixed')}
              unset='mixed'
              disabled={disabled || direction !== 'vertical'}
              name={(value) =>
                value === 'mixed' ? t('inspector.auto') : t(`inspector.orientations.${value}`)
              }
              sample={(value, compact) => <OrientationSample value={value} compact={compact} />}
              onPick={(orientation) => applyChars({ orientation })}
            />
            <RubyField typing={typing} />
            <SampleMenu
              label={t('inspector.emphasis')}
              values={EMPHASES}
              value={mixed.has('emphasis') ? null : (chars.emphasis ?? 'none')}
              unset='none'
              disabled={disabled}
              name={(value) => t(`inspector.emphasisMarks.${value}`)}
              sample={(value, compact) => <EmphasisSample value={value} compact={compact} />}
              onPick={(emphasis) => applyChars({ emphasis })}
            />
          </div>
        </TypeField>
      </div>

      <div className='grid min-w-0 grid-cols-[2.5rem_minmax(5.5rem,1fr)] items-end gap-1.5'>
        <TypeField label={t('inspector.border')}>
          <ColorWell
            label={t('inspector.borderColor')}
            size='sm'
            disabled={disabled}
            allowTransparent
            value={strokeEnabled && stroke ? toHex(stroke) : null}
            onChange={(color) =>
              applyChars(
                color === null
                  ? { stroke: null }
                  : {
                      stroke: toRgba(color),
                      stroke_width: strokeWidth > 0 ? strokeWidth : 1.5,
                    },
              )
            }
          />
        </TypeField>
        <TypeField label={t('inspector.borderWidth')}>
          <NumberField
            id={borderWidthId}
            name='border-width'
            className='min-w-0'
            disabled={disabled}
            value={strokeWidth > 0 ? strokeWidth : 1.5}
            min={0.5}
            max={32}
            step={0.5}
            onValueChange={(next) => {
              if (next === null || next < 0.5 || next > 32) return
              if (typing) {
                applyChars({ stroke_width: next, stroke: stroke ?? toRgba(WHITE) })
                return
              }
              // Each text keeps its own border colour, which differs between selected texts;
              // one with none takes white.
              apply((layer) => ({
                chars: bordered(layer)
                  ? { stroke_width: next }
                  : { stroke_width: next, stroke: toRgba(WHITE) },
              }))
            }}
          >
            <NumberFieldGroup>
              <NumberFieldDecrement aria-label={t('inspector.decreaseBorderWidth')}>
                <Minus />
              </NumberFieldDecrement>
              <NumberFieldInput aria-label={t('inspector.borderWidth')} />
              <NumberFieldIncrement aria-label={t('inspector.increaseBorderWidth')}>
                <Plus />
              </NumberFieldIncrement>
            </NumberFieldGroup>
          </NumberField>
        </TypeField>
      </div>
    </div>
  )
}

function TypeField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className='grid min-w-0 gap-0.5'>
      <span className='truncate text-[8px] font-medium tracking-[0.06em] text-muted-foreground uppercase'>
        {label}
      </span>
      {children}
    </div>
  )
}

/** A family the font list hasn't loaded, so the default still shows. */
function placeholderFamily(name: string): FontFamily {
  return {
    name,
    faces: [{ post_script_name: name, weight: 400, weight_range: null, italic: false }],
  }
}

const CHAR_KEYS: CharKey[] = [
  'family',
  'weight',
  'italic',
  'size',
  'fill',
  'stroke',
  'stroke_width',
  'orientation',
  'emphasis',
]

const ORIENTATIONS: Orientation[] = ['mixed', 'upright', 'sideways', 'tate_chu_yoko']
/** CSS's marks in its order, each filled and then open. */
const EMPHASES: Emphasis[] = [
  'none',
  'dot',
  'open_dot',
  'circle',
  'open_circle',
  'double_circle',
  'open_double_circle',
  'triangle',
  'open_triangle',
  'sesame',
  'open_sesame',
]

const item =
  'pr-2 data-checked:bg-accent data-checked:text-accent-foreground [&>[data-slot=dropdown-menu-radio-item-indicator]]:hidden'
const gutter =
  '[&_[data-slot=scroll-area][data-has-overflow-y]_[data-slot=scroll-area-content]]:pr-2.5'
const list = `min-w-fit [&_[data-slot=scroll-area-viewport]]:max-h-[min(20rem,var(--available-height))] ${gutter}`

function OrientationSample({ value, compact }: { value: Orientation; compact: boolean }) {
  const [lead, text, style] = {
    mixed: ['', 'あA', {}],
    upright: [
      '',
      'A\nB',
      {
        display: 'inline-block',
        writingMode: 'horizontal-tb',
        whiteSpace: 'pre',
        lineHeight: 0.85,
        textAlign: 'center',
      },
    ],
    sideways: ['', 'AB', { textOrientation: 'sideways' }],
    tate_chu_yoko: ['あ', '12', { textCombineUpright: 'all' }],
  }[value] as [string, string, CSSProperties]
  return (
    <span
      aria-hidden='true'
      className={cn(
        'leading-none [writing-mode:vertical-rl]',
        compact ? 'text-[8px]' : 'text-[9px]',
      )}
    >
      {lead}
      <span style={style}>{text}</span>
    </span>
  )
}

function EmphasisSample({ value, compact }: { value: Emphasis; compact: boolean }) {
  const shape = value.replace('open_', '').replace('_', '-')
  const mark =
    value === 'none' ? 'none' : `${value.startsWith('open_') ? 'open' : 'filled'} ${shape}`
  return (
    <span
      aria-hidden='true'
      style={{ textEmphasis: mark, textEmphasisPosition: 'over right' }}
      className={cn(
        'leading-none [writing-mode:vertical-rl]',
        compact ? 'text-[8px]' : 'text-[11px]',
      )}
    >
      字
    </span>
  )
}

function SampleMenu<T extends string>({
  label,
  values,
  value,
  unset,
  disabled,
  name,
  sample,
  onPick,
}: {
  label: string
  values: T[]
  value: T | null
  unset: T
  disabled?: boolean
  name: (value: T) => string
  sample: (value: T, compact: boolean) => ReactNode
  onPick: (value: T) => void
}) {
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              aria-label={label}
              disabled={disabled}
              data-active={value !== null && value !== unset}
              className='flex items-center justify-center gap-px text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-40 data-[active=true]:bg-primary data-[active=true]:text-primary-foreground data-[active=true]:hover:bg-primary/90'
            />
          }
        >
          {sample(value ?? unset, true)}
          <ChevronDown className='shrink-0' />
        </TooltipTrigger>
        <TooltipContent>
          {label}
          {value !== null && <span className='ml-2 opacity-60'>{name(value)}</span>}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align='start' className={list}>
        <DropdownMenuRadioGroup value={value ?? ''} onValueChange={(next) => onPick(next as T)}>
          {values.map((option) => (
            <DropdownMenuRadioItem key={option} value={option} className={cn(item, 'gap-2')}>
              <span className='grid w-4 shrink-0 items-center justify-items-start'>
                {sample(option, false)}
              </span>
              {name(option)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Whether some character of `layer`'s lettering has a border colour of its own. */
export function bordered(layer: Layer): boolean {
  const text = letteringOf(layer)
  const { chars, mixed } = sharedChars(text ? [text] : [])
  return mixed.includes('stroke') || (chars.stroke != null && chars.stroke[3] > 0)
}

/** What every character of `texts` shares, each span's marks over its text's style, and the values
 * they don't, which it leaves empty, as the canvas reports a typed selection's. */
function sharedChars(texts: Text[]): { chars: CharStyle; mixed: CharKey[] } {
  const styles: CharStyle[] = texts.flatMap((text) => {
    const base = text.style?.chars ?? {}
    const spans = text.content?.length ? text.content : [{ insert: '' }]
    return spans.map((span) => ({
      ...base,
      ...Object.fromEntries(
        Object.entries(span.attributes ?? {}).filter(([, value]) => value != null),
      ),
    }))
  })
  const [first, ...rest] = styles
  if (!first) return { chars: {}, mixed: [] }
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  const mixed = CHAR_KEYS.filter((key) => rest.some((style) => !same(style[key], first[key])))
  const chars: CharStyle = { ...first }
  for (const key of mixed) delete chars[key]
  return { chars, mixed }
}

/** Whether `family` has no bold face for text as upright or `italic` as it is, and no italic one:
 * a text takes a face of its slant first. */
function fauxStyles(family: FontFamily | undefined, italic: boolean) {
  if (!family) return { bold: false, italic: false }
  const styled = family.faces.filter((face) => face.italic === italic)
  return {
    bold: !(styled.length ? styled : family.faces).some((face) => heaviest(face) >= SEMIBOLD),
    italic: !family.faces.some((face) => face.italic),
  }
}

function nearestFontWeight(weights: number[], target: number): number {
  return weights.reduce(
    (nearest, weight) =>
      Math.abs(weight - target) < Math.abs(nearest - target) ? weight : nearest,
    weights[0] ?? target,
  )
}

function sameFont(left: string, right: string): boolean {
  const normalize = (value: string) =>
    value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
  return normalize(left) === normalize(right)
}

const fontSizePresets = [8, 9, 10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 64, 72, 96]
/** Photoshop's largest type size. */
const MAX_FONT_SIZE = 1296
/** The sizes the + and − buttons step through: the presets, then every 12 up to the field's
 * largest, so a size past the menu's last still grows. */
const fontSizeSteps = [
  ...fontSizePresets,
  ...Array.from({ length: (MAX_FONT_SIZE - 96) / 12 }, (_, index) => 108 + 12 * index),
]

function FontSizeField({
  value,
  autoFit,
  canAutoFit,
  disabled,
  onChange,
  onAutoFit,
}: {
  /** `null` when the characters don't share one. */
  value: number | null
  autoFit: boolean
  canAutoFit: boolean
  disabled: boolean
  onChange: (value: number) => void
  onAutoFit: () => void
}) {
  const { t } = useTranslation()
  const id = useId()
  const [draft, setDraft] = useState<number | null>(value)
  const pressed = useRef<number | null>(null)

  useEffect(() => {
    setDraft(autoFit ? null : value)
  }, [autoFit, value])

  // The stepper buttons walk the size steps instead of the fixed step, so their changes are
  // vetoed and the preset is tracked here until the press is released and committed once.
  const change: NonNullable<ComponentProps<typeof NumberField>['onValueChange']> = (
    next,
    details,
  ) => {
    if (details.reason !== 'increment-press' && details.reason !== 'decrement-press') {
      setDraft(next)
      return
    }
    details.cancel()
    const current = pressed.current ?? draft ?? value ?? 24
    const preset =
      details.reason === 'increment-press'
        ? fontSizeSteps.find((size) => size > current)
        : fontSizeSteps.findLast((size) => size < current)
    if (preset !== undefined) {
      pressed.current = preset
      setDraft(preset)
    }
  }

  const select = (choice: string) => {
    if (choice === 'auto') {
      setDraft(null)
      onAutoFit()
      return
    }
    const size = Number(choice)
    if (Number.isFinite(size) && size > 0 && size <= MAX_FONT_SIZE) {
      setDraft(size)
      onChange(size)
    }
  }

  const commit: NonNullable<ComponentProps<typeof NumberField>['onValueCommitted']> = (
    next,
    details,
  ) => {
    if (details.reason === 'increment-press' || details.reason === 'decrement-press') {
      const preset = pressed.current
      pressed.current = null
      if (preset !== null) onChange(preset)
      return
    }
    if (next !== null && next > 0 && next <= MAX_FONT_SIZE) {
      onChange(next)
    } else {
      setDraft(autoFit ? null : value)
    }
  }

  return (
    <NumberField
      id={id}
      name='font-size'
      className='min-w-0'
      disabled={disabled}
      value={draft}
      min={0.5}
      max={MAX_FONT_SIZE}
      step={0.5}
      onValueChange={change}
      onValueCommitted={commit}
    >
      <NumberFieldGroup>
        <NumberFieldDecrement aria-label={t('inspector.decreaseFontSize')}>
          <Minus />
        </NumberFieldDecrement>
        <NumberFieldInput
          data-testid='type-size'
          aria-label={t('inspector.fontSize')}
          placeholder={autoFit ? t('inspector.auto') : undefined}
          className='px-1.5 text-center text-ellipsis'
        />
        <NumberFieldIncrement aria-label={t('inspector.increaseFontSize')}>
          <Plus />
        </NumberFieldIncrement>
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={disabled}
            aria-label={t('inspector.chooseFontSize')}
            className='grid size-6 shrink-0 place-items-center border-l border-input text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground disabled:pointer-events-none disabled:opacity-40'
          >
            <ChevronDown className='size-3' />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align='end'
            className='w-28 min-w-28 border border-border/50 p-0.5 shadow-sm ring-0'
          >
            <DropdownMenuRadioGroup value={autoFit ? 'auto' : String(value)} onValueChange={select}>
              {canAutoFit && (
                <DropdownMenuRadioItem value='auto' className='min-h-6 py-0.5 text-[10px]'>
                  {t('inspector.auto')}
                </DropdownMenuRadioItem>
              )}
              {fontSizePresets.map((size) => (
                <DropdownMenuRadioItem
                  key={size}
                  value={String(size)}
                  className='min-h-6 py-0.5 text-[10px] tabular-nums'
                >
                  {size}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </NumberFieldGroup>
    </NumberField>
  )
}
