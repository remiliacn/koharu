import { QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'

import { LayersPanel } from '@/components/editor/LayersPanel'
import { pageKey, queryClient } from '@/lib/queries'
import { useKoharuStore } from '@/lib/store'
import type { Layer, Page } from '@koharu/ipc/protocol'
import { TooltipProvider } from '@koharu/ui/components/tooltip'

const text = (id: string, name: string) =>
  ({
    id,
    name,
    kind: 'text',
    visible: true,
    locked: false,
    opacity: 1,
    frame: 'point',
    content: [],
  }) as unknown as Layer

const row = (name: string) => screen.getByRole('button', { name: `Edit ${name}` })
const open = (name: string) => row(name).getAttribute('aria-expanded') === 'true'

describe('opening a Layers row', () => {
  beforeEach(() => {
    const page = { id: 'page', layers: [text('a', 'A'), text('b', 'B')] }
    queryClient.setQueryData(pageKey, page as unknown as Page)
  })

  const show = () =>
    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <LayersPanel />
        </TooltipProvider>
      </QueryClientProvider>,
    )

  it('opens with a click, and with the selection, by default', async () => {
    const user = userEvent.setup()
    show()

    await user.click(row('A'))
    expect(open('A')).toBe(true)
    await user.click(row('A'))
    expect(open('A')).toBe(false)
    act(() => useKoharuStore.getState().selectLayers(['b']))
    expect(open('B')).toBe(true)
  })

  it('only selects with a click when a double-click opens', async () => {
    const user = userEvent.setup()
    useKoharuStore.setState({ layerOpening: 'double_click' })
    show()

    await user.click(row('A'))
    expect(useKoharuStore.getState().selectedLayers).toEqual(['a'])
    expect(open('A')).toBe(false)
    await user.dblClick(row('A'))
    expect(open('A')).toBe(true)

    // Selecting another, here or on the canvas, moves no row: what's open stays open.
    await user.click(row('B'))
    act(() => useKoharuStore.getState().selectLayers([]))
    expect([open('A'), open('B')]).toEqual([true, false])

    await user.dblClick(row('B'))
    expect([open('A'), open('B')]).toEqual([false, true])
    await user.dblClick(row('B'))
    expect(open('B')).toBe(false)

    await user.keyboard('{Control>}')
    await user.dblClick(row('A'))
    await user.keyboard('{/Control}')
    expect(open('A')).toBe(false)

    row('A').focus()
    await user.keyboard('{Enter}')
    expect(open('A')).toBe(true)
  })
})
