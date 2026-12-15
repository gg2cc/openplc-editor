import { createStore } from 'zustand/vanilla'

import type { BoardInfo, ModbusIOGroup, PLCRemoteDevice, PLCVariable } from '../../../middleware/shared/ports/types'
import { createConsoleSlice } from '../slices/console'
import { createDeviceSlice } from '../slices/device'
import { createEditorSlice } from '../slices/editor'
import { createLibrarySlice } from '../slices/library'
import { createFileSlice } from '../slices/file'
import { createWorkspaceSlice } from '../slices/workspace'
import { createProjectSlice } from '../slices/project/slice'
import type { ProjectSliceRoot } from '../slices/project/types'

const makeStore = () =>
  createStore<ProjectSliceRoot>()((...a) => ({
    ...createProjectSlice(...a),
    ...createDeviceSlice(...a),
    ...createConsoleSlice(...a),
    ...createEditorSlice(...a),
    ...createLibrarySlice(...a),
    ...createFileSlice(...a),
    ...createWorkspaceSlice(...a),
  }))

const RUNTIME_V4: BoardInfo = {
  compiler: 'openplc-compiler',
  core: 'rt-v4',
  preview: '',
  specs: {},
  capabilities: {
    pinMapping: false,
    vppIo: true,
    modbusTcpMaster: true,
    ethercat: true,
    modbusTcpServer: true,
    opcuaServer: true,
    s7Server: true,
    debuggerTransports: ['websocket'],
    pythonFunctionBlocks: true,
    arduinoApiCompletions: false,
    hasRuntimeStats: true,
    isInProcessSimulator: false,
    directUsbUpload: false,
  },
}

const device = (name: string): PLCRemoteDevice => ({
  name,
  protocol: 'modbus-tcp',
  modbusTcpConfig: { host: '127.0.0.1', port: 502, slaveId: 1, timeout: 1000, ioGroups: [] },
})
const group = (id: string, length: number): ModbusIOGroup => ({
  id,
  name: `g-${id}`,
  functionCode: '3',
  cycleTime: 100,
  offset: '0',
  length,
  errorHandling: 'keep-last-value',
  ioPoints: [],
})
const intVar = (name: string, location: string): PLCVariable => ({
  name,
  class: 'local',
  type: { definition: 'base-type', value: 'INT' },
  location,
  documentation: '',
})

const addDevice = (s: ReturnType<typeof makeStore>, d: PLCRemoteDevice) => {
  const cur = s.getState().project
  s.setState({ project: { ...cur, data: { ...cur.data, remoteDevices: [...(cur.data.remoteDevices ?? []), d] } } })
}
const setPous = (s: ReturnType<typeof makeStore>, pous: unknown[]) => {
  const cur = s.getState().project
  s.setState({ project: { ...cur, data: { ...cur.data, pous: pous as never } } })
}
const locOf = (s: ReturnType<typeof makeStore>, name: string) =>
  (
    s.getState().projectActions.getCompileReadyProjectData() as never as {
      pous: { interface: { variables: PLCVariable[] } }[]
    }
  ).pous[0].interface.variables.find((v) => v.name === name)?.location

describe('assigned Modbus addresses', () => {
  it('keeps alias and literal bindings aligned when another producer is added', () => {
    const s = makeStore()
    s.getState().deviceActions.setAvailableOptions({
      availableBoards: new Map<string, BoardInfo>([['OpenPLC Runtime v4', RUNTIME_V4]]),
    })
    s.getState().deviceActions.setDeviceBoard('OpenPLC Runtime v4')

    addDevice(s, device('DevB'))
    s.getState().projectActions.addIOGroup('DevB', group('gb', 2))
    const pb = s.getState().project.data.remoteDevices![0].modbusTcpConfig!.ioGroups[0].ioPoints![0].id
    s.getState().projectActions.updateIOPointAlias('DevB', 'gb', pb, 'signalB')

    const before = s.getState().project.data.remoteDevices![0].modbusTcpConfig!.ioGroups[0].ioPoints![0].iecLocation
    setPous(s, [
      {
        name: 'main',
        pouType: 'program',
        interface: { variables: [intVar('byAlias', 'signalB'), intVar('byLiteral', before)] },
        body: { language: 'st', value: '' },
        documentation: '',
      },
    ])

    expect(locOf(s, 'byAlias')).toBe(before)
    expect(locOf(s, 'byLiteral')).toBe(before)

    s.getState().deviceActions.setVendorScreenData('io-mapping', {
      entries: [
        { slot: 0, moduleId: 'mod', channelName: 'ch0', iecAddress: '%IW0', alias: '' },
        { slot: 0, moduleId: 'mod', channelName: 'ch1', iecAddress: '%IW1', alias: '' },
      ],
    })
    s.getState().projectActions.recalculateIecAddresses()

    const after = s.getState().project.data.remoteDevices!.find((d) => d.name === 'DevB')!.modbusTcpConfig!.ioGroups[0]
      .ioPoints![0].iecLocation
    expect(after).toBe(before)
    expect(locOf(s, 'byAlias')).toBe(before)
    expect(locOf(s, 'byLiteral')).toBe(before)
    const data = s.getState().deviceDefinitions.configuration.vendorScreenData?.['io-mapping'] as {
      entries: { iecAddress: string }[]
    }
    expect(data.entries.map((entry) => entry.iecAddress)).toEqual(['%IW2', '%IW3'])
  })
})
