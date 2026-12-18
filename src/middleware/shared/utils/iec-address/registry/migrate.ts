/**
 * Migrate a legacy project's scattered producer addresses into the central
 * registry (see docs/iec-address-registry.md §7).
 *
 * The transform reuses the loosely-typed `PoolInputs` shapes the old
 * address pool already consumed — pins, VPP `io-mapping` entries, Modbus
 * `ioPoints`, EtherCAT `channelMappings` — so it stays decoupled from the
 * full project schema.
 *
 * Each channel is seeded with `pinned = its current legacy address`, so the
 * first `recalculate` reproduces exactly today's addresses (nothing moves on
 * open). The store then:
 *   1. adopts program variables onto the aliases at these legacy addresses,
 *   2. calls `unpinAllocatableChannels` to release movable seeds while
 *      retaining hardware pins and already assigned Modbus addresses, and
 *   3. recalculates (capability-scoped), after which allocatable producers
 *      compact and alias-bound variables follow their moved addresses.
 */

import { runsModbusMaster } from '../../target-capabilities/modbus-master'
import type { AddressProducerCapabilities } from '../../target-capabilities/types'
import type { PoolInputs } from '../address-pool'
import { formatAddress, parseAddress } from './address-space'
import { recalculate } from './registry'
import type {
  AddressClass,
  AddressConflict,
  AllocateOptions,
  IecAddressRegistry,
  RegistryChannel,
  RegistryConsumer,
} from './types'

const PIN_MAPPING_KIND = 'pin-mapping'

/**
 * The consumer kinds a target's capabilities keep active in allocation.
 *
 * One place, because two callers apply the rule and they must not drift: the
 * store's project-wide recalculation, which decides where producers land, and
 * the compile-time I/O image sizer, which decides how big the runtime's image
 * has to be. A kind active in one and not the other would size an image that
 * does not cover the addresses actually allocated.
 *
 * A target that omits a kind frees its space, and the still-active producers
 * compact into it on the next recalculation — that is the deliberate
 * target-switch behaviour, not an oversight. Note that an EMPTY result is a
 * meaningful answer ("this target supports no producers") and is NOT the same
 * as passing no `activeKinds` at all, which means "every kind"; an unresolved
 * board must therefore be answered with `ALL_ADDRESS_PRODUCERS_ACTIVE` rather
 * than with `EMPTY_CAPABILITIES`.
 */
export function activeKindsFor(caps: AddressProducerCapabilities): Set<string> {
  const kinds = new Set<string>()
  if (caps.pinMapping) kinds.add(PIN_MAPPING_KIND)
  if (caps.vppIo) kinds.add('vpp-io')
  if (runsModbusMaster(caps)) kinds.add('modbus-tcp-remote')
  if (caps.ethercat) kinds.add('ethercat')
  // CAN, CANopen and raw Serial are Runtime v4 native plugins. Their legacy
  // addresses are fixed and therefore do not depend on a target capability flag.
  kinds.add('can')
  kinds.add('canopen')
  kinds.add('serial')
  return kinds
}

/* Consumer-id builders. Exported so the store's address write-back keys the
 * registry the exact same way the migration created it (no drift). */
export const modbusConsumerId = (deviceName: string, groupId: string): string => `modbus:${deviceName}:${groupId}`
export const ethercatConsumerId = (deviceName: string, slaveName: string): string =>
  `ethercat:${deviceName}:${slaveName}`

/* Session alias-memory key builders. The key is the stable *semantic*
 * identity of a channel — it must be identical at the migration site and at
 * every alias-edit site so `restoreAliasesFromMemory` matches. Exported so
 * producers (e.g. the VPP layouts) record aliases under the same key. */
export const vppMemoryKey = (moduleId: string, slot: number, channelName: string): string =>
  `vpp:${moduleId}:${slot}:${channelName}`
export const modbusMemoryKey = (deviceName: string, groupId: string, pointId: string): string =>
  `modbus:${deviceName}:${groupId}:${pointId}`
export const ethercatMemoryKey = (deviceName: string, slaveName: string, channelId: string): string =>
  `ethercat:${deviceName}:${slaveName}:${channelId}`
/** Memory key for a channel that belongs to a module plugged into a modular
 *  coupler, carrying the module's slot id so the key stays stable across
 *  slave reorderings and across channelId reuse between coupler and module. */
export const ethercatModuleMemoryKey = (
  deviceName: string,
  slaveName: string,
  moduleId: string,
  channelId: string,
): string => `ethercat:${deviceName}:${slaveName}:${moduleId}:${channelId}`

/** Separator used to build a registry channel id that disambiguates a module
 *  channel from a coupler-level channel with the same PDO identifier. The
 *  `#` character never appears in a legitimate channel id, so splitting on it
 *  is a safe inverse at write-back time. */
export const MODULE_REGISTRY_CHANNEL_PREFIX = '#'
export const moduleRegistryChannelId = (moduleId: string, channelId: string): string =>
  `${moduleId}${MODULE_REGISTRY_CHANNEL_PREFIX}${channelId}`
export function parseModuleRegistryChannelId(
  registryChannelId: string,
): { moduleId: string; channelId: string } | null {
  const idx = registryChannelId.indexOf(MODULE_REGISTRY_CHANNEL_PREFIX)
  if (idx <= 0 || idx === registryChannelId.length - 1) return null
  return { moduleId: registryChannelId.slice(0, idx), channelId: registryChannelId.slice(idx + 1) }
}

/** Build a channel seeded (pinned) at a legacy address, or `null` when the
 *  address is not a parseable IEC location (nothing to migrate). */
function seedChannel(
  channelId: string,
  address: string | undefined,
  alias: string | undefined,
  memoryKey: string,
  userPinned = false,
): RegistryChannel | null {
  if (!address) return null
  const parsed = parseAddress(address)
  if (!parsed) return null
  const cls: AddressClass = parsed.cls
  const channel: RegistryChannel = { channelId, class: cls, pinned: address, memoryKey }
  if (userPinned) channel.userPinned = true
  if (alias && alias.length > 0) channel.alias = alias
  return channel
}

/**
 * Build the registry from legacy producer state. Consumers are emitted in a
 * stable order (pins → VPP slots → Modbus groups → EtherCAT slaves) matching
 * the historical reservation order. Addresses are reproduced exactly.
 */
export function migrateToRegistry(inputs: PoolInputs): IecAddressRegistry {
  const consumers: RegistryConsumer[] = []
  let order = 0

  // 1. Pin mapping — one consumer, one channel per pin (fixed hardware).
  const pinChannels: RegistryChannel[] = []
  for (const pin of inputs.pinMapping?.pins ?? []) {
    // Pins are fixed hardware — the address itself is the stable identity.
    const channel = seedChannel(pin.address, pin.address, pin.alias, `pin:${pin.address}`)
    if (channel) pinChannels.push(channel)
  }
  if (pinChannels.length > 0) {
    consumers.push({ id: PIN_MAPPING_KIND, kind: PIN_MAPPING_KIND, order: order++, channels: pinChannels })
  }

  // 2. VPP I/O — one consumer per slot; channels keyed by channel name.
  const bySlot = new Map<number, RegistryChannel[]>()
  for (const entry of inputs.vendorIoMapping?.entries ?? []) {
    const channel = seedChannel(
      entry.channelName,
      entry.iecAddress,
      entry.alias,
      vppMemoryKey(entry.moduleId ?? '', entry.slot, entry.channelName),
    )
    if (!channel) continue
    const list = bySlot.get(entry.slot)
    if (list) list.push(channel)
    else bySlot.set(entry.slot, [channel])
  }
  for (const slot of [...bySlot.keys()].sort((a, b) => a - b)) {
    consumers.push({
      id: `vpp-slot-${slot}`,
      kind: 'vpp-io',
      label: `Slot ${slot}`,
      order: order++,
      channels: bySlot.get(slot)!,
    })
  }

  // 3. Modbus TCP remote — one consumer per IO group.
  for (const device of inputs.remoteDevices ?? []) {
    const deviceName = device.deviceName || device.name || 'device'
    const groups = device.modbusTcpConfig?.ioGroups ?? []
    for (let g = 0; g < groups.length; g++) {
      const group = groups[g]
      const groupId = group.id ?? String(g)
      const channels: RegistryChannel[] = []
      for (const point of group.ioPoints ?? []) {
        const channel = seedChannel(
          point.id,
          point.iecLocation,
          point.alias,
          modbusMemoryKey(deviceName, groupId, point.id),
          true,
        )
        if (channel) channels.push(channel)
      }
      if (channels.length > 0) {
        consumers.push({
          id: modbusConsumerId(deviceName, groupId),
          kind: 'modbus-tcp-remote',
          label: `${deviceName} / ${groupId}`,
          order: order++,
          channels,
        })
      }
    }
  }

  // 4. EtherCAT: one consumer per slave, including its modules' channels. A module channel's
  // registry id is prefixed with the module id; the write-back path strips the prefix.
  for (const device of inputs.remoteDevices ?? []) {
    const deviceName = device.deviceName || device.name || 'device'
    for (const slave of device.ethercatConfig?.devices ?? []) {
      const slaveName = slave.name || 'slave'
      const channels: RegistryChannel[] = []
      for (const mapping of slave.channelMappings ?? []) {
        const channel = seedChannel(
          mapping.channelId,
          mapping.iecLocation,
          mapping.alias,
          ethercatMemoryKey(deviceName, slaveName, mapping.channelId),
        )
        if (channel) channels.push(channel)
      }
      for (const module of slave.modules ?? []) {
        const moduleId = module.id ?? `slot-${module.slot ?? 'unknown'}`
        for (const mapping of module.channelMappings ?? []) {
          const channel = seedChannel(
            moduleRegistryChannelId(moduleId, mapping.channelId),
            mapping.iecLocation,
            mapping.alias,
            ethercatModuleMemoryKey(deviceName, slaveName, moduleId, mapping.channelId),
          )
          if (channel) channels.push(channel)
        }
      }
      if (channels.length > 0) {
        consumers.push({
          id: ethercatConsumerId(deviceName, slaveName),
          kind: 'ethercat',
          label: `${deviceName} / ${slaveName}`,
          order: order++,
          channels,
        })
      }
    }
  }

  // 5. CAN, CANopen and raw Serial — Runtime v4 plugin addresses.
  for (const device of inputs.remoteDevices ?? []) {
    const deviceName = device.deviceName || device.name || 'device'

    if (device.protocol === 'can' && device.canConfig) {
      const canChannels: RegistryChannel[] = []
      const addCanAddress = (channelId: string, address: string | undefined): void => {
        const channel = seedChannel(channelId, address, undefined, `can:${deviceName}:${channelId}`, true)
        if (channel) canChannels.push(channel)
      }

      addCanAddress('port-status', device.canConfig.portStatusPlcAddress)
      addCanAddress('data-status', device.canConfig.dataStatusPlcAddress)
      for (const frame of device.canConfig.rxFrames ?? []) {
        for (let index = 0; index < (frame.mappings?.length ?? 0); index++) {
          const mapping = frame.mappings![index]
          addCanAddress(`rx-mapping:${frame.canId}:${index}`, mapping.plcAddress)
        }
      }
      for (const frame of device.canConfig.txFrames ?? []) {
        addCanAddress(`frame-enable:${frame.canId}`, frame.enablePlcAddress)
        for (let index = 0; index < (frame.mappings?.length ?? 0); index++) {
          const mapping = frame.mappings![index]
          addCanAddress(`tx-mapping:${frame.canId}:${index}`, mapping.plcAddress)
        }
      }
      if (canChannels.length > 0) {
        consumers.push({
          id: `can:${deviceName}`,
          kind: 'can',
          label: deviceName,
          order: order++,
          channels: canChannels,
        })
      }
    }

    if (device.protocol === 'canopen' && device.canopenConfig) {
      const buses = device.canopenConfig.buses ?? []
      for (let busIndex = 0; busIndex < buses.length; busIndex++) {
        const bus = buses[busIndex]
        if (bus.enabled === false) continue
        const channels: RegistryChannel[] = []
        const addCanopenAddress = (channelId: string, address: string | undefined): void => {
          const channel = seedChannel(
            channelId,
            address,
            undefined,
            `canopen:${deviceName}:${busIndex}:${channelId}`,
            true,
          )
          if (channel) channels.push(channel)
        }

        addCanopenAddress('bus-status', bus.busStatusPlcAddress)
        addCanopenAddress('master-status', bus.masterStatusPlcAddress)
        for (let slaveIndex = 0; slaveIndex < (bus.slaves?.length ?? 0); slaveIndex++) {
          const slave = bus.slaves![slaveIndex]
          if (slave.enabled === false) continue
          addCanopenAddress(`slave-status:${slaveIndex}`, slave.statusPlcAddress)
          for (const pdoKind of ['tpdo', 'rpdo'] as const) {
            const pdos = slave[pdoKind] ?? []
            for (let pdoIndex = 0; pdoIndex < pdos.length; pdoIndex++) {
              for (let mappingIndex = 0; mappingIndex < (pdos[pdoIndex].mapping?.length ?? 0); mappingIndex++) {
                const mapping = pdos[pdoIndex].mapping![mappingIndex]
                addCanopenAddress(
                  `slave:${slaveIndex}:${pdoKind}:${pdoIndex}:mapping:${mappingIndex}`,
                  mapping.plcAddress ?? mapping.binding?.iecAddress,
                )
              }
            }
          }
        }
        if (channels.length > 0) {
          const busName = bus.name || `bus-${busIndex}`
          consumers.push({
            id: `canopen:${deviceName}:${busIndex}`,
            kind: 'canopen',
            label: `${deviceName} / ${busName}`,
            order: order++,
            channels,
          })
        }
      }
    }

    if (device.protocol === 'serial' && device.serialConfig) {
      const serial = device.serialConfig
      const channels: RegistryChannel[] = []
      const addSerialRange = (channelId: string, address: string | undefined, capacity: number): void => {
        if (!address) return
        const parsed = parseAddress(address)
        if (!parsed) return
        for (let index = 0; index < Math.max(1, capacity); index++) {
          const channelAddress = formatAddress(parsed.cls, parsed.linear + index)
          const channel = seedChannel(
            `${channelId}:${index}`,
            channelAddress,
            undefined,
            `serial:${deviceName}:${channelId}:${index}`,
            true,
          )
          if (channel) channels.push(channel)
        }
      }

      if (!serial.dmx512Enabled) addSerialRange('rx', serial.rxAddress, serial.rxCapacity)
      addSerialRange('tx', serial.txAddress, serial.txCapacity)
      for (const [channelId, address] of [
        ...(!serial.dmx512Enabled
          ? ([
              ['rx-length', serial.rxLengthAddress],
              ['rx-sequence', serial.rxSequenceAddress],
            ] as const)
          : []),
        ['tx-length', serial.txLengthAddress],
        ['tx-trigger', serial.txTriggerAddress],
        ['tx-sequence', serial.txSequenceAddress],
        ['status', serial.statusAddress],
      ] as const) {
        const channel = seedChannel(channelId, address, undefined, `serial:${deviceName}:${channelId}`, true)
        if (channel) channels.push(channel)
      }
      if (channels.length > 0) {
        consumers.push({
          id: `serial:${deviceName}`,
          kind: 'serial',
          label: deviceName,
          order: order++,
          channels,
        })
      }
    }
  }

  // Reproduce the legacy addresses exactly (all channels are pinned).
  return recalculate({ consumers, assignments: {} }).registry
}

/**
 * Release the migration seeds so a subsequent `recalculate` can compact.
 *
 * By default every channel except hardware pins and user-pinned channels is
 * unpinned. Pass `onlyKinds` to unpin just those consumer kinds and keep
 * everything else pinned — used when reallocating a subset of producers
 * (e.g. only remote devices) while treating pins and VPP as fixed
 * constraints managed by their own allocators. Pure.
 */
export function unpinAllocatableChannels(
  registry: IecAddressRegistry,
  onlyKinds?: ReadonlySet<string>,
): IecAddressRegistry {
  const shouldUnpin = (kind: string): boolean => (onlyKinds ? onlyKinds.has(kind) : kind !== PIN_MAPPING_KIND)
  const consumers = registry.consumers.map((consumer) => {
    if (!shouldUnpin(consumer.kind)) return consumer
    return {
      ...consumer,
      channels: consumer.channels.map((channel) => {
        if (channel.pinned === undefined || channel.userPinned) return channel
        const { pinned: _pinned, ...rest } = channel
        return rest
      }),
    }
  })
  return { ...registry, consumers }
}

/**
 * Full project-wide recalculation from live producer state. This is the
 * single entry point the store's `recalculateIecAddresses` action drives:
 *
 *   1. derive the consumer structure + aliases from the current producers
 *      (`migrateToRegistry` — everything seeded at its present address),
 *   2. release the seeds on allocatable channels (`unpinAllocatableChannels`
 *      keeps hardware pins and assigned Modbus addresses fixed),
 *   3. re-allocate, capability-scoped, so freed slots are reclaimed and
 *      inactive-kind producers drop out.
 *
 * The result is the fresh target-scoped registry plus any
 * pinned-address conflicts. Aliases ride along on their channels, so the
 * caller's variable reconciliation makes program variables follow.
 */
export function recalculateFromLegacy(
  inputs: PoolInputs,
  options: AllocateOptions = {},
): { registry: IecAddressRegistry; conflicts: AddressConflict[] } {
  const seeded = migrateToRegistry(inputs)
  const unpinned = unpinAllocatableChannels(seeded)
  return recalculate(unpinned, options)
}
