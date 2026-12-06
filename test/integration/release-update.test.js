// What CI releases is what the TV installs: bigscreen/update/make-release.sh builds the release
// files of this tree, the fake curl serves them, and the updater checks them, unpacks the
// tarball and runs its build script with only the node_modules the tarball brings.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {spawnSync} = require('node:child_process')
const {asar, sandbox, systemApp, serve, ASAR, REPO_ROOT} = require('../support/stubs')

const UPDATER = path.join(REPO_ROOT, 'bigscreen/update/vacuumtube-bridge-update')
const MAKE_RELEASE = path.join(REPO_ROOT, 'bigscreen/update/make-release.sh')
const OWN = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json')))

test('the released overlay builds on Flathub\'s archive and is installed for the user', async (t) => {
    const box = sandbox(t)
    const location = systemApp(box, {commit: 'flathub-1', version: OWN.version})
    const app = path.join(box.root, 'flathub-files')
    const files = {'package.json': JSON.stringify({name: 'vacuumtube', version: OWN.version, main: 'src/index.js', dependencies: OWN.dependencies}),
        'src/index.js': '// upstream', 'node_modules/chokidar/index.js': 'module.exports = {}'}
    for (const [name, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(app, name)), {recursive: true})
        fs.writeFileSync(path.join(app, name), content)
    }
    await asar.createPackage(app, path.join(location, ASAR))

    const dist = path.join(box.root, 'dist')
    const made = spawnSync('/bin/sh', [MAKE_RELEASE, '100.0.0', dist], {encoding: 'utf8'})
    assert.equal(made.status, 0, made.stderr)
    serve(box, 'v100.0.0', dist)

    // The installer as piped from curl takes the released updater after checking it.
    const installed = box.run('-s', [], {input: fs.readFileSync(path.join(dist, 'install.sh'))})
    assert.equal(installed.status, 0, installed.stderr)
    const updater = path.join(box.home, '.local/bin/vacuumtube-bridge-update')
    assert.deepEqual(fs.readFileSync(updater), fs.readFileSync(UPDATER))

    const result = box.run(updater, [], {env: {NODE_PATH: ''}})
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /Installed VacuumTube .* with Bigscreen Bridge v100\.0\.0\./)
    const archive = path.join(box.read().user.location, ASAR)
    assert.deepEqual(asar.extractFile(archive, 'src/bridge-control.js'), fs.readFileSync(path.join(REPO_ROOT, 'src/bridge-control.js')))
    assert.deepEqual(asar.extractFile(archive, 'locale/en.json'), fs.readFileSync(path.join(REPO_ROOT, 'locale/en.json')))
    assert.equal(asar.extractFile(archive, 'node_modules/chokidar/index.js').toString(), 'module.exports = {}')
})
