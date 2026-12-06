// scripts/build-bridge-asar.cjs with the real @electron/asar on archives in a temporary folder.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {spawnSync} = require('node:child_process')
const {asar, REPO_ROOT, TOOLING_MODULES} = require('../support/stubs')

const SCRIPT = path.join(REPO_ROOT, 'scripts/build-bridge-asar.cjs')
const {build, main, UNSUPPORTED} = require(SCRIPT)
const DEPENDENCIES = {chokidar: '^6.0.0', 'string-argv': '^0.3.2'}

function folder(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-asar-'))
    t.after(() => fs.rmSync(directory, {recursive: true, force: true}))
    return directory
}

function write(root, files) {
    for (const [name, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(root, name)), {recursive: true})
        fs.writeFileSync(path.join(root, name), content)
    }
}

// An installed app.asar and a bridge tree for the same VacuumTube version.
async function setup(t, {installed = {version: '2.1.2', dependencies: DEPENDENCIES}, source = installed} = {}) {
    const directory = folder(t)
    const app = path.join(directory, 'app')
    write(app, {'package.json': JSON.stringify(installed), 'src/index.js': 'upstream main', 'src/removed.js': 'only upstream',
        'node_modules/chokidar/index.js': 'dependency', 'assets/icon.png': 'old icon'})
    const baseline = path.join(directory, 'installed.asar')
    await asar.createPackage(app, baseline)
    const root = path.join(directory, 'bridge')
    write(root, {'package.json': JSON.stringify(source), 'src/index.js': 'bridge main', 'src/bridge-control.js': 'control',
        'src/preload/util/bigscreen-runtime.js': 'runtime', 'assets/icon.png': 'new icon'})
    return {directory, baseline, root, output: path.join(directory, 'out', 'app.asar')}
}

function entries(archive) {
    return asar.listPackage(archive).map((name) => name.replaceAll('\\', '/')).sort()
}

test('the archive keeps the installed dependencies and takes src/, assets/ and locale/ from the bridge', async (t) => {
    const paths = await setup(t)
    fs.mkdirSync(path.dirname(paths.output))
    write(paths.root, {'locale/en.json': '{}'})
    await build({...paths, asar})
    const read = (name) => asar.extractFile(paths.output, name).toString()
    assert.equal(read('src/index.js'), 'bridge main')
    assert.equal(read('src/preload/util/bigscreen-runtime.js'), 'runtime')
    assert.equal(read('node_modules/chokidar/index.js'), 'dependency')
    assert.equal(read('assets/icon.png'), 'new icon')
    assert.equal(read('locale/en.json'), '{}')
    assert.equal(entries(paths.output).includes('/src/removed.js'), false)
    assert.deepEqual(fs.readdirSync(path.dirname(paths.output)), ['app.asar'])
})

test('a bridge tree without assets or locale keeps the installed ones', async (t) => {
    const paths = await setup(t)
    fs.mkdirSync(path.dirname(paths.output))
    fs.rmSync(path.join(paths.root, 'assets'), {recursive: true})
    await build({...paths, asar})
    assert.equal(asar.extractFile(paths.output, 'assets/icon.png').toString(), 'old icon')
})

test('another installed version or other dependencies are refused with status 3 and nothing written', async (t) => {
    const version = await setup(t, {source: {version: '2.1.3', dependencies: DEPENDENCIES}})
    const logged = t.mock.method(console, 'error', () => {})
    assert.equal(await main([version.baseline, version.output], {root: version.root, asar}), UNSUPPORTED)
    assert.equal(logged.mock.calls[0].arguments[0], 'The installed VacuumTube is 2.1.2; this bridge is for 2.1.3')

    const dependencies = await setup(t, {source: {version: '2.1.2', dependencies: {...DEPENDENCIES, extra: '1.0.0'}}})
    assert.equal(await main([dependencies.baseline, dependencies.output], {root: dependencies.root, asar}), UNSUPPORTED)
    assert.equal(logged.mock.calls[1].arguments[0], 'The installed VacuumTube 2.1.2 has other dependencies than this bridge')

    const none = await setup(t, {installed: {version: '2.1.2'}, source: {version: '2.1.2', dependencies: {}}})
    fs.mkdirSync(path.dirname(none.output))
    assert.equal(await main([none.baseline, none.output], {root: none.root, asar}), 0)
    assert.equal(fs.existsSync(version.output) || fs.existsSync(dependencies.output), false)
})

test('dependency order does not matter', async (t) => {
    const paths = await setup(t, {source: {version: '2.1.2', dependencies: {'string-argv': '^0.3.2', chokidar: '^6.0.0'}}})
    fs.mkdirSync(path.dirname(paths.output))
    await build({...paths, asar})
    assert.equal(fs.existsSync(paths.output), true)
})

test('an archive that does not read back as built is discarded', async (t) => {
    const paths = await setup(t)
    fs.mkdirSync(path.dirname(paths.output))
    fs.writeFileSync(paths.output, 'previous build')
    const damaged = {...asar, extractFile: (archive, name) => archive === paths.baseline ? asar.extractFile(archive, name) : Buffer.from('other')}
    t.mock.method(console, 'error', () => {})
    assert.equal(await main([paths.baseline, paths.output], {root: paths.root, asar: damaged}), 1)
    assert.match(console.error.mock.calls[0].arguments[0], /^The new archive does not hold src\//)
    assert.deepEqual(fs.readdirSync(path.dirname(paths.output)), ['app.asar'])
    assert.equal(fs.readFileSync(paths.output, 'utf8'), 'previous build')
})

test('without both paths it prints the usage and fails', async (t) => {
    const logged = t.mock.method(console, 'error', () => {})
    assert.equal(await main([]), 1)
    assert.equal(logged.mock.calls[0].arguments[0], 'Usage: build-bridge-asar.cjs installed-app.asar output.asar')
})

test('run as a program it builds from this tree and reports the result', async (t) => {
    const directory = folder(t)
    const app = path.join(directory, 'app')
    const own = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json')))
    write(app, {'package.json': JSON.stringify({version: own.version, dependencies: own.dependencies}), 'src/index.js': 'upstream'})
    const baseline = path.join(directory, 'installed.asar')
    await asar.createPackage(app, baseline)
    const output = path.join(directory, 'app.asar')
    const env = {...process.env, NODE_PATH: TOOLING_MODULES}
    const built = spawnSync(process.execPath, [SCRIPT, baseline, output], {env, encoding: 'utf8'})
    assert.equal(built.status, 0, built.stderr)
    assert.equal(built.stdout, `Built local bridge archive: ${output}\n`)
    assert.deepEqual(asar.extractFile(output, 'src/bridge-control.js'), fs.readFileSync(path.join(REPO_ROOT, 'src/bridge-control.js')))

    write(app, {'package.json': JSON.stringify({version: '0.0.1', dependencies: own.dependencies})})
    await asar.createPackage(app, baseline)
    const refused = spawnSync(process.execPath, [SCRIPT, baseline, output + '2'], {env, encoding: 'utf8'})
    assert.equal(refused.status, UNSUPPORTED)
    assert.equal(refused.stderr, `The installed VacuumTube is 0.0.1; this bridge is for ${own.version}\n`)
})
