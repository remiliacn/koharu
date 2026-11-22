import { describe, expect, it, vi } from 'vitest'

import { bordered } from '@/components/editor/TypePanel'
import { deleteSelection, setStyle } from '@/lib/scene'
import { useKoharuStore } from '@/lib/store'
import { commands, type Layer } from '@koharu/ipc/protocol'

/** A block whose translation's characters have `stroke`, or one span marked with it. */
function block(id: string, stroke: number[] | null, marked = false): Layer {
  const chars = stroke && !marked ? { stroke } : {}
  const content = marked ? [{ insert: 'a' }, { insert: 'b', attributes: { stroke } }] : []
  return {
    id,
    kind: 'block',
    visible: true,
    locked: false,
    children: [],
    source: {},
    translation: { content, style: { chars } },
  } as unknown as Layer
}

describe('border width on several texts', () => {
  it('keeps each text its own border colour and gives one with none white', async () => {
    const red = block('red', [1, 0, 0, 1])
    const none = block('none', null)
    const spanned = block('spanned', [0, 0, 1, 1], true)
    expect([red, none, spanned].map(bordered)).toEqual([true, false, true])

    const edit = vi.spyOn(commands, 'edit').mockResolvedValue({} as never)
    await setStyle([red, none], (layer) => ({
      chars: bordered(layer) ? { stroke_width: 4 } : { stroke_width: 4, stroke: [1, 1, 1, 1] },
    }))
    expect(edit).toHaveBeenCalledOnce()
    expect(edit.mock.calls[0]?.[0].ops).toEqual([
      {
        op: 'update_layer',
        layer: 'red',
        patch: { translation: { style: { chars: { stroke_width: 4 } } } },
      },
      {
        op: 'update_layer',
        layer: 'none',
        patch: { translation: { style: { chars: { stroke_width: 4, stroke: [1, 1, 1, 1] } } } },
      },
    ])
  })
})

/** A layer of `kind` with `children`. */
function layer(id: string, kind: string, children: Layer[] = [], locked = false): Layer {
  return { id, kind, visible: true, locked, children } as unknown as Layer
}

describe('deleting the selection', () => {
  it('deletes what can go and skips locked, stale, and nested layers', async () => {
    const layers = [
      layer('panel', 'panel', [layer('inside', 'raster')]),
      layer('holder', 'panel', [layer('pinned', 'raster', [], true)]),
      layer('free', 'raster'),
      layer('locked', 'raster', [], true),
    ]
    const edit = vi.spyOn(commands, 'edit').mockResolvedValue({} as never)
    const selected = ['inside', 'panel', 'holder', 'gone', 'free', 'locked']
    useKoharuStore.setState({ selectedLayers: selected })
    await deleteSelection(selected, layers)
    expect(edit).toHaveBeenCalledOnce()
    expect(edit.mock.calls[0]?.[0].ops).toEqual([
      { op: 'remove_layer', layer: 'panel' },
      { op: 'remove_layer', layer: 'free' },
    ])
    // What's gone leaves the selection, so a Ctrl-click doesn't add to it.
    expect(useKoharuStore.getState().selectedLayers).toEqual(['holder', 'locked'])
  })
})
