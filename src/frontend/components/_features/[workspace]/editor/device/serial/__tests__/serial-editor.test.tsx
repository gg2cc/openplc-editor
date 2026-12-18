import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import { defaultSerialConfig } from '@root/middleware/shared/utils/serial-config'
import { SerialDeviceEditor } from '../index'

const mockUpdate = jest.fn()
const mockDirty = jest.fn()
jest.mock('@root/frontend/store', () => ({
  useOpenPLCStore: () => ({
    editor: { type: 'plc-remote-device', meta: { name: 'Serial0', protocol: 'serial' } },
    project: {
      data: {
        remoteDevices: [
          {
            name: 'Serial0',
            protocol: 'serial',
            serialConfig: defaultSerialConfig(),
          },
        ],
      },
    },
    projectActions: { updateSerialConfig: mockUpdate },
    sharedWorkspaceActions: { handleFileAndWorkspaceSavedState: mockDirty },
  }),
}))

beforeEach(() => {
  jest.clearAllMocks()
  mockUpdate.mockReturnValue({ ok: true })
})

it('saves text edits on blur and normalizes PLC addresses, then marks the device dirty', () => {
  render(<SerialDeviceEditor />)
  fireEvent.change(screen.getByLabelText('Runtime serial port'), { target: { value: '/dev/ttyS2' } })
  expect(mockUpdate).not.toHaveBeenCalled()
  fireEvent.blur(screen.getByLabelText('Runtime serial port'))
  expect(mockUpdate).toHaveBeenCalledWith('Serial0', expect.objectContaining({ serialPort: '/dev/ttyS2' }))
  fireEvent.change(screen.getByLabelText('RX byte buffer (%IB)'), { target: { value: ' %ib128 ' } })
  fireEvent.blur(screen.getByLabelText('RX byte buffer (%IB)'))
  expect(mockUpdate).toHaveBeenLastCalledWith(
    'Serial0',
    expect.objectContaining({
      serialPort: '/dev/ttyS2',
      rxAddress: '%IB128',
    }),
  )
  expect(mockDirty).toHaveBeenCalledWith('Serial0')
  expect(screen.getByLabelText<HTMLInputElement>('RX byte buffer (%IB)').value).toBe('%IB128')
  fireEvent.blur(screen.getByLabelText('RX byte buffer (%IB)'))
  expect(mockUpdate).toHaveBeenCalledTimes(2)
})

it('blocks overlapping buffers and shows a validation error', () => {
  render(<SerialDeviceEditor />)
  fireEvent.change(screen.getByLabelText('Port/error status (%IB)'), { target: { value: '%IB1' } })
  fireEvent.blur(screen.getByLabelText('Port/error status (%IB)'))
  expect(screen.getByRole('alert').textContent).toContain('used more than once')
  expect(mockUpdate).not.toHaveBeenCalled()
  expect(mockDirty).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('Port/error status (%IB)'), { target: { value: '%IB65' } })
  fireEvent.blur(screen.getByLabelText('Port/error status (%IB)'))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(mockUpdate).toHaveBeenCalledWith('Serial0', expect.objectContaining({ statusAddress: '%IB65' }))
  expect(mockDirty).toHaveBeenCalledWith('Serial0')
})

it('reports store failures rather than marking the project dirty', () => {
  mockUpdate.mockReturnValue({ ok: false, message: 'Remote device not found' })
  render(<SerialDeviceEditor />)
  fireEvent.change(screen.getByLabelText('RX idle gap (ms)'), { target: { value: '30' } })
  fireEvent.blur(screen.getByLabelText('RX idle gap (ms)'))
  expect(screen.getByRole('alert').textContent).toContain('Remote device not found')
  expect(mockDirty).not.toHaveBeenCalled()
  mockUpdate.mockReturnValue({ ok: true })
  fireEvent.blur(screen.getByLabelText('RX idle gap (ms)'))
  expect(mockUpdate).toHaveBeenLastCalledWith('Serial0', expect.objectContaining({ idleGapMs: 30 }))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(mockDirty).toHaveBeenCalledWith('Serial0')
})

it('uses a generic Serial page without mode or advanced controls and saves selections immediately', () => {
  render(<SerialDeviceEditor />)
  expect(screen.getByRole('heading', { name: 'Remote Device: Serial0' })).toBeTruthy()
  expect(screen.getByRole('heading', { name: 'IO Tag Mapping' })).toBeTruthy()
  expect(screen.getByRole('columnheader', { name: 'PLC Address' })).toBeTruthy()
  expect(screen.getByRole('checkbox', { name: 'DMX512 protocol' })).toBeTruthy()
  expect(screen.queryByText(/advanced settings/i)).toBeNull()
  expect(screen.queryByText(/RTS active high/i)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Apply configuration' })).toBeNull()
  expect(screen.getByText('Protocol: Serial')).toBeTruthy()
  expect(screen.queryByLabelText('Mode')).toBeNull()
  fireEvent.keyDown(screen.getByLabelText('Parity'), { key: 'Enter' })
  fireEvent.click(screen.getByRole('option', { name: 'Even' }))
  expect(mockUpdate).toHaveBeenCalledWith('Serial0', { ...defaultSerialConfig(), parity: 'E' })
  expect(mockDirty).toHaveBeenCalledWith('Serial0')
  fireEvent.keyDown(screen.getByLabelText('Stop Bits'), { key: 'Enter' })
  fireEvent.click(screen.getByRole('option', { name: '2' }))
  expect(mockUpdate).toHaveBeenLastCalledWith('Serial0', { ...defaultSerialConfig(), parity: 'E', stopBits: 2 })
})

it('enables DMX512 and immediately applies and saves the standard serial parameters', () => {
  render(<SerialDeviceEditor />)
  const checkbox = screen.getByRole('checkbox', { name: 'DMX512 protocol' })
  expect(checkbox.getAttribute('data-state')).toBe('unchecked')
  fireEvent.click(checkbox)
  expect(mockUpdate).toHaveBeenCalledWith('Serial0', {
    ...defaultSerialConfig(),
    baudRate: 250000,
    dataBits: 8,
    parity: 'N',
    stopBits: 2,
    dmx512Enabled: true,
  })
  expect(mockDirty).toHaveBeenCalledWith('Serial0')
  expect(screen.getByLabelText('Baud Rate').getAttribute('data-disabled')).toBe('')
  expect(screen.getByLabelText<HTMLInputElement>('RX byte buffer (%IB)').disabled).toBe(true)
  expect(screen.getByLabelText<HTMLInputElement>('Received length (%IW)').disabled).toBe(true)
  expect(screen.getByLabelText<HTMLInputElement>('RX sequence (%IW)').disabled).toBe(true)
  expect(screen.getByLabelText<HTMLInputElement>('RX buffer capacity').disabled).toBe(true)
  expect(screen.getByLabelText<HTMLInputElement>('RX idle gap (ms)').disabled).toBe(true)
  expect(screen.getByLabelText<HTMLInputElement>('TX byte buffer (%QB)').disabled).toBe(false)
  fireEvent.click(checkbox)
  expect(mockUpdate).toHaveBeenLastCalledWith('Serial0', {
    ...defaultSerialConfig(),
    baudRate: 250000,
    dataBits: 8,
    parity: 'N',
    stopBits: 2,
    dmx512Enabled: false,
  })
})

it('validates numeric edits on blur without persisting out-of-range values', () => {
  render(<SerialDeviceEditor />)
  const timeout = screen.getByLabelText('TX write timeout (ms)')
  fireEvent.change(timeout, { target: { value: '1' } })
  fireEvent.blur(timeout)
  expect(screen.getByRole('alert').textContent).toContain('txTimeoutMs')
  expect(mockUpdate).not.toHaveBeenCalled()
  fireEvent.change(timeout, { target: { value: '2000' } })
  expect(mockUpdate).not.toHaveBeenCalled()
  fireEvent.blur(timeout)
  expect(mockUpdate).toHaveBeenCalledWith('Serial0', expect.objectContaining({ txTimeoutMs: 2000 }))
  expect(screen.queryByRole('alert')).toBeNull()
})

it('shows a visible Chinese usage description associated with every mapping input', () => {
  render(<SerialDeviceEditor />)
  const descriptions = [
    ['RX byte buffer (%IB)', '接收字节缓冲区', '接收长度范围内'],
    ['Received length (%IW)', '接收长度', '不能超过 RX 缓冲区容量'],
    ['RX sequence (%IW)', '接收序号', '65535 后回到 0'],
    ['TX byte buffer (%QB)', '发送字节缓冲区', '保持数据不变'],
    ['Send length (%QW)', '发送长度', '1 到 TX 缓冲区容量'],
    ['Send rising edge (%QX)', '发送触发', '至少 10 ms 且经过一个 PLC 扫描周期'],
    ['TX completion sequence (%IW)', '发送完成序号', '不代表对方已收到或回复'],
    ['Port/error status (%IB)', '串口状态', '3 Runtime 写入队列满'],
  ]
  for (const [label, title, detail] of descriptions) {
    const input = screen.getByLabelText(label)
    const description = screen.getByText(new RegExp(`^${title}（`))
    expect(description.closest('td')).toBe(input.closest('tr')?.querySelectorAll('td')[1])
    expect(input.getAttribute('aria-describedby')).toBe(description.id)
    expect(description.textContent).toContain(detail)
  }
  expect(mockUpdate).not.toHaveBeenCalled()
  expect(mockDirty).not.toHaveBeenCalled()
})

it.each([
  ['RX idle gap (ms)', 'RX 空闲时间', ['默认 20', '缓冲区装满时立即更新']],
  ['TX write timeout (ms)', 'TX 写入超时', ['默认 1000', '写入底层', '不会自动重发']],
] as const)('shows %s help only on hover or keyboard focus', async (label, title, details) => {
  render(<SerialDeviceEditor />)
  const row = screen.getByLabelText(label).closest('div')
  if (!row) throw new Error('Missing serial field row')
  const help = within(row).getByLabelText('Field help')
  expect(screen.queryByText(new RegExp(`^${title}`))).toBeNull()
  expect(screen.queryByRole('tooltip')).toBeNull()
  fireEvent(help, Object.assign(new MouseEvent('pointermove', { bubbles: true }), { pointerType: 'mouse' }))
  const tooltip = await screen.findByRole('tooltip')
  expect(tooltip.textContent).toContain(title)
  for (const detail of details) expect(tooltip.textContent).toContain(detail)
  fireEvent(help, new MouseEvent('pointerleave', { clientX: 10, clientY: 10 }))
  fireEvent(document, new MouseEvent('pointermove', { bubbles: true, clientX: 100, clientY: 100 }))
  await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull())
  fireEvent.focus(help)
  expect((await screen.findByRole('tooltip')).textContent).toContain(title)
  fireEvent.blur(help)
  await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull())
  expect(mockUpdate).not.toHaveBeenCalled()
  expect(mockDirty).not.toHaveBeenCalled()
})
