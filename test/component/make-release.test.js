// bigscreen/update/make-release.sh on this tree: the files CI attaches to a release.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {spawnSync} = require('node:child_process')
const {sha256, REPO_ROOT} = require('../support/stubs')

const SCRIPT = path.join(REPO_ROOT, 'bigscreen/update/make-release.sh')

function folder(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-release-'))
    t.after(() => fs.rmSync(directory, {recursive: true, force: true}))
    return directory
}

function run(args, env = {}) {
    return spawnSync('/bin/sh', [SCRIPT, ...args], {encoding: 'utf8', env: {...process.env, ...env}})
}

function list(directory, prefix = '') {
    return fs.readdirSync(directory, {withFileTypes: true}).flatMap((entry) => {
        const name = path.posix.join(prefix, entry.name)
        return entry.isDirectory() ? list(path.join(directory, entry.name), name) : [name]
    })
}

test('a release holds the overlay tarball, the updater, the installer and their SHA256SUMS', (t) => {
    const out = path.join(folder(t), 'dist')
    const result = run(['100.2.3', out])
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, `Release files of Bigscreen Bridge 100.2.3 in ${out}\n`)
    assert.deepEqual(fs.readdirSync(out).sort(), ['SHA256SUMS', 'install.sh', 'vacuumtube-bridge-100.2.3.tar.gz', 'vacuumtube-bridge-update'])
    assert.deepEqual(fs.readFileSync(path.join(out, 'vacuumtube-bridge-update')), fs.readFileSync(path.join(REPO_ROOT, 'bigscreen/update/vacuumtube-bridge-update')))
    assert.deepEqual(fs.readFileSync(path.join(out, 'install.sh')), fs.readFileSync(path.join(REPO_ROOT, 'bigscreen/update/install.sh')))
    assert.equal(fs.statSync(path.join(out, 'vacuumtube-bridge-update')).mode & 0o111, 0o111)
    const sums = fs.readFileSync(path.join(out, 'SHA256SUMS'), 'utf8')
    assert.equal(sums, ['vacuumtube-bridge-100.2.3.tar.gz', 'vacuumtube-bridge-update', 'install.sh']
        .map((name) => `${sha256(path.join(out, name))}  ${name}\n`).join(''))

    const unpacked = folder(t)
    const tar = spawnSync('tar', ['-xzf', path.join(out, 'vacuumtube-bridge-100.2.3.tar.gz'), '-C', unpacked], {encoding: 'utf8'})
    assert.equal(tar.status, 0, tar.stderr)
    assert.deepEqual(fs.readdirSync(unpacked), ['vacuumtube-bridge-100.2.3'])
    const tree = path.join(unpacked, 'vacuumtube-bridge-100.2.3')
    const files = list(tree)
    // package.json stays upstream's: its version names the VacuumTube the overlay is made for.
    for (const name of ['package.json', 'scripts/build-bridge-asar.cjs', 'flatpak/install-bridge.sh',
        ...list(path.join(REPO_ROOT, 'src'), 'src'), ...list(path.join(REPO_ROOT, 'assets'), 'assets'),
        ...list(path.join(REPO_ROOT, 'locale'), 'locale')]) {
        assert.deepEqual(fs.readFileSync(path.join(tree, name)), fs.readFileSync(path.join(REPO_ROOT, name)), name)
    }
    // The build's one dependency with what it needs at run time, and none of the development tools.
    const modules = fs.readdirSync(path.join(tree, 'node_modules'))
    assert.ok(files.includes('node_modules/@electron/asar/package.json'))
    for (const name of ['glob', 'minimatch']) assert.ok(modules.includes(name), name)
    for (const name of ['c8', 'eslint', 'globals', '@eslint']) assert.equal(modules.includes(name), false, name)
    assert.equal(files.some((name) => name.startsWith('test/') || name.startsWith('bigscreen/')), false)
})

test('the version must be MAJOR.MINOR.PATCH and both arguments are needed', (t) => {
    const out = path.join(folder(t), 'dist')
    for (const version of ['v100.0.0', '100.0', '100.0.0-rc1', '']) {
        const result = run([version, out])
        assert.equal(result.status, 1, version)
        assert.equal(result.stderr, 'Usage: make-release.sh MAJOR.MINOR.PATCH output-folder\n')
    }
    assert.equal(run(['100.0.0']).status, 1)
    assert.equal(fs.existsSync(out), false)
})

test('without the tooling installed it fails instead of releasing an overlay that cannot build', (t) => {
    const out = path.join(folder(t), 'dist')
    const bin = folder(t)
    fs.writeFileSync(path.join(bin, 'npm'), '#!/bin/sh\necho "npm error missing: @electron/asar@4.3.4" >&2\nexit 1\n', {mode: 0o755})
    const result = run(['100.0.0', out], {PATH: `${bin}:${process.env.PATH}`})
    assert.equal(result.status, 1)
    assert.equal(result.stderr, 'npm error missing: @electron/asar@4.3.4\n'
        + 'The build tools are not installed: run npm ci --prefix bigscreen/tooling first.\n')
    assert.equal(fs.existsSync(out), false)
})
