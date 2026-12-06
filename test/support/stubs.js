// Fake `flatpak`, `curl` and `systemctl` for the shell scripts, driven by a JSON state file.
// Each sandbox has its own HOME and puts the fakes first on PATH, so no test reaches a real
// Flatpak installation, the network or the user's systemd.
//
// Run as `node stubs.js <tool> <args...>` by the wrappers that sandbox() writes.
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {spawnSync} = require('node:child_process')
const {createRequire} = require('node:module')

const REPO_ROOT = path.resolve(__dirname, '../..')
const TOOLING_MODULES = path.join(REPO_ROOT, 'bigscreen/tooling/node_modules')
const APP = 'rocks.shy.VacuumTube'
const RELEASES = 'https://github.com/Plasma-Bigscreen-Suite/VacuumTube/releases'
const ASAR = 'files/bin/vacuumtube/resources/app.asar'
// @electron/asar as the tooling package resolves it (it is an ES module with `exports`).
const asar = createRequire(path.join(TOOLING_MODULES, '../package.json'))('@electron/asar')

function sandbox(t, initial = {}) {
    const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'vt-sh-'))
    t.after(() => fs.rmSync(root, {recursive: true, force: true}))
    const home = path.join(root, 'home')
    const bin = path.join(root, 'bin')
    fs.mkdirSync(home)
    fs.mkdirSync(bin)
    for (const tool of ['flatpak', 'curl', 'systemctl']) {
        fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\nexec '${process.execPath}' '${__filename}' ${tool} "$@"\n`, {mode: 0o755})
    }
    const stateFile = path.join(root, 'state.json')
    const write = (value) => fs.writeFileSync(stateFile, JSON.stringify(value, null, 1))
    const read = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'))
    write({calls: [], system: null, user: null, remotes: {}, exports: [], latest: null, downloads: {}, run: {exit: 0}, ...initial})
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('XDG_')))
    Object.assign(env, {PATH: `${bin}:${process.env.PATH}`, HOME: home, FAKE_STATE: stateFile, TMPDIR: root})
    return {
        root, home, bin, env, read,
        update(change) { const state = read(); change(state); write(state) },
        calls: (tool) => read().calls.filter((call) => call[0] === tool).map((call) => call.slice(1)),
        run(script, args = [], options = {}) {
            const result = spawnSync('/bin/sh', [script, ...args], {env: {...env, ...options.env}, encoding: 'utf8', cwd: options.cwd || root, input: options.input})
            return {status: result.status, stdout: result.stdout, stderr: result.stderr}
        }
    }
}

function sha256(file) {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

// Flathub's VacuumTube: a system installation whose app.asar holds `content`.
function systemApp(box, {commit = 'flathub-1', version = '2.1.2', content = 'flathub archive', branch = '26.08'} = {}) {
    const location = path.join(box.root, 'system', commit)
    fs.mkdirSync(path.dirname(path.join(location, ASAR)), {recursive: true})
    fs.writeFileSync(path.join(location, ASAR), content)
    fs.writeFileSync(path.join(location, 'files/bin/vacuumtube/vacuumtube'), 'electron', {mode: 0o555})
    const runtime = `org.freedesktop.Platform/x86_64/${branch}`
    const sdk = `org.freedesktop.Sdk/x86_64/${branch}`
    box.update((state) => { state.system = {commit, version, location, runtime, sdk} })
    return location
}

// A release as CI publishes it: the overlay tarball of this tree, the updater and SHA256SUMS.
function release(box, tag = 'v100.0.0', {sums, updater: updaterText} = {}) {
    const version = tag.slice(1)
    const name = `vacuumtube-bridge-${version}`
    const directory = path.join(box.root, 'release', tag)
    const stage = path.join(directory, name)
    fs.rmSync(directory, {recursive: true, force: true})
    fs.mkdirSync(path.join(stage, 'scripts'), {recursive: true})
    fs.mkdirSync(path.join(stage, 'flatpak'))
    for (const file of ['package.json', 'scripts/build-bridge-asar.cjs', 'flatpak/install-bridge.sh']) {
        fs.copyFileSync(path.join(REPO_ROOT, file), path.join(stage, file))
    }
    fs.cpSync(path.join(REPO_ROOT, 'src'), path.join(stage, 'src'), {recursive: true})
    fs.symlinkSync(TOOLING_MODULES, path.join(stage, 'node_modules'))
    const tarball = path.join(directory, name + '.tar.gz')
    const tar = spawnSync('tar', ['-czf', tarball, '-C', directory, name])
    if (tar.status !== 0) throw new Error('tar failed: ' + tar.stderr)
    const updater = path.join(directory, 'vacuumtube-bridge-update')
    if (updaterText === undefined) fs.copyFileSync(path.join(REPO_ROOT, 'bigscreen/update/vacuumtube-bridge-update'), updater)
    else fs.writeFileSync(updater, updaterText)
    const sumsFile = path.join(directory, 'SHA256SUMS')
    fs.writeFileSync(sumsFile, sums ?? `${sha256(tarball)}  ${name}.tar.gz\n${sha256(updater)}  vacuumtube-bridge-update\n`)
    box.update((state) => {
        state.latest = `${RELEASES}/tag/${tag}`
        for (const file of [tarball, updater, sumsFile]) state.downloads[`${RELEASES}/download/${tag}/${path.basename(file)}`] = file
    })
    return {tarball, updater, sums: sumsFile, name}
}

// Serves every file of `directory` (as bigscreen/update/make-release.sh writes them) as release `tag`.
function serve(box, tag, directory) {
    box.update((state) => {
        state.latest = `${RELEASES}/tag/${tag}`
        for (const name of fs.readdirSync(directory)) state.downloads[`${RELEASES}/download/${tag}/${name}`] = path.join(directory, name)
    })
}

// ---- the fakes themselves ----

function option(args, name) {
    const found = args.find((arg) => arg.startsWith(`--${name}=`))
    return found && found.slice(name.length + 3)
}

function positional(args) {
    return args.filter((arg) => !arg.startsWith('-'))
}

function deploy(state, commit, origin, corrupt = false) {
    const location = path.join(process.env.HOME, '.local/share/flatpak/app', APP, commit)
    fs.mkdirSync(path.dirname(path.join(location, ASAR)), {recursive: true})
    const source = state.exports.find((item) => item.commit === commit)
    fs.writeFileSync(path.join(location, ASAR), corrupt ? 'corrupt' : fs.readFileSync(source.archive))
    state.user = {commit, location, origin}
}

const fakes = {
    flatpak(state, args) {
        const [command, ...rest] = args
        const where = rest.includes('--user') ? 'user' : 'system'
        const words = positional(rest)
        switch (command) {
        case 'info': {
            const app = state[where]
            if (!app) return 1
            if (rest.includes('--show-commit')) console.log(app.commit)
            else if (rest.includes('--show-location')) console.log(app.location)
            else if (rest.includes('--show-origin')) console.log(app.origin)
            else if (rest.includes('--show-runtime')) console.log(app.runtime)
            else if (rest.includes('--show-sdk')) console.log(app.sdk)
            else console.log(`\nVacuumTube - Watch YouTube\n\n          ID: ${APP}\n     Version: ${app.version}\n      Commit: ${app.commit}`)
            return 0
        }
        case 'run': {
            if (state.run.exit !== 0) return state.run.exit
            const [, script, baseline, output] = words
            const mapped = baseline.replace(/^\/app\//, state.system.location + '/files/')
            if (state.run.copy) { fs.copyFileSync(state.run.copy, output); return 0 }
            const child = spawnSync(process.execPath, [script, mapped, output], {stdio: 'inherit'})
            return child.status
        }
        case 'build-init':
            fs.mkdirSync(path.join(words[0], 'files'), {recursive: true})
            fs.writeFileSync(path.join(words[0], 'metadata'), `[Application]\nname=${words[1]}\nruntime=${words[3]}\nsdk=${words[2]}\n`)
            return 0
        case 'build-finish':
            fs.appendFileSync(path.join(words[0], 'metadata'), `command=${option(rest, 'command')}\n`)
            return 0
        case 'build-export': {
            const commit = `export-${state.exports.length + 1}`
            const archive = path.join(words[0], 'objects', commit)
            fs.mkdirSync(path.dirname(archive), {recursive: true})
            fs.copyFileSync(path.join(words[1], ASAR), archive)
            state.exports.push({commit, archive})
            return 0
        }
        case 'remotes':
            for (const [name, url] of Object.entries(state.remotes)) console.log(`${name}\t${url}`)
            return 0
        case 'remote-add':
            state.remotes[words[0]] ??= words[1]
            return 0
        case 'remote-delete':
            if (!state.remotes[words[0]]) return 1
            delete state.remotes[words[0]]
            return 0
        case 'install':
            if (state.failInstall) return 1
            deploy(state, state.exports.at(-1).commit, words[0], state.corruptInstall)
            return 0
        case 'update':
            if (state.failUpdate) return 1
            deploy(state, option(rest, 'commit'), 'bigscreen-vacuumtube')
            return 0
        case 'uninstall':
            if (!state.user) return 1
            state.user = null
            return 0
        }
        console.error(`fake flatpak: unexpected ${args.join(' ')}`)
        return 64
    },
    curl(state, args) {
        const url = positional(args).find((arg) => arg.startsWith('https://'))
        const output = args[args.indexOf('-o') + 1]
        if (output === '/dev/null') {
            if (!state.latest) return 6
            process.stdout.write(state.latest)
            return 0
        }
        if (!state.downloads[url]) return 22
        fs.copyFileSync(state.downloads[url], output)
        return 0
    },
    systemctl(state) {
        return state.systemctlFails ? 1 : 0
    }
}

if (require.main === module) {
    const [tool, ...args] = process.argv.slice(2)
    const file = process.env.FAKE_STATE
    const state = JSON.parse(fs.readFileSync(file, 'utf8'))
    state.calls.push([tool, ...args])
    const status = fakes[tool](state, args)
    fs.writeFileSync(file, JSON.stringify(state, null, 1))
    process.exitCode = status
}

module.exports = {asar, sandbox, systemApp, release, serve, sha256, APP, RELEASES, ASAR, REPO_ROOT, TOOLING_MODULES}
