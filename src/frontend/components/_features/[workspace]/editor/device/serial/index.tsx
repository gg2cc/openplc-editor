import { useRef, useState } from 'react'
import { ZodError } from 'zod'

import type { PLCRemoteDevice, SerialConfig } from '../../../../../../../middleware/shared/ports/types'
import {
  defaultSerialConfig,
  DMX512_SERIAL_PARAMETERS,
  SERIAL_BAUD_RATES,
  validateSerialConfigs,
} from '../../../../../../../middleware/shared/utils/serial-config'
import { useOpenPLCStore } from '../../../../../../store'
import { getErrorMessage } from '../../../../../../utils/get-error-message'
import { Checkbox } from '../../../../../_atoms/checkbox'
import { InputWithRef } from '../../../../../_atoms/input'
import { Label } from '../../../../../_atoms/label'
import { Select, SelectContent, SelectItem, SelectTrigger } from '../../../../../_atoms/select'
import { FieldHelpIcon, TooltipProvider } from '../../../../../_atoms/tooltip'

const inputStyles =
  'h-[30px] w-full max-w-[200px] rounded-md border border-neutral-300 bg-white px-2 py-1 font-caption text-cp-sm font-medium text-neutral-850 outline-none focus:border-brand-medium-dark dark:border-neutral-850 dark:bg-neutral-950 dark:text-neutral-300'

const selectTriggerStyles =
  'flex h-[30px] w-full max-w-[200px] items-center justify-between gap-1 rounded-md border border-neutral-300 bg-white px-2 py-1 font-caption text-cp-sm font-medium text-neutral-850 outline-none data-[state=open]:border-brand-medium-dark dark:border-neutral-850 dark:bg-neutral-950 dark:text-neutral-300'

const selectContentStyles =
  'h-fit max-h-[200px] w-[--radix-select-trigger-width] overflow-y-auto rounded-lg border border-neutral-300 bg-white outline-none drop-shadow-lg dark:border-brand-medium-dark dark:bg-neutral-950'

const selectItemStyles =
  'flex w-full cursor-pointer items-center justify-start px-2 py-1 outline-none hover:bg-neutral-100 dark:hover:bg-neutral-800 data-[state=checked]:[&:not(:hover)]:bg-neutral-100 data-[state=checked]:dark:[&:not(:hover)]:bg-neutral-900'

const labelStyles = 'whitespace-nowrap text-xs text-neutral-950 dark:text-white'
const optionLabels: Readonly<Record<string, string>> = {
  N: 'None',
  E: 'Even',
  O: 'Odd',
}

const addressFields = [
  [
    'rxAddress',
    'RX byte buffer (%IB)',
    '接收字节缓冲区（BYTE 数组）：保存最新收到的数据，只读取接收长度范围内的字节。',
  ],
  ['rxLengthAddress', 'Received length (%IW)', '接收长度（UINT）：本次更新的有效字节数，不能超过 RX 缓冲区容量。'],
  [
    'rxSequenceAddress',
    'RX sequence (%IW)',
    '接收序号（UINT）：每次发布接收数据时变化；与上次序号不相等表示有新数据，65535 后回到 0。',
  ],
  [
    'txAddress',
    'TX byte buffer (%QB)',
    '发送字节缓冲区（BYTE 数组）：PLC 填入待发送的数据；发起发送后保持数据不变，直到发送完成序号变化。',
  ],
  ['txLengthAddress', 'Send length (%QW)', '发送长度（UINT）：PLC 指定本次发送的字节数，范围为 1 到 TX 缓冲区容量。'],
  [
    'txTriggerAddress',
    'Send rising edge (%QX)',
    '发送触发（BOOL）：从 FALSE 变为 TRUE 时发送一次；保持 TRUE 至完成，再置 FALSE 至少 10 ms 且经过一个 PLC 扫描周期后才能再次触发。',
  ],
  [
    'txSequenceAddress',
    'TX completion sequence (%IW)',
    '发送完成序号（UINT）：全部字节被底层接受后变化，65535 后回到 0；不代表对方已收到或回复，PLC 应设置等待超时。',
  ],
  [
    'statusAddress',
    'Port/error status (%IB)',
    '串口状态（BYTE）：0 正常；1 断线或重连中；2 发送长度或地址映射无效；3 Runtime 写入队列满。',
  ],
] as const

const numberFields = [
  ['rxCapacity', 'RX buffer capacity', 1, 1024, ''],
  ['txCapacity', 'TX buffer capacity', 1, 1024, ''],
  [
    'idleGapMs',
    'RX idle gap (ms)',
    1,
    1000,
    'RX 空闲时间（毫秒，默认 20）：读到新字节后重新计时，达到该时间没有读到新字节就将已收数据更新到 PLC；缓冲区装满时立即更新。',
  ],
  [
    'txTimeoutMs',
    'TX write timeout (ms)',
    10,
    60000,
    'TX 写入超时（毫秒，默认 1000）：从开始发送算起，将全部字节写入底层的最长等待时间；超时会记录错误并重连，不会自动重发。',
  ],
] as const

type SerialFormProps = {
  name: string
  initial: SerialConfig
  devices: PLCRemoteDevice[]
}

function SerialForm({ name, initial, devices }: SerialFormProps) {
  const { projectActions, sharedWorkspaceActions } = useOpenPLCStore()
  const [draft, setDraft] = useState(initial)
  const committed = useRef(initial)
  const [error, setError] = useState('')
  const change = <K extends keyof SerialConfig>(key: K, value: SerialConfig[K]) => {
    setDraft((current) => ({ ...current, [key]: value }))
  }
  const save = (candidate = draft) => {
    try {
      const configs = devices
        .filter((d) => d.protocol === 'serial')
        .map((device) => {
          if (device.name === name) return candidate
          if (!device.serialConfig) throw new Error(`Serial device "${device.name}" has no configuration`)
          return device.serialConfig
        })
      const normalized = validateSerialConfigs(configs)
      const index = devices.filter((d) => d.protocol === 'serial').findIndex((d) => d.name === name)
      const config = normalized[index]
      if (!config) throw new Error('Serial device not found')
      if (
        Object.keys(config).every(
          (key) => config[key as keyof SerialConfig] === committed.current[key as keyof SerialConfig],
        )
      ) {
        setDraft(config)
        setError('')
        return
      }
      const result = projectActions.updateSerialConfig(name, config)
      if (!result.ok) throw new Error(result.message || 'Failed to save serial configuration')
      committed.current = config
      sharedWorkspaceActions.handleFileAndWorkspaceSavedState(name)
      setDraft(config)
      setError('')
    } catch (cause) {
      setError(
        cause instanceof ZodError
          ? cause.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')
          : getErrorMessage(cause),
      )
    }
  }
  const changeAndSave = <K extends keyof SerialConfig>(key: K, value: SerialConfig[K]) => {
    const candidate = { ...draft, [key]: value }
    setDraft(candidate)
    save(candidate)
  }
  const selectField = (
    label: string,
    value: string,
    options: readonly string[],
    onChange: (value: string) => void,
    disabled = false,
  ) => (
    <div className='flex items-center gap-2'>
      <Label className={labelStyles}>{label}</Label>
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger
          aria-label={label}
          withIndicator
          className={`${selectTriggerStyles} disabled:cursor-not-allowed disabled:opacity-50`}
        />
        <SelectContent className={selectContentStyles}>
          {options.map((option) => (
            <SelectItem key={option} value={option} className={selectItemStyles}>
              <span className='text-start font-caption text-xs font-normal text-neutral-700 dark:text-neutral-100'>
                {optionLabels[option] ?? option}
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
  const dmxParametersLocked = draft.dmx512Enabled === true
  const setDmx512Enabled = (enabled: boolean) => {
    const candidate = enabled
      ? { ...draft, ...DMX512_SERIAL_PARAMETERS, dmx512Enabled: true }
      : { ...draft, dmx512Enabled: false }
    setDraft(candidate)
    save(candidate)
  }

  return (
    <div aria-label='Remote device content container' className='flex h-full w-full flex-col overflow-auto p-4'>
      <div className='mb-4'>
        <h2 className='text-lg font-semibold text-neutral-1000 dark:text-neutral-100'>Remote Device: {name}</h2>
        <p className='text-sm text-neutral-600 dark:text-neutral-400'>Protocol: Serial</p>
      </div>
      <div className='mb-6 flex flex-wrap gap-6'>
        <div className='flex items-center gap-2'>
          <Label htmlFor='serial-port' className={labelStyles}>
            Runtime serial port
          </Label>
          <InputWithRef
            id='serial-port'
            value={draft.serialPort}
            className={inputStyles}
            onChange={(event) => change('serialPort', event.target.value)}
            onBlur={() => save()}
          />
        </div>
        {selectField(
          'Baud Rate',
          String(draft.baudRate),
          SERIAL_BAUD_RATES.map(String),
          (value) => changeAndSave('baudRate', Number(value)),
          dmxParametersLocked,
        )}
        {selectField(
          'Data Bits',
          String(draft.dataBits),
          ['7', '8'],
          (value) => {
            if (value === '7' || value === '8') changeAndSave('dataBits', value === '7' ? 7 : 8)
          },
          dmxParametersLocked,
        )}
        {selectField(
          'Parity',
          draft.parity,
          ['N', 'E', 'O'],
          (value) => {
            if (value === 'N' || value === 'E' || value === 'O') changeAndSave('parity', value)
          },
          dmxParametersLocked,
        )}
        {selectField(
          'Stop Bits',
          String(draft.stopBits),
          ['1', '2'],
          (value) => {
            if (value === '1' || value === '2') changeAndSave('stopBits', value === '1' ? 1 : 2)
          },
          dmxParametersLocked,
        )}
        <TooltipProvider>
          <div className='flex items-center gap-2'>
            <Label htmlFor='serial-dmx512-enabled' className={labelStyles}>
              DMX512
            </Label>
            <Checkbox
              id='serial-dmx512-enabled'
              checked={dmxParametersLocked}
              onCheckedChange={(checked) => setDmx512Enabled(checked === true)}
              aria-describedby='serial-dmx512-description'
              aria-label='DMX512 protocol'
            />
            <FieldHelpIcon text='启用后自动使用 DMX512 标准串口参数及协议：250000 baud、8 数据位、无校验、2 停止位。' />
            <span id='serial-dmx512-description' className='sr-only'>
              Enable DMX512 standard serial parameters
            </span>
          </div>
        </TooltipProvider>
        <TooltipProvider>
          {numberFields.map(([key, label, min, max, description]) => (
            <div key={key} className='flex items-center gap-2'>
              <Label htmlFor={`serial-${key}`} className={labelStyles}>
                {label}
              </Label>
              <InputWithRef
                id={`serial-${key}`}
                type='number'
                min={min}
                max={max}
                value={draft[key]}
                disabled={dmxParametersLocked && (key === 'rxCapacity' || key === 'idleGapMs')}
                className={`${inputStyles} disabled:cursor-not-allowed disabled:opacity-50`}
                onChange={(event) => change(key, Number(event.target.value))}
                onBlur={() => save()}
              />
              {description && <FieldHelpIcon text={description} />}
            </div>
          ))}
        </TooltipProvider>
      </div>
      <div className='flex min-h-[240px] flex-1 flex-col'>
        <h3 className='mb-2 text-sm font-medium text-neutral-950 dark:text-neutral-100'>IO Tag Mapping</h3>
        <div className='flex-1 overflow-auto rounded-lg border border-neutral-200 dark:border-neutral-800'>
          <table className='w-full table-fixed'>
            <thead className='sticky top-0 bg-neutral-100 dark:bg-neutral-900'>
              <tr>
                <th className='w-20 px-2 py-2 text-left text-xs font-medium text-neutral-700 dark:text-neutral-300'>
                  Direction
                </th>
                <th className='px-2 py-2 text-left text-xs font-medium text-neutral-700 dark:text-neutral-300'>
                  Mapping
                </th>
                <th className='w-[40%] px-2 py-2 text-left text-xs font-medium text-neutral-700 dark:text-neutral-300'>
                  PLC Address
                </th>
              </tr>
            </thead>
            <tbody>
              {addressFields.map(([key, label, description]) => (
                <tr key={key} className='border-b border-neutral-200 dark:border-neutral-800'>
                  <td className='px-2 py-2 text-xs text-neutral-700 dark:text-neutral-300'>
                    {key.startsWith('rx') ? 'RX' : key.startsWith('tx') ? 'TX' : 'Status'}
                  </td>
                  <td className='px-2 py-2'>
                    <Label htmlFor={`serial-${key}`} className={labelStyles}>
                      {label}
                    </Label>
                    <p
                      id={`serial-${key}-description`}
                      className='mt-1 text-xs leading-relaxed text-neutral-600 dark:text-neutral-400'
                    >
                      {description}
                    </p>
                  </td>
                  <td className='px-2 py-2'>
                    <InputWithRef
                      id={`serial-${key}`}
                      aria-describedby={`serial-${key}-description`}
                      value={draft[key]}
                      disabled={dmxParametersLocked && key.startsWith('rx')}
                      className={`${inputStyles} disabled:cursor-not-allowed disabled:opacity-50`}
                      onChange={(event) => change(key, event.target.value)}
                      onBlur={() => save()}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <p className='my-3 text-xs text-neutral-500 dark:text-neutral-400'>
        The serial port is on the runtime. RS485 direction must already be handled by the hardware or driver; the plugin
        does not configure it. RX updates the latest byte buffer; TX sends on the trigger rising edge.
      </p>
      {error && (
        <p role='alert' className='mb-3 text-sm text-red-600'>
          {error}
        </p>
      )}
    </div>
  )
}

export function SerialDeviceEditor() {
  const { editor, project } = useOpenPLCStore()
  const name = editor.type === 'plc-remote-device' ? editor.meta.name : ''
  const devices = project.data.remoteDevices ?? []
  const device = devices.find((item) => item.name === name && item.protocol === 'serial')
  if (!device) return <p role='alert'>Serial device not found</p>
  return <SerialForm key={name} name={name} initial={device.serialConfig ?? defaultSerialConfig()} devices={devices} />
}
