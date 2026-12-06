// bigscreen/update/vacuumtube-bridge-update with fake flatpak and curl. The build itself is
// replaced by copying a prepared archive; flatpak/install-bridge.sh from the release is real.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {sandbox, systemApp, release, APP, ASAR, REPO_ROOT} = require('../support/stubs')

const UPDATER = path.join(REPO_ROOT, 'bigscreen/update/vacuumtube-bridge-update')

function setup(t, {built = 'bridge archive 1'} = {}) {
    const box = sandbox(t)
    systemApp(box)
    release(box, 'v100.0.0')
    const archive = path.join(box.root, 'built.asar')
    fs.writeFileSync(archive, built)
    box.update((state) => { state.run = {exit: 0, copy: archive} })
    box.updater = () => box.run(UPDATER)
    box.installedArchive = () => fs.readFileSync(path.join(box.read().user.location, ASAR), 'utf8')
    box.stateFile = (name) => fs.readFileSync(path.join(box.home, '.local/state/vacuumtube-bridge', name), 'utf8')
    box.rebuild = (content) => fs.writeFileSync(archive, content)
    return box
}

test('a first run builds the latest release on Flathub\'s VacuumTube and installs it for the user', (t) => {
    const box = setup(t)
    const result = box.updater()
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /^Building Bigscreen Bridge v100\.0\.0 for Flathub's VacuumTube 2\.1\.2\.\n/m)
    assert.match(result.stdout, /Installed VacuumTube 2\.1\.2 with Bigscreen Bridge v100\.0\.0\. It is used the next time VacuumTube starts\.\n$/)
    const work = path.join(box.home, '.cache/vacuumtube-bridge-build/update')
    const run = box.calls('flatpak').find(([command]) => command === 'run')
    assert.deepEqual(run, ['run', '--system', '--command=/app/bin/vacuumtube/vacuumtube', '--env=ELECTRON_RUN_AS_NODE=1',
        `--filesystem=${work}`, APP, `${work}/release/scripts/build-bridge-asar.cjs`, '/app/bin/vacuumtube/resources/app.asar', `${work}/app.asar`])
    assert.equal(box.installedArchive(), 'bridge archive 1')
    assert.deepEqual(box.read().remotes, {'bigscreen-vacuumtube': `file://${box.home}/.cache/vacuumtube-bridge-build/repo`})
    assert.equal(box.stateFile('installed'), 'v100.0.0 flathub-1 export-1\n')
    assert.equal(fs.existsSync(work), false)
    assert.deepEqual(box.calls('curl').map((args) => args.at(-1).split('/').pop()),
        ['latest', 'vacuumtube-bridge-100.0.0.tar.gz', 'SHA256SUMS'])
})

test('nothing is downloaded or built while the release and Flathub\'s VacuumTube stay the same', (t) => {
    const box = setup(t)
    assert.equal(box.updater().status, 0)
    box.update((state) => { state.calls = [] })
    const result = box.updater()
    assert.equal(result.status, 0)
    assert.equal(result.stdout, 'VacuumTube 2.1.2 with Bigscreen Bridge v100.0.0 is up to date.\n')
    assert.equal(box.calls('curl').length, 1)
    assert.equal(box.calls('flatpak').some(([command]) => ['run', 'install'].includes(command)), false)
})

test('a Flathub update of VacuumTube is rebuilt on its new files', (t) => {
    const box = setup(t)
    assert.equal(box.updater().status, 0)
    systemApp(box, {commit: 'flathub-2', content: 'flathub archive 2'})
    box.rebuild('bridge archive 2')
    const result = box.updater()
    assert.equal(result.status, 0, result.stderr)
    assert.equal(box.installedArchive(), 'bridge archive 2')
    assert.equal(box.stateFile('installed'), 'v100.0.0 flathub-2 export-2\n')
    // install-bridge.sh started again from the new Flathub files.
    assert.equal(box.calls('flatpak').filter(([command]) => command === 'build-init').length, 2)
})

test('a new release is installed, and so is a removed user build', (t) => {
    const box = setup(t)
    assert.equal(box.updater().status, 0)
    release(box, 'v100.1.0')
    box.rebuild('bridge archive 2')
    assert.equal(box.updater().status, 0)
    assert.equal(box.stateFile('installed'), 'v100.1.0 flathub-1 export-2\n')
    box.update((state) => { state.user = null })
    assert.equal(box.updater().status, 0)
    assert.equal(box.stateFile('installed'), 'v100.1.0 flathub-1 export-3\n')
})

test('a release that does not support Flathub\'s VacuumTube changes nothing and is retried once Flathub moves', (t) => {
    const box = setup(t)
    assert.equal(box.updater().status, 0)
    release(box, 'v101.0.0')
    box.update((state) => { state.run.exit = 3 })
    const refused = box.updater()
    assert.equal(refused.status, 0)
    assert.match(refused.stdout, /Bigscreen Bridge v101\.0\.0 does not support Flathub's VacuumTube 2\.1\.2; the current build stays\. Trying again tomorrow\.\n$/)
    assert.equal(box.installedArchive(), 'bridge archive 1')
    assert.equal(box.stateFile('refused'), 'v101.0.0 flathub-1\n')

    box.update((state) => { state.calls = [] })
    const again = box.updater()
    assert.equal(again.status, 0)
    assert.equal(again.stdout, 'Bigscreen Bridge v101.0.0 still does not support Flathub\'s VacuumTube 2.1.2; trying again tomorrow.\n')
    assert.equal(box.calls('curl').length, 1)

    systemApp(box, {commit: 'flathub-2', version: '2.1.3'})
    box.update((state) => { state.run.exit = 0 })
    box.rebuild('bridge archive 2')
    assert.equal(box.updater().status, 0)
    assert.equal(box.installedArchive(), 'bridge archive 2')
    assert.equal(fs.existsSync(path.join(box.home, '.local/state/vacuumtube-bridge/refused')), false)
})

test('a failed build changes nothing and fails so that systemd tries again', (t) => {
    const box = setup(t)
    box.update((state) => { state.run.exit = 1 })
    const result = box.updater()
    assert.equal(result.status, 1)
    assert.equal(result.stderr, 'Building Bigscreen Bridge v100.0.0 failed (status 1); nothing was changed.\n')
    assert.equal(box.read().user, null)
    assert.equal(box.calls('flatpak').some(([command]) => command === 'build-init'), false)
})

test('a tarball that does not match SHA256SUMS is not used', (t) => {
    const box = setup(t)
    release(box, 'v100.0.0', {sums: `${'0'.repeat(64)}  vacuumtube-bridge-100.0.0.tar.gz\n`})
    const result = box.updater()
    assert.equal(result.status, 1)
    assert.equal(result.stderr, 'vacuumtube-bridge-100.0.0.tar.gz does not match the release\'s SHA256SUMS; not installing it.\n')
    assert.equal(box.calls('flatpak').some(([command]) => command === 'run'), false)
})

test('a release that cannot be found or downloaded fails', (t) => {
    const box = setup(t)
    box.update((state) => { state.downloads = {} })
    const missing = box.updater()
    assert.equal(missing.status, 1)
    assert.equal(missing.stderr, 'Cannot download release v100.0.0 of Plasma-Bigscreen-Suite/VacuumTube.\n')

    box.update((state) => { state.latest = null })
    const offline = box.updater()
    assert.equal(offline.status, 1)
    assert.equal(offline.stderr, 'Cannot find the latest release of Plasma-Bigscreen-Suite/VacuumTube (got \'\'). Is this computer online?\n')

    box.update((state) => { state.latest = 'https://github.com/Plasma-Bigscreen-Suite/VacuumTube/releases' })
    assert.equal(box.updater().status, 1)
    assert.equal(box.calls('flatpak').some(([command]) => command === 'run'), false)
})

test('without Flathub\'s VacuumTube there is nothing to do', (t) => {
    const box = setup(t)
    box.update((state) => { state.system = null })
    const result = box.updater()
    assert.equal(result.status, 0)
    assert.equal(result.stdout, 'VacuumTube is not installed from Flathub for the whole system; nothing to update.\n')
    assert.deepEqual(box.calls('curl'), [])
})

test('the tools it needs are checked first', (t) => {
    const box = setup(t)
    const result = box.run(UPDATER, [], {env: {PATH: box.bin}})
    assert.equal(result.status, 1)
    assert.equal(result.stderr, 'vacuumtube-bridge-update needs tar.\n')
    assert.deepEqual(box.read().calls, [])
})

test('a failed install goes back to the previous build', (t) => {
    const box = setup(t)
    assert.equal(box.updater().status, 0)
    release(box, 'v100.1.0')
    box.rebuild('bridge archive 2')
    box.update((state) => { state.failInstall = true })
    const result = box.updater()
    assert.equal(result.status, 1)
    assert.equal(result.stderr, 'Installing Bigscreen Bridge v100.1.0 failed; went back to the previous build.\n')
    assert.deepEqual(box.calls('flatpak').filter(([command]) => command === 'update').at(-1),
        ['update', '--user', '-y', '--noninteractive', '--commit=export-1', `${APP}//stable`])
    assert.equal(box.installedArchive(), 'bridge archive 1')
    assert.equal(box.stateFile('installed'), 'v100.0.0 flathub-1 export-1\n')
})

test('an installed archive that is not the one built is rolled back', (t) => {
    const box = setup(t)
    assert.equal(box.updater().status, 0)
    release(box, 'v100.1.0')
    box.update((state) => { state.corruptInstall = true })
    const result = box.updater()
    assert.equal(result.status, 1)
    assert.equal(result.stderr, 'The installed archive is not the one built for v100.1.0; went back to the previous build.\n')
    assert.equal(box.installedArchive(), 'bridge archive 1')
    assert.equal(box.read().user.commit, 'export-1')
})

test('a rollback that fails is reported', (t) => {
    const box = setup(t)
    assert.equal(box.updater().status, 0)
    release(box, 'v100.1.0')
    box.update((state) => { state.corruptInstall = true; state.failUpdate = true })
    const result = box.updater()
    assert.equal(result.status, 1)
    assert.equal(result.stderr, 'Could not go back to the previous build export-1.\n'
        + 'The installed archive is not the one built for v100.1.0; went back to the previous build.\n')
})

test('a first install that fails leaves Flathub\'s VacuumTube in charge', (t) => {
    const box = setup(t)
    box.update((state) => { state.corruptInstall = true })
    const result = box.updater()
    assert.equal(result.status, 1)
    assert.equal(box.read().user, null)
    assert.deepEqual(box.calls('flatpak').find(([command]) => command === 'uninstall'),
        ['uninstall', '--user', '-y', '--noninteractive', `${APP}//stable`])

    box.update((state) => { state.corruptInstall = false; state.failInstall = true })
    assert.equal(box.updater().status, 1)
    assert.equal(box.read().user, null)
    assert.equal(fs.existsSync(path.join(box.home, '.local/state/vacuumtube-bridge/installed')), false)
})
