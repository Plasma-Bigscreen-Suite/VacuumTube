// The TV updater, the release's real build script and flatpak/install-bridge.sh together, on a
// real app.asar. Only flatpak and curl are fakes: `flatpak run` runs the build under Node instead
// of VacuumTube's own Electron, with /app mapped to the fake Flathub installation.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {asar, sandbox, systemApp, release, ASAR, REPO_ROOT} = require('../support/stubs')

const UPDATER = path.join(REPO_ROOT, 'bigscreen/update/vacuumtube-bridge-update')
const OWN = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json')))

// Flathub's VacuumTube as installed: upstream src/ and the production dependencies.
async function flathub(box, {commit, version = OWN.version}) {
    const location = systemApp(box, {commit, version})
    const app = path.join(box.root, 'flathub-files', commit)
    const files = {'package.json': JSON.stringify({name: 'vacuumtube', version, main: 'src/index.js', dependencies: OWN.dependencies}),
        'src/index.js': `// upstream ${version}`, 'node_modules/chokidar/index.js': 'module.exports = {}'}
    for (const [name, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(app, name)), {recursive: true})
        fs.writeFileSync(path.join(app, name), content)
    }
    await asar.createPackage(app, path.join(location, ASAR))
}

test('a release is built on Flathub\'s archive, installed, and refused for another Flathub version', async (t) => {
    const box = sandbox(t, {run: {exit: 0}})
    await flathub(box, {commit: 'flathub-1'})
    release(box, 'v100.0.0')

    const first = box.run(UPDATER)
    assert.equal(first.status, 0, first.stderr)
    const installed = path.join(box.read().user.location, ASAR)
    const read = (name) => asar.extractFile(installed, name)
    assert.deepEqual(read('src/bridge-control.js'), fs.readFileSync(path.join(REPO_ROOT, 'src/bridge-control.js')))
    assert.deepEqual(read('src/index.js'), fs.readFileSync(path.join(REPO_ROOT, 'src/index.js')))
    assert.equal(read('node_modules/chokidar/index.js').toString(), 'module.exports = {}')
    assert.equal(JSON.parse(read('package.json')).version, OWN.version)

    // Flathub moves to a version this release was not made for: the working build stays.
    await flathub(box, {commit: 'flathub-2', version: '99.0.0'})
    const before = fs.readFileSync(installed)
    const refused = box.run(UPDATER)
    assert.equal(refused.status, 0, refused.stderr)
    assert.equal(refused.stderr, `The installed VacuumTube is 99.0.0; this bridge is for ${OWN.version}\n`)
    assert.match(refused.stdout, /does not support Flathub's VacuumTube 99\.0\.0; the current build stays/)
    assert.deepEqual(fs.readFileSync(path.join(box.read().user.location, ASAR)), before)
    assert.equal(box.read().exports.length, 1)
})
