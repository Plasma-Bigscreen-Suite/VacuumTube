// Fakes shared by the bridge tests: an Electron main process, a Leanback page, and a client
// for the control socket. Nothing here starts Electron or opens a window.
const Module = require('node:module')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const {EventEmitter} = require('node:events')

const RUNTIME = path.resolve(__dirname, '../../src/preload/util/bigscreen-runtime.js')
const PRELOAD_MODULE = path.resolve(__dirname, '../../src/preload/modules/bigscreen-bridge.js')
const VIDEO = 'M7lc1UVf-VE'
const PLAYLIST = 'PLBCF2DAC6FFB574DE'

// Search responses in the shape the ad and title modifiers of src/preload/modules rely on:
// contents.sectionListRenderer.contents[].shelfRenderer.content.horizontalListRenderer.items[].
const videoId = (index) => `video-${String(index).padStart(5, '0')}`

function videoTile(id, title, channel, extra = {}) {
    return {tileRenderer: {contentType: 'TILE_CONTENT_TYPE_VIDEO', contentId: id,
        metadata: {tileMetadataRenderer: {title: {simpleText: title},
            lines: [{lineRenderer: {items: [{lineItemRenderer: {text: {runs: [{text: channel}]}}}]}}]}}, ...extra}}
}

const shelf = (...items) => ({shelfRenderer: {content: {horizontalListRenderer: {items}}}})
const searchResponse = (...sections) => ({contents: {sectionListRenderer: {contents: sections}}})

// A private runtime directory with a short path: Unix socket paths are limited to about 100 bytes.
function runtimeDir(t) {
    const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'vt-'))
    t.after(() => fs.rmSync(directory, {recursive: true, force: true}))
    return directory
}

function socketPath(runtime) {
    return path.join(runtime, 'bigscreen-bridge', 'vacuumtube.sock')
}

// Sends the text as is and resolves with the parsed answer (null when the server sent nothing).
function exchangeRaw(target, chunks) {
    return new Promise((resolve, reject) => {
        const socket = net.createConnection(target)
        let response = ''
        socket.on('error', reject)
        socket.on('data', (data) => { response += data })
        socket.on('close', () => resolve(response ? JSON.parse(response) : null))
        socket.on('connect', () => { for (const chunk of [].concat(chunks)) socket.write(chunk) })
    })
}

function exchange(target, request) {
    return exchangeRaw(target, JSON.stringify(request) + '\n')
}

async function waitFor(condition, what = 'condition') {
    for (let attempt = 0; attempt < 5000; attempt++) {
        if (condition()) return
        await new Promise((resolve) => setImmediate(resolve))
    }
    throw new Error(`Timed out waiting for ${what}`)
}

// The parts of Electron's main process the bridge uses.
function makeMain({url = 'https://www.youtube.com/tv'} = {}) {
    const ipcMain = new EventEmitter()
    const app = new EventEmitter()
    const webContents = new EventEmitter()
    const makeFrame = (frameUrl = url) => ({url: frameUrl, sent: [], send(channel, payload) { this.sent.push([channel, payload]) }})
    const frame = makeFrame()
    const win = Object.assign(new EventEmitter(), {webContents, destroyed: false, minimized: false, calls: [],
        isDestroyed() { return this.destroyed }, isMinimized() { return this.minimized },
        restore() { this.calls.push('restore') }, show() { this.calls.push('show') }, focus() { this.calls.push('focus') }})
    const event = (senderFrame = frame, sender = webContents) => ({sender, senderFrame})
    return {electron: {ipcMain, app}, ipcMain, app, win, frame, makeFrame, event,
        emit: (channel, payload, senderFrame = frame) => ipcMain.emit(channel, event(senderFrame), payload)}
}

// A Leanback player as the page exposes it on `.html5-video-player`.
function makePlayer(overrides = {}) {
    const player = {calls: [], state: 1, videoId: VIDEO, title: 'Example', time: 5, duration: 100, volume: 40,
        getVideoData() { return {video_id: this.videoId, title: this.title} },
        getPlayerState() { return this.state }, getCurrentTime() { return this.time }, getDuration() { return this.duration },
        getPlaylistId() { return null }, getVolume() { return this.volume },
        playVideo() { this.calls.push('play'); this.state = 1 }, pauseVideo() { this.calls.push('pause'); this.state = 2 },
        stopVideo() { this.calls.push('stop'); this.state = 0 }, seekTo(position, allowSeekAhead) { this.calls.push(['seek', position, allowSeekAhead]); this.time = position }}
    return Object.assign(player, overrides)
}

// Loads the preload runtime in plain Node: `electron`, the page globals and the upstream
// modules it hooks into are replaced by fakes for the duration of the test.
function loadRenderer(t, {viaModule = false, xhrModifiers = null} = {}) {
    const ipcRenderer = Object.assign(new EventEmitter(), {sent: [], send(channel, payload) { this.sent.push([channel, payload]); this.emit('sent:' + channel, payload) }})
    const page = {hash: '#/', href: 'https://www.youtube.com/tv', player: null, listeners: new Map(), selectors: []}
    const resolver = {available: true, commands: []}
    const upstream = {jsonModifiers: [], requestModifiers: [], responseModifiers: []}
    const fakes = {
        electron: {ipcRenderer},
        './jsonModifiers': {addModifier: (modifier) => upstream.jsonModifiers.push(modifier)},
        './xhrModifiers': xhrModifiers || {addRequestModifier: (modifier) => upstream.requestModifiers.push(modifier),
            addResponseModifier: (modifier) => upstream.responseModifiers.push(modifier)},
        './resolveCommandModifiers': {
            canResolveCommand: () => resolver.available,
            tryResolveCommand: (command) => { if (!resolver.available) return false; resolver.commands.push(command); return true }
        }
    }
    const load = Module._load
    Module._load = function (request, parent, ...rest) {
        if (request === 'electron' || (parent?.filename === RUNTIME && Object.hasOwn(fakes, request))) return fakes[request]
        return load.call(this, request, parent, ...rest)
    }
    const saved = {location: globalThis.location, document: globalThis.document, window: globalThis.window}
    globalThis.location = {get hash() { return page.hash }, get href() { return page.href }, get origin() { return new URL(page.href).origin }}
    globalThis.document = {querySelector: (selector) => { page.selectors.push(selector); return page.player }}
    globalThis.window = {addEventListener: (type, listener, options) => page.listeners.set(type, {listener, options}),
        removeEventListener: (type, listener) => { if (page.listeners.get(type)?.listener === listener) page.listeners.delete(type) }}
    delete require.cache[RUNTIME]
    delete require.cache[PRELOAD_MODULE]
    t.after(() => {
        // Hide the page, as a closing window does: it stops the runtime's one-second timer,
        // which would otherwise keep the test process alive.
        page.listeners.get('pagehide')?.listener()
        Module._load = load
        Object.assign(globalThis, saved)
        delete require.cache[RUNTIME]
        delete require.cache[PRELOAD_MODULE]
    })
    const runtime = require(RUNTIME)
    const start = viaModule ? require(PRELOAD_MODULE) : runtime.start
    const states = () => ipcRenderer.sent.filter(([channel]) => channel === 'bigscreen-state').map(([, payload]) => payload)
    const completions = () => ipcRenderer.sent.filter(([channel]) => channel === 'bigscreen-complete').map(([, payload]) => payload)
    // Delivers a command as the main process would and resolves with the acknowledgement.
    const command = (request) => new Promise((resolve) => {
        ipcRenderer.once('sent:bigscreen-complete', resolve)
        ipcRenderer.emit('bigscreen-command', {}, request)
    })
    // A search as the page performs it: the request, then its response through the modifiers.
    const requestSearch = (body, url = '/youtubei/v1/search') => {
        const sent = JSON.stringify(body)
        for (const modifier of upstream.requestModifiers) modifier(url, sent)
        return (response) => { for (const modifier of upstream.responseModifiers) modifier(url, JSON.stringify(response), sent) }
    }
    return {runtime, start, ipcRenderer, page, resolver, upstream, states, completions, command, requestSearch,
        lastState: () => states().at(-1)}
}

module.exports = {VIDEO, PLAYLIST, videoId, videoTile, shelf, searchResponse, runtimeDir, socketPath, exchange, exchangeRaw, waitFor, makeMain, makePlayer, loadRenderer}
