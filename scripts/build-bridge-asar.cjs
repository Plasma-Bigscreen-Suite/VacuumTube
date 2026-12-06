#!/usr/bin/env node
// Rebuilds the installed VacuumTube app.asar with this tree's src/, assets/ and locale/, reusing
// the installed Linux Electron binary and its production dependencies.
//
//   build-bridge-asar.cjs installed-app.asar output.asar
//
// Exit status: 0 built; 1 failed; 3 refused because the installed app is another VacuumTube
// version or has other dependencies (nothing is written; a full Linux build is needed, or a
// bridge release made for that version).
//
// It runs under plain Node and under the installed app's own Electron with ELECTRON_RUN_AS_NODE,
// which is how the TV updater runs it. Electron's fs reads *.asar files as folders; the build
// needs them as plain files.
process.noAsar = true
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')

const UNSUPPORTED = 3

class UnsupportedBase extends Error {}

function dependencies(value) {
    return JSON.stringify(Object.entries(value || {}).sort(([a], [b]) => a.localeCompare(b)))
}

function files(directory, prefix = '') {
    return fs.readdirSync(directory, {withFileTypes: true}).flatMap((entry) => {
        const name = path.posix.join(prefix, entry.name)
        return entry.isDirectory() ? files(path.join(directory, entry.name), name) : [name]
    })
}

async function build({baseline, output, root = path.resolve(__dirname, '..'), asar = require('@electron/asar')}) {
    const sourcePackage = JSON.parse(fs.readFileSync(path.join(root, 'package.json')))
    const installedPackage = JSON.parse(asar.extractFile(baseline, 'package.json'))
    if (sourcePackage.version !== installedPackage.version) {
        throw new UnsupportedBase(`The installed VacuumTube is ${installedPackage.version}; this bridge is for ${sourcePackage.version}`)
    }
    if (dependencies(sourcePackage.dependencies) !== dependencies(installedPackage.dependencies)) {
        throw new UnsupportedBase(`The installed VacuumTube ${installedPackage.version} has other dependencies than this bridge`)
    }
    const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'vacuumtube-bridge-asar-'))
    const partial = output + '.partial'
    try {
        asar.extractAll(baseline, staging)
        fs.rmSync(path.join(staging, 'src'), {recursive: true, force: true})
        for (const name of ['src', 'assets', 'locale']) {
            const source = path.join(root, name)
            if (fs.existsSync(source)) fs.cpSync(source, path.join(staging, name), {recursive: true})
        }
        await asar.createPackage(staging, partial)
        // Read the archive back before it replaces anything: every source file must be in it.
        for (const name of files(path.join(root, 'src'), 'src')) {
            if (!asar.extractFile(partial, name).equals(fs.readFileSync(path.join(root, name)))) {
                throw new Error(`The new archive does not hold ${name} as built`)
            }
        }
        fs.renameSync(partial, output)
    } finally {
        fs.rmSync(staging, {recursive: true, force: true})
        fs.rmSync(partial, {force: true})
    }
}

async function main(args = process.argv.slice(2), options = {}) {
    const [baseline, output] = args
    try {
        if (!baseline || !output) throw new Error('Usage: build-bridge-asar.cjs installed-app.asar output.asar')
        await build({baseline, output, ...options})
        console.log('Built local bridge archive:', output)
        return 0
    } catch (error) {
        console.error(error.message)
        return error instanceof UnsupportedBase ? UNSUPPORTED : 1
    }
}

if (require.main === module) main().then((code) => { process.exitCode = code })

module.exports = {build, main, UnsupportedBase, UNSUPPORTED}
