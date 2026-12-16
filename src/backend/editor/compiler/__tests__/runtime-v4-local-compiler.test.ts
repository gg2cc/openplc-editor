import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, promises as fs, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  compileRuntimeV4Hmi,
  compileRuntimeV4Program,
  hasRuntimeV4Toolchain,
  runtimeV4CompilerPaths,
} from '../runtime-v4-local-compiler'

describe('Runtime v4 toolchain detection', () => {
  afterEach(() => jest.restoreAllMocks())

  it('only treats missing compiler files as fallback candidates', async () => {
    const compilers = runtimeV4CompilerPaths(join(tmpdir(), 'Editor', 'OpenPLC Editor.exe'))
    const file = await fs.stat(__filename)
    const stat = jest.spyOn(fs, 'stat')
    stat.mockResolvedValueOnce(file).mockResolvedValueOnce(file)
    await expect(hasRuntimeV4Toolchain(compilers)).resolves.toBe(true)
    stat.mockResolvedValueOnce(file)
    stat.mockRejectedValueOnce(Object.assign(new Error('missing'), { code: 'ENOENT' }))
    await expect(hasRuntimeV4Toolchain(compilers)).resolves.toBe(false)
    stat.mockRejectedValueOnce(Object.assign(new Error('access denied'), { code: 'EACCES' }))
    await expect(hasRuntimeV4Toolchain(compilers)).rejects.toThrow('access denied')
  })

  it('finds both executables next to an Editor installation whose path contains spaces', async () => {
    const root = mkdtempSync(join(tmpdir(), 'OpenPLC Editor '))
    try {
      const bin = join(root, 'arm-gnu-toolchain', 'bin')
      mkdirSync(bin, { recursive: true })
      const compilers = runtimeV4CompilerPaths(join(root, 'OpenPLC Editor.exe'))
      expect(compilers).toEqual({
        cxx: join(bin, 'aarch64-none-linux-gnu-g++.exe'),
        cc: join(bin, 'aarch64-none-linux-gnu-gcc.exe'),
      })
      writeFileSync(compilers.cxx, '')
      await expect(hasRuntimeV4Toolchain(compilers)).resolves.toBe(false)
      writeFileSync(compilers.cc, '')
      await expect(hasRuntimeV4Toolchain(compilers)).resolves.toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

const hasNativeCompilers =
  process.platform === 'linux' &&
  spawnSync('c++', ['--version']).status === 0 &&
  spawnSync('cc', ['--version']).status === 0

;(hasNativeCompilers ? describe : describe.skip)('Runtime v4 local program compiler', () => {
  let root: string
  let sourceDir: string
  let runtimeRoot: string
  let outputDir: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'plc local build '))
    sourceDir = join(root, 'generated source')
    runtimeRoot = join(root, 'runtime')
    outputDir = join(root, 'build')
    mkdirSync(join(sourceDir, 'strucpp_runtime', 'include'), { recursive: true })
    mkdirSync(join(runtimeRoot, 'core', 'strucpp_runtime'), { recursive: true })
    mkdirSync(join(runtimeRoot, 'core', 'src', 'plc_app', 'include'), { recursive: true })
    writeFileSync(join(sourceDir, 'program.cpp'), 'extern "C" int program() { return 42; }\n')
    writeFileSync(join(runtimeRoot, 'core', 'src', 'plc_app', 'include', 'iec_python.h'), '')
    writeFileSync(
      join(runtimeRoot, 'core', 'src', 'plc_app', 'python_loader.c'),
      'int python_loader(void) { return 0; }\n',
    )
    writeFileSync(join(runtimeRoot, 'core', 'strucpp_runtime', 'retain_probe.cpp'), 'int probe;\n')
    writeFileSync(
      join(runtimeRoot, 'core', 'strucpp_runtime', 'runtime_v4_entry.cpp'),
      'extern "C" int shim() { return 0; }\n',
    )
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const compilers = { cxx: 'c++', cc: 'cc' }

  it('builds a shared library when the source and output paths contain spaces', async () => {
    const output = await compileRuntimeV4Program({ sourceDir, runtimeRoot, outputDir, compilers, log: () => {} })
    expect(readFileSync(output).subarray(0, 4)).toEqual(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))
  })

  it('does not leave an old library available after a failed compile', async () => {
    const options = { sourceDir, runtimeRoot, outputDir, compilers, log: () => {} }
    const output = await compileRuntimeV4Program(options)
    writeFileSync(join(sourceDir, 'program.cpp'), 'this is not valid C++\n')
    await expect(compileRuntimeV4Program(options)).rejects.toThrow('failed')
    expect(existsSync(output)).toBe(false)
  })

  it('reuses unchanged objects and recompiles a unit when an included header changes', async () => {
    writeFileSync(join(sourceDir, 'value.h'), '#define VALUE 1\n')
    writeFileSync(join(sourceDir, 'program.cpp'), '#include "value.h"\nint program() { return VALUE; }\n')
    writeFileSync(join(sourceDir, 'other.cpp'), 'int other() { return 7; }\n')
    const log = jest.fn()
    const options = { sourceDir, runtimeRoot, outputDir, compilers, log }
    await compileRuntimeV4Program(options)
    log.mockClear()
    await compileRuntimeV4Program(options)
    expect(log).toHaveBeenCalledWith('Using cached program.cpp')
    expect(log).toHaveBeenCalledWith('Using cached other.cpp')
    writeFileSync(join(sourceDir, 'value.h'), '#define VALUE 2\n')
    log.mockClear()
    await compileRuntimeV4Program(options)
    expect(log).toHaveBeenCalledWith('Compiling program.cpp')
    expect(log).toHaveBeenCalledWith('Using cached other.cpp')
  })

  it('builds the HMI plugin and removes a stale result when the HMI is removed', async () => {
    const hmiDir = join(sourceDir, 'hmi')
    const hostDir = join(runtimeRoot, 'core', 'src', 'drivers', 'plugins', 'native', 'hmi')
    mkdirSync(join(hmiDir, 'src'), { recursive: true })
    mkdirSync(hostDir, { recursive: true })
    writeFileSync(join(hmiDir, 'manifest.json'), '{"format":2}')
    writeFileSync(join(hmiDir, 'src', 'access.c'), 'int access_data(void) { return 1; }\n')
    writeFileSync(join(hostDir, 'host.c'), 'extern int access_data(void); int host(void) { return access_data(); }\n')
    const options = { sourceDir, runtimeRoot, outputDir, compilers, log: () => {} }
    const output = await compileRuntimeV4Hmi(options)
    expect(output).not.toBeNull()
    expect(existsSync(output!)).toBe(true)
    writeFileSync(join(hmiDir, 'manifest.json'), '{"format":2,"remove":true}')
    await expect(compileRuntimeV4Hmi(options)).resolves.toBeNull()
    expect(existsSync(output!)).toBe(false)
  })
})
