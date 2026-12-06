// flatpak/install-bridge.sh and bigscreen/update/install.sh with fake flatpak, curl and systemctl.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {sandbox, systemApp, release, APP, ASAR, REPO_ROOT} = require('../support/stubs')

const INSTALL_BRIDGE = path.join(REPO_ROOT, 'flatpak/install-bridge.sh')
const INSTALL = path.join(REPO_ROOT, 'bigscreen/update/install.sh')
const UPDATER = path.join(REPO_ROOT, 'bigscreen/update/vacuumtube-bridge-update')

function bridgeBox(t) {
    const box = sandbox(t)
    systemApp(box)
    const archive = path.join(box.root, 'bridge.asar')
    fs.writeFileSync(archive, 'bridge archive')
    return {box, archive, stage: path.join(box.home, '.cache/vacuumtube-bridge-build')}
}

test('install-bridge.sh builds on a copy of Flathub\'s files, exports it and installs it for the user', (t) => {
    const {box, archive, stage} = bridgeBox(t)
    const result = box.run(INSTALL_BRIDGE, [archive])
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, 'Installed the development build. Restart only the VacuumTube main process to load it.\n')
    const commands = box.calls('flatpak').map(([command]) => command)
    assert.deepEqual(commands, ['info', 'info', 'info', 'build-init', 'info', 'build-finish', 'build-export', 'remotes', 'remote-add', 'install'])
    assert.deepEqual(box.calls('flatpak').find(([command]) => command === 'build-init'),
        ['build-init', path.join(stage, 'app'), APP, 'org.freedesktop.Sdk', 'org.freedesktop.Platform', '26.08'])
    assert.equal(fs.readFileSync(path.join(stage, 'base-commit'), 'utf8'), 'flathub-1\n')
    assert.equal(fs.readFileSync(path.join(stage, 'app', ASAR), 'utf8'), 'bridge archive')
    assert.equal(fs.readFileSync(path.join(stage, 'app/files/bin/vacuumtube/vacuumtube'), 'utf8'), 'electron')
    const finish = box.calls('flatpak').find(([command]) => command === 'build-finish')
    assert.ok(finish.includes('--filesystem=xdg-run/bigscreen-bridge:create'))
    assert.deepEqual(box.calls('flatpak').at(-1), ['install', '--user', '--reinstall', '-y', '--noninteractive', 'bigscreen-vacuumtube', `${APP}//stable`])
    assert.equal(fs.readFileSync(path.join(box.read().user.location, ASAR), 'utf8'), 'bridge archive')
})

test('install-bridge.sh reuses its build folder until Flathub updates VacuumTube', (t) => {
    const {box, archive, stage} = bridgeBox(t)
    assert.equal(box.run(INSTALL_BRIDGE, [archive]).status, 0)
    fs.writeFileSync(path.join(stage, 'app/files/marker'), 'kept')
    assert.equal(box.run(INSTALL_BRIDGE, [archive]).status, 0)
    assert.equal(fs.existsSync(path.join(stage, 'app/files/marker')), true)
    assert.equal(box.calls('flatpak').filter(([command]) => ['build-init', 'build-finish'].includes(command)).length, 2)
    systemApp(box, {commit: 'flathub-2'})
    assert.equal(box.run(INSTALL_BRIDGE, [archive]).status, 0)
    assert.equal(fs.existsSync(path.join(stage, 'app/files/marker')), false)
    assert.equal(fs.readFileSync(path.join(stage, 'base-commit'), 'utf8'), 'flathub-2\n')
    assert.equal(box.calls('flatpak').filter(([command]) => command === 'build-init').length, 2)
})

test('install-bridge.sh builds on the runtime that Flathub\'s VacuumTube uses', (t) => {
    const {box, archive} = bridgeBox(t)
    systemApp(box, {commit: 'flathub-2', branch: '27.08'})
    assert.equal(box.run(INSTALL_BRIDGE, [archive]).status, 0)
    assert.deepEqual(box.calls('flatpak').find(([command]) => command === 'build-init').slice(2),
        [APP, 'org.freedesktop.Sdk', 'org.freedesktop.Platform', '27.08'])
})

test('install-bridge.sh leaves a remote that points elsewhere alone', (t) => {
    const {box, archive} = bridgeBox(t)
    box.update((state) => { state.remotes['bigscreen-vacuumtube'] = 'https://example.invalid/repo' })
    const result = box.run(INSTALL_BRIDGE, [archive])
    assert.equal(result.status, 1)
    assert.equal(result.stderr, 'The development remote already points elsewhere; leaving it unchanged.\n')
    assert.equal(box.read().user, null)
})

test('install-bridge.sh needs the archive', (t) => {
    const {box} = bridgeBox(t)
    const result = box.run(INSTALL_BRIDGE)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Pass the bridge app\.asar/)
    assert.deepEqual(box.read().calls, [])
})

function installBox(t) {
    const box = sandbox(t)
    systemApp(box)
    const units = path.join(box.home, '.config/systemd/user')
    const bin = path.join(box.home, '.local/bin/vacuumtube-bridge-update')
    return {box, units, bin}
}

test('install.sh from a checkout installs the updater and a daily timer', (t) => {
    const {box, units, bin} = installBox(t)
    const result = box.run(INSTALL)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, 'Bigscreen Bridge auto-update installed: it checks once a day.\n'
        + `Update now: ${bin}    Log: journalctl --user -u vacuumtube-bridge-update\n`)
    assert.deepEqual(fs.readFileSync(bin), fs.readFileSync(UPDATER))
    assert.equal(fs.statSync(bin).mode & 0o777, 0o755)
    const service = fs.readFileSync(path.join(units, 'vacuumtube-bridge-update.service'), 'utf8')
    assert.match(service, new RegExp(`^ExecStart=${bin}$`, 'm'))
    assert.match(service, /^Type=oneshot$/m)
    assert.match(service, /^Restart=on-failure$/m)
    const timer = fs.readFileSync(path.join(units, 'vacuumtube-bridge-update.timer'), 'utf8')
    assert.match(timer, /^OnCalendar=\*-\*-\* 04:45:00$/m)
    assert.match(timer, /^Persistent=true$/m)
    assert.deepEqual(box.calls('systemctl'), [['--user', 'daemon-reload'], ['--user', 'enable', '--now', 'vacuumtube-bridge-update.timer']])
    assert.deepEqual(box.calls('curl'), [])
})

test('install.sh piped from curl installs the updater of the latest release after checking it', (t) => {
    const {box, bin} = installBox(t)
    release(box, 'v100.2.0', {updater: 'echo released\n'})
    const piped = () => box.run('-s', [], {input: fs.readFileSync(INSTALL)})
    const result = piped()
    assert.equal(result.status, 0, result.stderr)
    assert.equal(fs.readFileSync(bin, 'utf8'), 'echo released\n')
    assert.deepEqual(box.calls('curl').map((args) => args.at(-1).split('/').pop()), ['latest', 'vacuumtube-bridge-update', 'SHA256SUMS'])
    assert.deepEqual(fs.readdirSync(box.root).filter((name) => name.startsWith('vacuumtube-bridge.')), [])
})

test('install.sh refuses an updater that does not match the release', (t) => {
    const {box, bin} = installBox(t)
    release(box, 'v100.2.0', {sums: `${'1'.repeat(64)}  vacuumtube-bridge-update\n`})
    const result = box.run('-s', [], {input: fs.readFileSync(INSTALL)})
    assert.equal(result.status, 1)
    assert.equal(result.stderr, 'The updater does not match the release\'s SHA256SUMS; not installing it.\n')
    assert.equal(fs.existsSync(bin), false)
    assert.deepEqual(box.calls('systemctl'), [])
})

test('install.sh piped from curl fails without a release to download', (t) => {
    const {box} = installBox(t)
    const offline = box.run('-s', [], {input: fs.readFileSync(INSTALL)})
    assert.equal(offline.status, 1)
    assert.equal(offline.stderr, 'Cannot find the latest release of Plasma-Bigscreen-Suite/VacuumTube. Is this computer online?\n')
    release(box, 'v100.2.0')
    box.update((state) => { state.downloads = {} })
    const missing = box.run('-s', [], {input: fs.readFileSync(INSTALL)})
    assert.equal(missing.status, 1)
    assert.equal(missing.stderr, 'Cannot download vacuumtube-bridge-update of release v100.2.0.\n')
})

test('install.sh needs Flathub\'s VacuumTube and its tools', (t) => {
    const {box} = installBox(t)
    box.update((state) => { state.system = null })
    const result = box.run(INSTALL)
    assert.equal(result.status, 1)
    assert.equal(result.stderr, `Install VacuumTube from Flathub for the whole system first: flatpak install --system flathub ${APP}\n`)
    const tools = box.run(INSTALL, [], {env: {PATH: box.bin}})
    assert.equal(tools.status, 1)
    assert.equal(tools.stderr, 'install.sh needs sha256sum.\n')
})

test('install.sh --remove takes the updater, its state and the bridge build away', (t) => {
    const {box, units, bin} = installBox(t)
    assert.equal(box.run(INSTALL).status, 0)
    const archive = path.join(box.root, 'bridge.asar')
    fs.writeFileSync(archive, 'bridge archive')
    assert.equal(box.run(INSTALL_BRIDGE, [archive]).status, 0)
    fs.mkdirSync(path.join(box.home, '.local/state/vacuumtube-bridge'), {recursive: true})
    box.update((state) => { state.calls = [] })
    const result = box.run(INSTALL, ['--remove'])
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, 'Bigscreen Bridge auto-update removed; Flathub\'s VacuumTube runs again.\n')
    assert.deepEqual(box.calls('systemctl'), [['--user', 'disable', '--now', 'vacuumtube-bridge-update.timer'], ['--user', 'daemon-reload']])
    for (const file of [bin, path.join(units, 'vacuumtube-bridge-update.service'), path.join(units, 'vacuumtube-bridge-update.timer'),
        path.join(box.home, '.local/state/vacuumtube-bridge'), path.join(box.home, '.cache/vacuumtube-bridge-build')]) {
        assert.equal(fs.existsSync(file), false, file)
    }
    assert.equal(box.read().user, null)
    assert.deepEqual(box.read().remotes, {})
    assert.ok(box.read().system)
})

test('install.sh --remove keeps a user VacuumTube from another remote and works without systemd', (t) => {
    const {box} = installBox(t)
    box.update((state) => { state.user = {commit: 'other', location: '/nowhere', origin: 'flathub'}; state.systemctlFails = true })
    const result = box.run(INSTALL, ['--remove'])
    assert.equal(result.status, 0, result.stderr)
    assert.equal(box.read().user.origin, 'flathub')
    assert.equal(box.calls('flatpak').some(([command]) => command === 'uninstall'), false)
})
