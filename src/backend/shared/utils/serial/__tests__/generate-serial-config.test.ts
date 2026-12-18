import { defaultSerialConfig, DMX512_SERIAL_PARAMETERS } from '../../../../../middleware/shared/utils/serial-config'
import { RUNTIME_V4_S7_PROFILE } from '../../../../../middleware/shared/utils/target-capabilities'
import type { PLCRemoteDevice } from '../../../types/PLC/open-plc'
import { PLCRemoteDeviceSchema } from '../../../types/PLC/open-plc'
import { generateRuntimeConfs } from '../../../compile/steps/generate-confs'
import { composeRuntimeV4Bundle } from '../../../../../middleware/shared/utils/library/compose-runtime-v4-bundle'
import { generateSerialConfig } from '../generate-serial-config'

const device = (index = 0): PLCRemoteDevice => ({
  name: `serial${index}`,
  protocol: 'serial',
  serialConfig: defaultSerialConfig(index),
})

it('persists the serial device and emits the actual runtime upload config', () => {
  const source = device()
  const saved = PLCRemoteDeviceSchema.parse(JSON.parse(JSON.stringify(source)))
  expect(saved.serialConfig).toEqual(source.serialConfig)
  const confs = generateRuntimeConfs({
    servers: [],
    remoteDevices: [saved],
    instances: [],
    debugMapContent: '{}',
    log: jest.fn(),
    runtimeVersion: null,
    s7Profile: RUNTIME_V4_S7_PROFILE,
  })
  const files = composeRuntimeV4Bundle({
    programSt: '',
    md5: '',
    strucppFiles: {},
    cBlocks: { header: '', code: null },
    strucppRuntimeHeaders: {},
    confs: { ...confs, ethercat: confs.ethercat ?? '' },
  })
  expect(JSON.parse(files['conf/serial.json'])).toEqual({
    ports: [
      {
        serial_port: '/dev/ttyS3',
        baud_rate: 115200,
        data_bits: 8,
        stop_bits: 1,
        parity: 'N',
        rx_address: '%IB0',
        rx_capacity: 64,
        rx_length_address: '%IW0',
        rx_sequence_address: '%IW1',
        tx_address: '%QB0',
        tx_capacity: 64,
        tx_length_address: '%QW0',
        tx_trigger_address: '%QX0.0',
        tx_sequence_address: '%IW2',
        status_address: '%IB64',
        idle_gap_ms: 20,
        tx_timeout_ms: 1000,
      },
    ],
  })
})

it('omits serial config for projects without serial devices', () => {
  expect(generateSerialConfig(undefined)).toBeNull()
  expect(generateSerialConfig([{ name: 'modbus', protocol: 'modbus-tcp' }])).toBeNull()
})

it('normalizes addresses and supports multiple independent ports and serial parameters', () => {
  const first = device()
  const second = device(1)
  if (!first.serialConfig || !second.serialConfig) throw new Error('Missing test configs')
  first.serialConfig.rxAddress = ' %ib0 '
  second.serialConfig.parity = 'E'
  second.serialConfig.stopBits = 2
  const output = JSON.parse(generateSerialConfig([first, second])!)
  expect(output.ports[0].rx_address).toBe('%IB0')
  expect(output.ports[1]).toMatchObject({
    parity: 'E',
    stop_bits: 2,
    rx_address: '%IB128',
  })
})

it('only emits the DMX512 runtime flag when it is enabled for the TX mapping', () => {
  const source = device()
  expect(JSON.parse(generateSerialConfig([source])!).ports[0]).not.toHaveProperty('dmx512_enabled')
  if (!source.serialConfig) throw new Error('Missing test config')
  source.serialConfig = { ...source.serialConfig, ...DMX512_SERIAL_PARAMETERS, dmx512Enabled: true }
  expect(JSON.parse(generateSerialConfig([source])!).ports[0]).toMatchObject({
    baud_rate: 250000,
    data_bits: 8,
    stop_bits: 2,
    parity: 'N',
    dmx512_enabled: true,
  })
  const output = JSON.parse(generateSerialConfig([source])!).ports[0]
  expect(output).not.toHaveProperty('rx_address')
  expect(output).not.toHaveProperty('rx_capacity')
  expect(output).not.toHaveProperty('rx_length_address')
  expect(output).not.toHaveProperty('rx_sequence_address')
  expect(output).not.toHaveProperty('idle_gap_ms')
})

it('rejects DMX512 with non-standard serial parameters', () => {
  const source = device()
  if (!source.serialConfig) throw new Error('Missing test config')
  source.serialConfig = { ...source.serialConfig, ...DMX512_SERIAL_PARAMETERS, dmx512Enabled: true, stopBits: 1 }
  expect(() => generateSerialConfig([source])).toThrow('DMX512 requires stopBits=2')
})

it.each([
  { rxAddress: '%IB1000' },
  { txAddress: '%QB1000' },
  { statusAddress: '%IB1024' },
  { rxSequenceAddress: '%IW0' },
  { statusAddress: '%IB1' },
  { txTriggerAddress: '%QX0.8' },
  { baudRate: 12345 },
  { rxCapacity: 0 },
  { serialPort: ' ' },
])('rejects invalid configuration %j instead of silently generating a broken plugin', (changes) => {
  const source = device()
  source.serialConfig = { ...defaultSerialConfig(), ...changes }
  expect(() => generateSerialConfig([source])).toThrow()
})

it.each(['rs232', 'rs485'])('loads older %s projects but removes mode and manual direction options', (mode) => {
  const previousConfig = { ...defaultSerialConfig(), serialPort: '/dev/ttyUSB0', baudRate: 9600 }
  const saved = PLCRemoteDeviceSchema.parse({
    ...device(),
    serialConfig: { ...previousConfig, mode, rtsControl: false, rtsActiveHigh: false },
  })
  expect(saved.serialConfig).toEqual(previousConfig)
  expect(saved.serialConfig).not.toHaveProperty('rtsControl')
  expect(saved.serialConfig).not.toHaveProperty('rtsActiveHigh')
  expect(JSON.parse(generateSerialConfig([saved])!).ports[0]).not.toHaveProperty('mode')
  expect(JSON.parse(generateSerialConfig([saved])!).ports[0]).toMatchObject({
    serial_port: '/dev/ttyUSB0',
    baud_rate: 9600,
  })
  const legacyDevice = {
    ...device(),
    serialConfig: { ...defaultSerialConfig(), mode },
  }
  expect(JSON.parse(generateSerialConfig([legacyDevice])!).ports[0]).not.toHaveProperty('mode')
  expect(generateSerialConfig([saved])).not.toContain('rts_')
})

it('loads serial projects created before the DMX512 option with the option disabled', () => {
  const source = device()
  if (!source.serialConfig) throw new Error('Missing test config')
  const { dmx512Enabled: _dmx512Enabled, ...legacyConfig } = source.serialConfig
  const saved = PLCRemoteDeviceSchema.parse({ ...source, serialConfig: legacyConfig })
  expect(saved.serialConfig?.dmx512Enabled).toBe(false)
  expect(JSON.parse(generateSerialConfig([saved])!).ports[0]).not.toHaveProperty('dmx512_enabled')
})

it('rejects duplicate ports, overlapping byte ranges and missing configuration', () => {
  expect(() => generateSerialConfig([device(), device()])).toThrow('used more than once')
  const second = device(1)
  second.serialConfig = { ...defaultSerialConfig(1), rxAddress: '%IB32' }
  expect(() => generateSerialConfig([device(), second])).toThrow('used more than once')
  expect(() => generateSerialConfig([{ name: 'empty', protocol: 'serial' }])).toThrow('no configuration')
})

it('rejects sharing a serial port with a Modbus RTU master device', () => {
  expect(() =>
    generateSerialConfig([
      device(),
      {
        name: 'rtu',
        protocol: 'modbus-tcp',
        modbusTcpConfig: { transport: 'rtu', serialPort: '/dev/ttyS3', timeout: 1000, ioGroups: [] },
      },
    ]),
  ).toThrow('also used by Modbus RTU')
})
