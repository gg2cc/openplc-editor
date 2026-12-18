import { z } from 'zod'

import type { SerialConfig } from '../ports/types'

export const SERIAL_BAUD_RATES = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200, 230400, 250000] as const

export const DMX512_SERIAL_PARAMETERS = {
  baudRate: 250000,
  dataBits: 8,
  stopBits: 2,
  parity: 'N',
} as const

const SerialConfigObjectSchema = z.object({
  serialPort: z.string().trim().min(1).max(255),
  baudRate: z.number().refine((value) => SERIAL_BAUD_RATES.some((baud) => baud === value), 'Unsupported baud rate'),
  dataBits: z.union([z.literal(7), z.literal(8)]),
  stopBits: z.union([z.literal(1), z.literal(2)]),
  parity: z.enum(['N', 'E', 'O']),
  rxAddress: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^%IB\d+$/),
  rxCapacity: z.number().int().min(1).max(1024),
  rxLengthAddress: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^%IW\d+$/),
  rxSequenceAddress: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^%IW\d+$/),
  txAddress: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^%QB\d+$/),
  txCapacity: z.number().int().min(1).max(1024),
  txLengthAddress: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^%QW\d+$/),
  txTriggerAddress: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^%QX\d+\.[0-7]$/),
  txSequenceAddress: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^%IW\d+$/),
  dmx512Enabled: z.boolean().optional().default(false),
  statusAddress: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^%IB\d+$/),
  idleGapMs: z.number().int().min(1).max(1000),
  txTimeoutMs: z.number().int().min(10).max(60000),
})

export const SerialConfigSchema = SerialConfigObjectSchema.superRefine((config, context) => {
  if (!config.dmx512Enabled) return
  for (const [field, expected] of Object.entries(DMX512_SERIAL_PARAMETERS)) {
    if (config[field as keyof typeof DMX512_SERIAL_PARAMETERS] !== expected) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: [field],
        message: `DMX512 requires ${field}=${expected}`,
      })
    }
  }
})

export function validateSerialConfigs(configs: SerialConfig[]): SerialConfig[] {
  if (configs.length > 8) throw new Error('Serial supports at most 8 ports')
  const devices = new Set<string>()
  const addresses = new Set<string>()
  const claim = (prefix: string, index: number) => {
    const key = `${prefix}${index}`
    if (!Number.isSafeInteger(index) || index < 0 || index >= 1024) {
      throw new Error(`Serial address ${key} is outside the runtime buffer (0..1023)`)
    }
    if (addresses.has(key)) throw new Error(`Serial address ${key} is used more than once`)
    addresses.add(key)
  }
  return configs.map((input) => {
    const config = SerialConfigSchema.parse(input)
    if (devices.has(config.serialPort)) throw new Error(`Serial port ${config.serialPort} is used more than once`)
    devices.add(config.serialPort)
    for (const [address, length] of [
      ...(config.dmx512Enabled ? [] : [[config.rxAddress, config.rxCapacity] as const]),
      [config.txAddress, config.txCapacity],
      [config.statusAddress, 1],
    ] as const) {
      const start = Number(address.slice(3))
      for (let i = 0; i < length; i++) claim(address.slice(0, 3), start + i)
    }
    for (const address of [
      ...(config.dmx512Enabled ? [] : [config.rxLengthAddress, config.rxSequenceAddress]),
      config.txSequenceAddress,
      config.txLengthAddress,
    ]) {
      claim(address.slice(0, 3), Number(address.slice(3)))
    }
    const [index, bit] = config.txTriggerAddress.slice(3).split('.')
    claim(`%QX.${bit}:`, Number(index))
    return config
  })
}

export function defaultSerialConfig(index = 0): SerialConfig {
  const base = index * 128
  return {
    serialPort: index === 0 ? '/dev/ttyS3' : `/dev/ttyUSB${index}`,
    baudRate: 115200,
    dataBits: 8,
    stopBits: 1,
    parity: 'N',
    rxAddress: `%IB${base}`,
    rxCapacity: 64,
    rxLengthAddress: `%IW${index * 3}`,
    rxSequenceAddress: `%IW${index * 3 + 1}`,
    txAddress: `%QB${base}`,
    txCapacity: 64,
    txLengthAddress: `%QW${index}`,
    txTriggerAddress: `%QX${index}.0`,
    txSequenceAddress: `%IW${index * 3 + 2}`,
    dmx512Enabled: false,
    statusAddress: `%IB${base + 64}`,
    idleGapMs: 20,
    txTimeoutMs: 1000,
  }
}
