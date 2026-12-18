import type { PoolInputs } from '../../address-pool'
import { channelKey } from '../allocate'
import { migrateToRegistry, recalculateFromLegacy, unpinAllocatableChannels, vppMemoryKey } from '../migrate'
import { recalculate, restoreAliasesFromMemory } from '../registry'
import { buildAliasIndex } from '../resolve'

describe('migrateToRegistry', () => {
  it('reproduces legacy addresses exactly across all producers', () => {
    const inputs: PoolInputs = {
      pinMapping: { pins: [{ address: '%IX0.0', alias: 'button' }, { address: '%QX0.1' }] },
      vendorIoMapping: {
        entries: [
          { slot: 2, channelName: 'O1', iecAddress: '%QW3', alias: 'valve' },
          { slot: 1, channelName: 'I1', iecAddress: '%IW0' },
        ],
      },
      remoteDevices: [
        {
          name: 'plc1',
          modbusTcpConfig: {
            ioGroups: [{ id: 'g1', ioPoints: [{ id: 'p0', iecLocation: '%IW5', alias: 'temp' }] }],
          },
          ethercatConfig: {
            devices: [{ name: 's1', channelMappings: [{ channelId: 'c0', iecLocation: '%QW9' }] }],
          },
        },
      ],
    }

    const reg = migrateToRegistry(inputs)

    expect(reg.assignments[channelKey('pin-mapping', '%IX0.0')]).toBe('%IX0.0')
    expect(reg.assignments[channelKey('pin-mapping', '%QX0.1')]).toBe('%QX0.1')
    expect(reg.assignments[channelKey('vpp-slot-1', 'I1')]).toBe('%IW0')
    expect(reg.assignments[channelKey('vpp-slot-2', 'O1')]).toBe('%QW3')
    expect(reg.assignments[channelKey('modbus:plc1:g1', 'p0')]).toBe('%IW5')
    expect(reg.assignments[channelKey('ethercat:plc1:s1', 'c0')]).toBe('%QW9')

    // Aliases carried over and resolve to their legacy addresses.
    const aliases = buildAliasIndex(reg)
    expect(aliases.get('button')).toBe('%IX0.0')
    expect(aliases.get('valve')).toBe('%QW3')
    expect(aliases.get('temp')).toBe('%IW5')
  })

  it('skips unparseable / missing addresses and empty groups', () => {
    const inputs: PoolInputs = {
      pinMapping: { pins: [{ address: '' }, { address: 'NOPE' }, { address: '%IX0.0' }] },
      remoteDevices: [
        { name: 'd', modbusTcpConfig: { ioGroups: [{ id: 'empty', ioPoints: [] }] } },
        { deviceName: 'd2', ethercatConfig: { devices: [{ channelMappings: [] }] } },
      ],
    }
    const reg = migrateToRegistry(inputs)
    // Only the valid pin survives; empty modbus/ethercat produce no consumer.
    expect(reg.consumers).toHaveLength(1)
    expect(reg.consumers[0].id).toBe('pin-mapping')
  })

  it('handles a fully empty project', () => {
    expect(migrateToRegistry({}).consumers).toEqual([])
  })

  it('skips a bad VPP entry and producers with no channel list', () => {
    const inputs: PoolInputs = {
      vendorIoMapping: { entries: [{ slot: 1, channelName: 'bad', iecAddress: 'NOPE' }] },
      remoteDevices: [
        { name: 'd', modbusTcpConfig: { ioGroups: [{ id: 'g' }] } }, // ioPoints undefined
        { name: 'e', ethercatConfig: { devices: [{ name: 's' }] } }, // channelMappings undefined
      ],
    }
    expect(migrateToRegistry(inputs).consumers).toEqual([])
  })

  it('falls back to a group index when the group has no id', () => {
    const inputs: PoolInputs = {
      remoteDevices: [{ name: 'd', modbusTcpConfig: { ioGroups: [{ ioPoints: [{ id: 'p', iecLocation: '%IW0' }] }] } }],
    }
    const reg = migrateToRegistry(inputs)
    expect(reg.consumers[0].id).toBe('modbus:d:0')
  })

  it('groups multiple VPP channels under one slot consumer', () => {
    const inputs: PoolInputs = {
      vendorIoMapping: {
        entries: [
          { slot: 1, channelName: 'I1', iecAddress: '%IW0' },
          { slot: 1, channelName: 'I2', iecAddress: '%IW1' },
        ],
      },
    }
    const reg = migrateToRegistry(inputs)
    expect(reg.consumers).toHaveLength(1)
    expect(reg.consumers[0].channels.map((c) => c.channelId)).toEqual(['I1', 'I2'])
  })

  it('prefers deviceName, falls back to name then a generic label', () => {
    const inputs: PoolInputs = {
      remoteDevices: [
        {
          deviceName: 'byDeviceName',
          modbusTcpConfig: { ioGroups: [{ id: 'g', ioPoints: [{ id: 'p', iecLocation: '%IW0' }] }] },
        },
        { ethercatConfig: { devices: [{ name: 'sl', channelMappings: [{ channelId: 'c', iecLocation: '%QW0' }] }] } },
      ],
    }
    const reg = migrateToRegistry(inputs)
    expect(reg.consumers.some((c) => c.id === 'modbus:byDeviceName:g')).toBe(true)
    // No name/deviceName on the ethercat device → generic 'device'.
    expect(reg.consumers.some((c) => c.id === 'ethercat:device:sl')).toBe(true)
  })

  it('migrates CAN, CANopen and Serial remote-device addresses', () => {
    const inputs: PoolInputs = {
      remoteDevices: [
        {
          name: 'can0',
          protocol: 'can',
          canConfig: {
            portStatusPlcAddress: '%IB1000',
            rxFrames: [{ canId: '0x123', mappings: [{ byteOffset: 0, dataType: 'u16', plcAddress: '%IW1001' }] }],
            txFrames: [
              {
                canId: '0x124',
                enablePlcAddress: '%QX10.7',
                mappings: [{ byteOffset: 0, dataType: 'u32', plcAddress: '%QD300' }],
              },
            ],
          },
        },
        {
          name: 'canopen0',
          protocol: 'canopen',
          canopenConfig: {
            buses: [
              {
                name: 'can0',
                interface: 'can0',
                bitrate: 500000,
                busStatusPlcAddress: '%IB1002',
                slaves: [
                  {
                    name: 'drive',
                    nodeId: 1,
                    statusPlcAddress: '%IB1003',
                    rpdo: [
                      {
                        index: 0x2000,
                        mapping: [{ index: 0x2000, subIndex: 0, dataType: 'u16', plcAddress: '%IW1004' }],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        },
        {
          name: 'serial0',
          protocol: 'serial',
          serialConfig: {
            serialPort: '/dev/ttyUSB0',
            baudRate: 115200,
            dataBits: 8,
            stopBits: 1,
            parity: 'N',
            rxAddress: '%IB200',
            rxCapacity: 3,
            rxLengthAddress: '%IW0',
            rxSequenceAddress: '%IW1',
            txAddress: '%QB200',
            txCapacity: 2,
            txLengthAddress: '%QW0',
            txTriggerAddress: '%QX0.0',
            txSequenceAddress: '%IW2',
            statusAddress: '%IB64',
            idleGapMs: 20,
            txTimeoutMs: 100,
          },
        },
      ] as unknown as PoolInputs['remoteDevices'],
    }

    const reg = migrateToRegistry(inputs)

    expect(reg.consumers.map((consumer) => consumer.kind)).toEqual(expect.arrayContaining(['can', 'canopen', 'serial']))
    expect(reg.assignments[channelKey('can:can0', 'port-status')]).toBe('%IB1000')
    expect(reg.assignments[channelKey('canopen:canopen0:0', 'slave-status:0')]).toBe('%IB1003')
    expect(reg.assignments[channelKey('serial:serial0', 'rx:0')]).toBe('%IB200')
    expect(reg.assignments[channelKey('serial:serial0', 'rx:2')]).toBe('%IB202')
  })

  it('does not reserve RX mappings for a DMX512 serial port', () => {
    const inputs: PoolInputs = {
      remoteDevices: [
        {
          name: 'lights',
          protocol: 'serial',
          serialConfig: {
            dmx512Enabled: true,
            rxAddress: '%IB200',
            rxCapacity: 3,
            rxLengthAddress: '%IW0',
            rxSequenceAddress: '%IW1',
            txAddress: '%QB200',
            txCapacity: 2,
            txLengthAddress: '%QW0',
            txTriggerAddress: '%QX0.0',
            txSequenceAddress: '%IW2',
            statusAddress: '%IB64',
          },
        },
      ],
    }

    const reg = migrateToRegistry(inputs)

    expect(reg.assignments[channelKey('serial:lights', 'rx:0')]).toBeUndefined()
    expect(reg.assignments[channelKey('serial:lights', 'rx-length')]).toBeUndefined()
    expect(reg.assignments[channelKey('serial:lights', 'rx-sequence')]).toBeUndefined()
    expect(reg.assignments[channelKey('serial:lights', 'tx:0')]).toBe('%QB200')
  })

  it('skips unparseable modbus points and ethercat mappings', () => {
    const inputs: PoolInputs = {
      remoteDevices: [
        {
          name: 'd',
          modbusTcpConfig: {
            ioGroups: [
              {
                id: 'g',
                ioPoints: [
                  { id: 'bad', iecLocation: 'NOPE' },
                  { id: 'ok', iecLocation: '%IW0' },
                ],
              },
            ],
          },
          ethercatConfig: {
            devices: [{ name: 's', channelMappings: [{ channelId: 'bad', iecLocation: 'NOPE' }] }],
          },
        },
      ],
    }
    const reg = migrateToRegistry(inputs)
    const modbus = reg.consumers.find((c) => c.kind === 'modbus-tcp-remote')!
    expect(modbus.channels.map((c) => c.channelId)).toEqual(['ok'])
    // The ethercat slave had only an unparseable mapping → no consumer.
    expect(reg.consumers.some((c) => c.kind === 'ethercat')).toBe(false)
  })
})

describe('recalculateFromLegacy', () => {
  it('preserves assigned Modbus addresses and aliases after another group is removed', () => {
    // Two modbus groups; the first (%IW0/%IW1) has been removed, leaving the
    // survivor at %IW2/%IW3 in the legacy data — a gap.
    const inputs: PoolInputs = {
      remoteDevices: [
        {
          name: 'd',
          modbusTcpConfig: {
            ioGroups: [
              {
                id: 'g2',
                ioPoints: [
                  { id: 'p0', iecLocation: '%IW2', alias: 'temp' },
                  { id: 'p1', iecLocation: '%IW3' },
                ],
              },
            ],
          },
        },
      ],
    }
    const { registry } = recalculateFromLegacy(inputs)
    expect(registry.assignments[channelKey('modbus:d:g2', 'p0')]).toBe('%IW2')
    expect(registry.assignments[channelKey('modbus:d:g2', 'p1')]).toBe('%IW3')
    expect(buildAliasIndex(registry).get('temp')).toBe('%IW2')
  })

  it('keeps hardware pins and assigned Modbus addresses fixed', () => {
    const inputs: PoolInputs = {
      pinMapping: { pins: [{ address: '%IX0.2', alias: 'btn' }] },
      remoteDevices: [
        { name: 'd', modbusTcpConfig: { ioGroups: [{ id: 'g', ioPoints: [{ id: 'p', iecLocation: '%IX0.5' }] }] } },
      ],
    }
    const { registry } = recalculateFromLegacy(inputs)
    expect(registry.assignments[channelKey('pin-mapping', '%IX0.2')]).toBe('%IX0.2') // pinned stays
    expect(registry.assignments[channelKey('modbus:d:g', 'p')]).toBe('%IX0.5')
  })

  it('keeps explicitly selected Modbus addresses pinned during recompaction', () => {
    const inputs: PoolInputs = {
      remoteDevices: [
        {
          name: 'd',
          modbusTcpConfig: {
            ioGroups: [
              {
                id: 'fixed',
                localStartAddress: '%IW20',
                ioPoints: [
                  { id: 'p0', iecLocation: '%IW20' },
                  { id: 'p1', iecLocation: '%IW21' },
                ],
              },
              { id: 'automatic', ioPoints: [{ id: 'p2', iecLocation: '%IW22' }] },
            ],
          },
        },
      ],
    }

    const { registry } = recalculateFromLegacy(inputs)

    expect(registry.assignments[channelKey('modbus:d:fixed', 'p0')]).toBe('%IW20')
    expect(registry.assignments[channelKey('modbus:d:fixed', 'p1')]).toBe('%IW21')
    expect(registry.assignments[channelKey('modbus:d:automatic', 'p2')]).toBe('%IW22')
  })

  it('excludes inactive-kind producers under capability scoping', () => {
    const inputs: PoolInputs = {
      pinMapping: { pins: [{ address: '%QW0' }] },
      remoteDevices: [
        { name: 'd', modbusTcpConfig: { ioGroups: [{ id: 'g', ioPoints: [{ id: 'p', iecLocation: '%QW5' }] }] } },
      ],
    }
    // Target without pin mapping: pins drop out but Modbus keeps its address.
    const { registry } = recalculateFromLegacy(inputs, { activeKinds: new Set(['modbus-tcp-remote']) })
    expect(registry.assignments[channelKey('pin-mapping', '%QW0')]).toBeUndefined()
    expect(registry.assignments[channelKey('modbus:d:g', 'p')]).toBe('%QW5')
  })
})

describe('unpinAllocatableChannels', () => {
  it('keeps hardware pins and assigned Modbus channels pinned', () => {
    const inputs: PoolInputs = {
      pinMapping: { pins: [{ address: '%IX0.0' }] },
      remoteDevices: [
        { name: 'd', modbusTcpConfig: { ioGroups: [{ id: 'g', ioPoints: [{ id: 'p', iecLocation: '%IW0' }] }] } },
      ],
    }
    const unpinned = unpinAllocatableChannels(migrateToRegistry(inputs))

    const pins = unpinned.consumers.find((c) => c.kind === 'pin-mapping')!
    const modbus = unpinned.consumers.find((c) => c.kind === 'modbus-tcp-remote')!
    expect(pins.channels[0].pinned).toBe('%IX0.0') // hardware pin stays pinned
    expect(modbus.channels[0].pinned).toBe('%IW0')
  })

  it('unpins only the requested kinds, keeping others as fixed constraints', () => {
    const inputs: PoolInputs = {
      pinMapping: { pins: [{ address: '%QW0' }] },
      vendorIoMapping: { entries: [{ slot: 1, channelName: 'a', iecAddress: '%QW8' }] },
      remoteDevices: [
        { name: 'd', modbusTcpConfig: { ioGroups: [{ id: 'g', ioPoints: [{ id: 'p', iecLocation: '%QW5' }] }] } },
      ],
    }
    // Reallocate only VPP; pins and Modbus remain at their assigned addresses.
    const reg = recalculate(unpinAllocatableChannels(migrateToRegistry(inputs), new Set(['vpp-io']))).registry
    expect(reg.assignments[channelKey('pin-mapping', '%QW0')]).toBe('%QW0')
    expect(reg.assignments[channelKey('vpp-slot-1', 'a')]).toBe('%QW1')
    expect(reg.assignments[channelKey('modbus:d:g', 'p')]).toBe('%QW5')
  })

  it('leaves already-unpinned channels untouched', () => {
    const reg = {
      consumers: [
        {
          id: 'x',
          kind: 'vpp-io',
          order: 0,
          channels: [{ channelId: 'a', class: { direction: 'Q', size: 'W' } as const }],
        },
      ],
      assignments: {},
    }
    expect(unpinAllocatableChannels(reg)).toEqual(reg)
  })
})

describe('byte-addressed VPP entries', () => {
  it('keys alias memory by module, slot and channel and keeps byte addresses', () => {
    const reg = migrateToRegistry({
      vendorIoMapping: {
        entries: [
          { slot: 1, channelName: 'input_image_1', iecAddress: '%IB3', moduleId: 'ur20-2di-p-ts' },
          { slot: 1, channelName: 'timestamp_1', iecAddress: '%IW0', moduleId: 'ur20-2di-p-ts' },
        ],
      },
    })

    const channels = reg.consumers[0].channels
    expect(channels.map((channel) => channel.memoryKey)).toEqual([
      vppMemoryKey('ur20-2di-p-ts', 1, 'input_image_1'),
      vppMemoryKey('ur20-2di-p-ts', 1, 'timestamp_1'),
    ])
    expect(channels[0].class).toEqual({ direction: 'I', size: 'B' })
    expect(reg.assignments[channelKey('vpp-slot-1', 'input_image_1')]).toBe('%IB3')
  })

  it('restores a remembered alias only for the same module on the same slot', () => {
    const seeded = migrateToRegistry({
      vendorIoMapping: {
        entries: [
          { slot: 1, channelName: 'input_image_1', iecAddress: '%IB0', moduleId: 'ur20-2di-p-ts' },
          { slot: 2, channelName: 'input_image_1', iecAddress: '%IB1', moduleId: 'ur20-2di-p-ts' },
        ],
      },
    })
    const restored = restoreAliasesFromMemory(seeded, {
      [vppMemoryKey('ur20-4di-p', 1, 'input_image_1')]: 'start',
      [vppMemoryKey('ur20-2di-p-ts', 2, 'input_image_1')]: 'stop',
    })

    expect(restored.consumers.map((consumer) => consumer.channels[0].alias)).toEqual([undefined, 'stop'])
  })
})
