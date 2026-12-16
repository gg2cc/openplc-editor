import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { cpus } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const ABI_FILES = [
  'core/strucpp_runtime/runtime_v4_entry.cpp',
  'core/strucpp_runtime/retain_probe.cpp',
  'core/src/plc_app/python_loader.c',
  'core/src/plc_app/include/iec_python.h',
  'core/src/plc_app/task_policy.h',
  'core/src/plc_app/image_table_id.h',
  'core/src/lib/plc_image_types.h',
  'core/src/drivers/plugin_types.h',
  'core/src/drivers/plugins/native/hmi/hmi_codec.c',
  'core/src/drivers/plugins/native/hmi/hmi_codec.h',
  'core/src/drivers/plugins/native/hmi/hmi_host.c',
  'core/src/drivers/plugins/native/hmi/hmi_values.c',
  'core/src/drivers/plugins/native/hmi/hmi_values.h',
  'core/src/drivers/plugins/native/hmi/hmi_wire.c',
  'core/src/drivers/plugins/native/hmi/hmi_wire.h',
]

export async function runtimeSourceAbi(runtimeRoot: string): Promise<string> {
  const hash = createHash('sha256')
  for (const name of ABI_FILES) {
    hash.update(name).update('\0')
    hash.update(Uint8Array.from(await fs.readFile(join(runtimeRoot, ...name.split('/'))))).update('\0')
  }
  return hash.digest('hex')
}

async function runCompiler(executable: string, args: string[], log: (message: string) => void): Promise<string> {
  try {
    const result = await execFileAsync(executable, args, { maxBuffer: 16 * 1024 * 1024, windowsHide: true })
    if (result.stdout.trim()) log(result.stdout.trim())
    if (result.stderr.trim()) log(result.stderr.trim())
    return result.stdout
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`${basename(executable)} failed: ${detail}`)
  }
}

function preprocessedKey(executable: string, args: string[], compilerVersion: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    hash.update(JSON.stringify([executable, compilerVersion, args]))
    const child = spawn(executable, args, { windowsHide: true })
    let diagnostics = ''
    child.stdout.on('data', (chunk: Buffer) => hash.update(Uint8Array.from(chunk)))
    child.stderr.on('data', (chunk: Buffer) => {
      if (diagnostics.length < 1024 * 1024) diagnostics += chunk.toString()
    })
    child.on('error', (error) => reject(new Error(`${basename(executable)} failed: ${error.message}`)))
    child.on('close', (code) => {
      if (code !== 0) reject(new Error(`${basename(executable)} preprocessing failed: ${diagnostics}`))
      else resolve(hash.digest('hex'))
    })
  })
}

async function fileDigest(path: string): Promise<string> {
  return createHash('sha256')
    .update(Uint8Array.from(await fs.readFile(path)))
    .digest('hex')
}

async function validCachedObject(path: string): Promise<boolean> {
  try {
    const expected = await fs.readFile(`${path}.sha256`, 'utf8')
    return expected === (await fileDigest(path))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

export interface RuntimeV4LocalCompileOptions {
  sourceDir: string
  runtimeRoot: string
  outputDir: string
  log: (message: string) => void
  compilers: { cxx: string; cc: string }
  jobs: number
}

export function runtimeV4BuildSettings(
  editorExecutable = process.execPath,
  logicalCpus = cpus().length,
): {
  compilers: RuntimeV4LocalCompileOptions['compilers']
  jobs: number
} {
  const bin = join(dirname(dirname(editorExecutable)), 'arm-gnu-toolchain', 'bin')
  return {
    compilers: {
      cxx: join(bin, 'aarch64-none-linux-gnu-g++.exe'),
      cc: join(bin, 'aarch64-none-linux-gnu-gcc.exe'),
    },
    jobs: Math.max(2, Math.floor(logicalCpus / 2)),
  }
}

export async function hasRuntimeV4Toolchain(compilers: RuntimeV4LocalCompileOptions['compilers']): Promise<boolean> {
  let missing = false
  for (const executable of [compilers.cxx, compilers.cc]) {
    try {
      if (!(await fs.stat(executable)).isFile()) throw new Error(`Toolchain executable is not a file: ${executable}`)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      missing = true
    }
  }
  return !missing
}

/**
 * Compile the program part of a Runtime v4 bundle. The runtime sources must
 * come from the same runtime revision as the target.
 *
 * This does not compile HMI or vendor plugins and does not deploy the result.
 */
export async function compileRuntimeV4Program(options: RuntimeV4LocalCompileOptions): Promise<string> {
  const { sourceDir, runtimeRoot, outputDir, log } = options
  const { cxx, cc } = options.compilers
  const shim = join(runtimeRoot, 'core', 'strucpp_runtime', 'runtime_v4_entry.cpp')
  const probe = join(runtimeRoot, 'core', 'strucpp_runtime', 'retain_probe.cpp')
  const pythonDir = join(runtimeRoot, 'core', 'src', 'plc_app')
  const pythonLoader = join(pythonDir, 'python_loader.c')
  const includes = [
    '-I',
    sourceDir,
    '-I',
    join(sourceDir, 'strucpp_runtime', 'include'),
    '-I',
    join(pythonDir, 'include'),
  ]
  const common = [
    '-std=c++17',
    '-O1',
    '-pipe',
    '-fPIC',
    '-Wall',
    '-Wextra',
    '-fstack-protector-strong',
    '-D_FORTIFY_SOURCE=2',
    '-Wformat',
    '-Werror=format-security',
    '-DSTRUCPP_THREADED',
    '-fno-gnu-unique',
    '-Wno-unknown-pragmas',
    '-Wno-deprecated-declarations',
    '-Wno-ignored-qualifiers',
    '-Wno-unused-parameter',
    '-Wno-unused-result',
    ...includes,
  ]
  const output = join(outputDir, 'new_libplc.so')
  await fs.mkdir(outputDir, { recursive: true })
  await fs.rm(output, { force: true })

  const generated = (await fs.readdir(sourceDir)).filter((name) => name.endsWith('.cpp')).sort()
  if (generated.length === 0) throw new Error(`No generated C++ sources in ${sourceDir}`)

  const run = (executable: string, args: string[]) => runCompiler(executable, args, log)

  // Distinguish an unavailable compiler from an older header set before probing.
  const compilerVersion = await run(cxx, ['--version'])
  await run(cc, ['--version'])
  let hasRetain = false
  try {
    await run(cxx, ['-std=c++17', '-DSTRUCPP_THREADED', ...includes, '-fsyntax-only', probe])
    hasRetain = true
  } catch (error) {
    log(`RETAIN capability probe failed; compiling without RETAIN exports: ${String(error)}`)
  }

  const objects = new Array<string>(generated.length)
  let next = 0
  let compileError: Error | undefined
  async function compileGenerated(): Promise<void> {
    while (next < generated.length && compileError === undefined) {
      const index = next++
      const name = generated[index]
      try {
        const source = join(sourceDir, name)
        const flags = [...common, '-include', 'iec_python.h']
        const key = await preprocessedKey(cxx, [...flags, '-E', source], compilerVersion)
        const object = join(outputDir, `${key}.o`)
        if (await validCachedObject(object)) {
          log(`Using cached ${name}`)
        } else {
          log(`Compiling ${name}`)
          const tempObject = `${object}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`
          try {
            await run(cxx, [...flags, '-c', source, '-o', tempObject])
            if ((await preprocessedKey(cxx, [...flags, '-E', source], compilerVersion)) !== key) {
              throw new Error(`${name} or an included header changed while it was compiling`)
            }
            const checksum = await fileDigest(tempObject)
            await fs.rename(tempObject, object)
            await fs.writeFile(`${object}.sha256`, checksum)
          } finally {
            await fs.rm(tempObject, { force: true })
          }
        }
        objects[index] = object
      } catch (error) {
        compileError = error instanceof Error ? error : new Error(String(error))
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(options.jobs, generated.length) }, () => compileGenerated()))
  if (compileError !== undefined) throw compileError
  const shimObject = join(outputDir, 'runtime-v4-entry.o')
  await run(cxx, [...common, ...(hasRetain ? ['-DSTRUCPP_SHIM_HAS_RETAIN'] : []), '-c', shim, '-o', shimObject])
  objects.push(shimObject)
  const pythonObject = join(outputDir, 'python-loader.o')
  await run(cc, [
    '-O2',
    '-fPIC',
    '-Wall',
    '-Wextra',
    '-fstack-protector-strong',
    '-D_FORTIFY_SOURCE=2',
    '-Wformat',
    '-Werror=format-security',
    '-Wno-stringop-truncation',
    '-Wno-unused-result',
    '-I',
    pythonDir,
    '-c',
    pythonLoader,
    '-o',
    pythonObject,
  ])
  objects.push(pythonObject)
  try {
    await run(cxx, ['-shared', '-fPIC', '-o', output, ...objects, '-lpthread', '-lrt'])
  } catch (error) {
    await fs.rm(output, { force: true })
    throw error
  }
  log(`Local program library built: ${output}`)
  return output
}

/** Build the target-side HMI plugin when the bundle installs an HMI. */
export async function compileRuntimeV4Hmi(options: RuntimeV4LocalCompileOptions): Promise<string | null> {
  const { sourceDir, runtimeRoot, outputDir, log } = options
  const { cc } = options.compilers
  const hmiDir = join(sourceDir, 'hmi')
  const output = join(outputDir, 'libhmi_plugin.so')
  await fs.mkdir(outputDir, { recursive: true })
  await fs.rm(output, { force: true })
  let manifestText: string
  try {
    manifestText = await fs.readFile(join(hmiDir, 'manifest.json'), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      try {
        await fs.access(hmiDir)
      } catch (accessError) {
        if ((accessError as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw accessError
      }
    }
    throw error
  }
  const manifest: unknown = JSON.parse(manifestText)
  if (typeof manifest !== 'object' || manifest === null || !('format' in manifest) || manifest.format !== 2) {
    throw new Error('Unsupported HMI manifest')
  }
  if ('remove' in manifest && manifest.remove === true) return null
  const hmiSourceDir = join(hmiDir, 'src')
  const driversDir = join(runtimeRoot, 'core', 'src', 'drivers')
  const hostDir = join(driversDir, 'plugins', 'native', 'hmi')
  const host = (await fs.readdir(hostDir)).filter((name) => name.endsWith('.c')).sort()
  const generated = (await fs.readdir(hmiSourceDir)).filter((name) => name.endsWith('.c')).sort()
  if (host.length === 0 || generated.length === 0) throw new Error('HMI host or generated sources are missing')
  const files = [...host.map((name) => join(hostDir, name)), ...generated.map((name) => join(hmiSourceDir, name))]
  const objects: string[] = []
  for (const [index, source] of files.entries()) {
    const object = join(outputDir, `hmi-${index}.o`)
    log(`Compiling HMI ${basename(source)}`)
    await runCompiler(
      cc,
      [
        '-std=c11',
        '-O2',
        '-fPIC',
        '-fvisibility=hidden',
        '-pthread',
        '-Wall',
        '-Wextra',
        '-I',
        hostDir,
        '-I',
        driversDir,
        '-I',
        hmiSourceDir,
        '-c',
        source,
        '-o',
        object,
      ],
      log,
    )
    objects.push(object)
  }
  try {
    await runCompiler(cc, ['-shared', '-pthread', '-Wl,-z,defs', '-o', output, ...objects], log)
  } catch (error) {
    await fs.rm(output, { force: true })
    throw error
  }
  log(`Local HMI library built: ${output}`)
  return output
}
