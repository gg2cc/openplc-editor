import { validateSerialConfigs } from '../../../../middleware/shared/utils/serial-config'
import type { PLCRemoteDevice } from '../../types/PLC/open-plc'

export function generateSerialConfig(remoteDevices: PLCRemoteDevice[] | undefined): string | null {
  const devices = remoteDevices?.filter((device) => device.protocol === 'serial') ?? []
  if (devices.length === 0) return null
  const configs = validateSerialConfigs(
    devices.map((device) => {
      if (!device.serialConfig) throw new Error(`Serial device "${device.name}" has no configuration`)
      return device.serialConfig
    }),
  )
  for (const device of remoteDevices ?? []) {
    const modbus = device.modbusTcpConfig
    if (
      device.protocol === 'modbus-tcp' &&
      modbus?.transport === 'rtu' &&
      configs.some((config) => config.serialPort === modbus.serialPort?.trim())
    ) {
      throw new Error(`Serial port ${modbus.serialPort} is also used by Modbus RTU device "${device.name}"`)
    }
  }
  return JSON.stringify(
    {
      ports: configs.map((c) => ({
        serial_port: c.serialPort,
        baud_rate: c.baudRate,
        data_bits: c.dataBits,
        stop_bits: c.stopBits,
        parity: c.parity,
        ...(c.dmx512Enabled
          ? {}
          : {
              rx_address: c.rxAddress,
              rx_capacity: c.rxCapacity,
              rx_length_address: c.rxLengthAddress,
              rx_sequence_address: c.rxSequenceAddress,
            }),
        tx_address: c.txAddress,
        tx_capacity: c.txCapacity,
        tx_length_address: c.txLengthAddress,
        tx_trigger_address: c.txTriggerAddress,
        tx_sequence_address: c.txSequenceAddress,
        ...(c.dmx512Enabled ? { dmx512_enabled: true } : {}),
        status_address: c.statusAddress,
        ...(c.dmx512Enabled ? {} : { idle_gap_ms: c.idleGapMs }),
        tx_timeout_ms: c.txTimeoutMs,
      })),
    },
    null,
    2,
  )
}
