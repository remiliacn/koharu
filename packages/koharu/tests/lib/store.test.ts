import { afterEach, describe, expect, it } from 'vitest'

import { receiveDownload, useKoharuStore } from '@/lib/store'

describe('editor state', () => {
  it('retains failed downloads until they are dismissed', () => {
    useKoharuStore.setState({ downloads: {} })
    receiveDownload({
      state: { Failed: 'network unavailable' },
      id: 9,
      name: 'weights.bin',
      completed: 0,
      total: 0,
    })
    expect(useKoharuStore.getState().downloads[9]).toMatchObject({
      state: { Failed: 'network unavailable' },
      name: 'weights.bin',
    })

    useKoharuStore.getState().dismissDownload(9)
    expect(useKoharuStore.getState().downloads[9]).toBeUndefined()
  })

  it('defaults paint brush color to pure white (#FFFFFF)', () => {
    expect(useKoharuStore.getState().brush.color).toBe('#FFFFFF')
  })
})

afterEach(() => {
  localStorage.clear()
})

const restored = async (saved: unknown) => {
  localStorage.setItem('koharu-shortcuts', JSON.stringify({ state: saved, version: 0 }))
  await useKoharuStore.persist.rehydrate()
  return useKoharuStore.getState().processingStages
}

describe('the stages a run does', () => {
  it('outlive a restart, in the pipeline order, without stages that are gone', async () => {
    expect(await restored({ processingStages: ['inpaint', 'gone', 'translate'] })).toEqual([
      'translate',
      'inpaint',
    ])
  })

  it('keep their default when none that exist were saved', async () => {
    const before = useKoharuStore.getState().processingStages
    expect(await restored({ processingStages: ['gone'] })).toEqual(before)
    expect(await restored({})).toEqual(before)
  })
})

describe('what opens a Layers row', () => {
  it('outlives a restart, and stays the click for a value it cannot be', async () => {
    useKoharuStore.setState({ layerOpening: 'click' })
    await restored({ layerOpening: 'hover' })
    expect(useKoharuStore.getState().layerOpening).toBe('click')

    await restored({ layerOpening: 'double_click' })
    expect(useKoharuStore.getState().layerOpening).toBe('double_click')
  })
})

describe('the tool and the processing scope', () => {
  it('come back as chosen, the eraser with the masks it edits, and as default when unknown', async () => {
    await restored({ tool: 'eraser', processingScope: 'project' })
    expect(useKoharuStore.getState()).toMatchObject({
      tool: 'eraser',
      masksShown: true,
      eraserShowedMasks: true,
      processingScope: 'project',
    })

    useKoharuStore.setState({
      tool: 'select',
      masksShown: false,
      processingScope: 'selected-pages',
    })
    await restored({ tool: 'gone', processingScope: 'everything', brush: { diameter: 0 } })
    expect(useKoharuStore.getState()).toMatchObject({
      tool: 'select',
      masksShown: false,
      processingScope: 'selected-pages',
      brush: { diameter: 48, color: '#FFFFFF' },
    })
  })
})
