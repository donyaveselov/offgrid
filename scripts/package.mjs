// Packages the app for one or more targets, optionally with installers.
// Usage: node scripts/package.mjs [darwin-arm64 darwin-x64 win32-x64] [--installer]
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const SUPPORTED = ['darwin-arm64', 'darwin-x64', 'win32-x64']
const args = process.argv.slice(2)
const installer = args.includes('--installer')
const named = args.filter((arg) => !arg.startsWith('--'))
const targets = named.length ? named : [`${process.platform}-${process.arch}`]
for (const target of targets) {
  if (!SUPPORTED.includes(target)) throw new Error(`Unsupported target ${target}. Use one of: ${SUPPORTED.join(', ')}`)
}

// Runs package binaries through Node itself, which also works on Windows where .bin holds .cmd files.
const run = (script, ...argv) => execFileSync(process.execPath, [script, ...argv], { cwd: root, stdio: 'inherit' })
const bin = (name, file) => path.join(root, 'node_modules', name, file)
const forgeBin = bin('@electron-forge/cli', Object.values(JSON.parse(readFileSync(bin('@electron-forge/cli', 'package.json'), 'utf8')).bin)[0])
const builderBin = bin('electron-builder', JSON.parse(readFileSync(bin('electron-builder', 'package.json'), 'utf8')).bin['electron-builder'])
const viteBin = bin('electron-vite', JSON.parse(readFileSync(bin('electron-vite', 'package.json'), 'utf8')).bin['electron-vite'])

/** npm installs native code for this machine only, so fetch the target's package at the version already locked. */
function ensureNative(target) {
  const name = `@qvac/fabric-${target}`
  const dir = path.join(root, 'node_modules', name)
  const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8')).packages[`node_modules/${name}`]
  if (!lock) throw new Error(`${name} is not in package-lock.json. Run npm install.`)
  if (existsSync(dir) && JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).version === lock.version) return
  console.log(`Fetching ${name}@${lock.version}`)
  const temp = mkdtempSync(path.join(os.tmpdir(), 'offgrid-native-'))
  try {
    // The folder is the working directory, not an argument: cmd.exe would split a path with spaces.
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
    const packed = JSON.parse(execFileSync(npm, ['pack', `${name}@${lock.version}`, '--json', '--pack-destination', '.'], {
      cwd: temp, encoding: 'utf8', shell: process.platform === 'win32'
    }))
    const { filename, integrity } = Array.isArray(packed) ? packed[0] : Object.values(packed)[0]
    if (integrity !== lock.integrity) throw new Error(`${name} does not match package-lock.json.`)
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    execFileSync('tar', ['-xzf', path.join(temp, path.basename(filename)), '-C', dir, '--strip-components=1'])
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

run(viteBin, 'build')
for (const target of targets) {
  const [platform, arch] = target.split('-')
  console.log(`\nPackaging ${target}`)
  ensureNative(target)
  const out = path.join(root, 'out', `Offgrid-${target}`)
  rmSync(out, { recursive: true, force: true })
  try {
    run(forgeBin, 'package', `--platform=${platform}`, `--arch=${arch}`)
  } finally {
    // The bundled worker is for this target only; left here, `npm run dev` would pick it up.
    rmSync(path.join(root, 'qvac'), { recursive: true, force: true })
  }
  const app = platform === 'darwin' ? path.join(out, 'Offgrid.app') : out
  if (!existsSync(app)) throw new Error(`Expected ${app}`)
  // Renaming the bundle breaks Electron's own signature, and Apple silicon refuses to run a broken one.
  if (platform === 'darwin') execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' })
  if (installer) run(builderBin, platform === 'darwin' ? '--mac' : '--win', `--${arch}`, '--prepackaged', app, '--config', 'electron-builder.json', '--publish', 'never')
}
