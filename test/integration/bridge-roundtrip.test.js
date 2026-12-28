// A socket client, the main-process bridge and the preload runtime together. Only Electron's IPC
// and the Leanback page are fakes: every payload crosses the fake IPC as a structured clone.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const {setup} = require('../../src/bridge-electron')
const {VIDEO, PLAYLIST, videoId, videoTile, shelf, searchResponse, runtimeDir, socketPath, exchange, waitFor, makeMain, makePlayer, loadRenderer} = require('../support/fakes')

async function startApp(t) {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', {...platform, value: 'linux'})
    t.after(() => Object.defineProperty(process, 'platform', platform))
    const main = makeMain()
    const renderer = loadRenderer(t)
    // Renderer to main: ipcRenderer.send arrives at ipcMain with the Leanback frame as sender.
    renderer.ipcRenderer.send = (channel, payload) => main.emit(channel, payload === undefined ? undefined : structuredClone(payload))
    // Main to renderer: frame.send arrives at the ipcRenderer listeners.
    main.frame.send = (channel, payload) => { renderer.ipcRenderer.emit(channel, {}, structuredClone(payload)) }
    const runtime = runtimeDir(t)
    const bridge = setup({electron: main.electron, getWindow: () => main.win, runtime})
    bridge.watchWindow(main.win)
    await waitFor(() => fs.existsSync(socketPath(runtime)), 'the control socket')
    t.after(() => main.app.emit('before-quit'))
    let counter = 0
    const send = (request) => exchange(socketPath(runtime), {id: `request-${++counter}`, ...request})
    return {main, renderer, send, state: async () => (await send({command: 'get_state'})).result}
}

test('a client reads the player state and controls playback through all three layers', async (t) => {
    const app = await startApp(t)
    const player = app.renderer.page.player = makePlayer()
    app.renderer.page.hash = `#/watch?v=${VIDEO}`
    app.renderer.start()
    app.renderer.runtime.setNavigation(() => true)
    const state = await app.state()
    assert.equal(state.ready, true)
    assert.deepEqual(state.capabilities, ['pause', 'stop', 'seek'])
    assert.deepEqual(state.view, {kind: 'watch', video_id: VIDEO})
    assert.equal(state.media.state, 'playing')
    assert.equal(state.media.thumbnail, `https://i.ytimg.com/vi/${VIDEO}/hqdefault.jpg`)

    assert.deepEqual((await app.send({command: 'pause'})).result, {delivery: 'player_called'})
    assert.equal((await app.state()).media.state, 'paused')
    assert.deepEqual((await app.state()).capabilities, ['play', 'stop', 'seek'])
    assert.equal((await app.send({command: 'pause'})).error.code, 'unsupported')
    assert.deepEqual((await app.send({command: 'seek', position: 42})).result, {delivery: 'player_called'})
    assert.equal((await app.state()).media.position, 42)
    assert.equal((await app.send({command: 'seek', position: 101})).error.code, 'invalid_request')
    assert.deepEqual((await app.send({command: 'play'})).result, {delivery: 'player_called'})
    assert.deepEqual(player.calls, ['pause', ['seek', 42, true], 'play'])
})

test('a client opens a video, a playlist and a search', async (t) => {
    const app = await startApp(t)
    app.renderer.start()
    const links = []
    app.renderer.runtime.setNavigation((url) => {
        links.push(url)
        app.renderer.page.hash = url.includes('list=') ? `#/playlist?list=${PLAYLIST}` : `#/watch?v=${VIDEO}`
        return true
    })
    assert.deepEqual((await app.state()).content_types, ['video', 'playlist', 'search'])
    assert.deepEqual((await app.send({command: 'open', content_type: 'video', content_id: VIDEO})).result, {delivery: 'video_selected'})
    assert.deepEqual((await app.send({command: 'open', content_type: 'playlist', content_id: PLAYLIST})).result, {delivery: 'playlist_selected'})
    app.renderer.page.hash = '#/search?query=KDE%20Bigscreen'
    assert.deepEqual((await app.send({command: 'open', content_type: 'search', content_id: 'KDE Bigscreen'})).result, {delivery: 'search_opened'})
    assert.deepEqual(links, [`https://www.youtube.com/watch?v=${VIDEO}`, `https://www.youtube.com/playlist?list=${PLAYLIST}`])
    assert.deepEqual(app.renderer.resolver.commands, [{searchEndpoint: {query: 'KDE Bigscreen'}}])
    assert.deepEqual((await app.state()).view, {kind: 'search', query: 'KDE Bigscreen'})
    assert.equal((await app.send({command: 'open', content_type: 'video', content_id: 'not-an-id'})).error.code, 'invalid_request')
    assert.equal(links.length, 2)
})

test('volume is set through the shared controller and a retry is answered from the cache', async (t) => {
    const app = await startApp(t)
    app.renderer.start()
    const volume = {level: 0.4, muted: false, sets: 0, snapshot() { return {level: this.level, muted: this.muted} },
        setLevel(level) { this.sets++; this.level = level }, setMuted(muted) { this.muted = muted }}
    app.renderer.runtime.setVolumeController(volume)
    app.renderer.runtime.setNavigation(() => true)
    const request = {id: 'level-1', command: 'volume_set', volume_level: 0.25}
    const first = await app.send(request)
    assert.deepEqual(first, {id: 'level-1', ok: true, result: {delivery: 'player_called'}})
    assert.deepEqual(await app.send(request), first)
    assert.equal(volume.sets, 1)
    assert.equal((await app.send({...request, volume_level: 0.5})).error.code, 'invalid_request')
    assert.deepEqual((await app.send({command: 'volume_mute', muted: true})).result, {delivery: 'player_called'})
    const media = (await app.state()).media
    assert.deepEqual([media.volume, media.muted], [0.25, true])
})

test('leaving the page ends control until the next page reports in', async (t) => {
    const app = await startApp(t)
    app.renderer.page.player = makePlayer()
    app.renderer.start()
    app.renderer.runtime.setNavigation(() => true)
    assert.equal((await app.state()).ready, true)
    app.renderer.page.listeners.get('pagehide').listener()
    assert.equal((await app.state()).ready, false)
    assert.equal((await app.send({command: 'pause'})).error.code, 'not_ready')
    app.renderer.runtime.setNavigation(() => true)
    assert.equal((await app.state()).ready, true)
    assert.deepEqual((await app.send({command: 'pause'})).result, {delivery: 'player_called'})
})

test('focus reaches the window without the renderer', async (t) => {
    const app = await startApp(t)
    assert.deepEqual((await app.send({command: 'focus'})).result, {delivery: 'focus_requested'})
    assert.deepEqual(app.main.win.calls, ['show', 'focus'])
})

test('a client lists the results of a search and opens the second one', async (t) => {
    const app = await startApp(t)
    app.renderer.start()
    app.renderer.runtime.setNavigation((url) => { app.renderer.page.hash = '#/watch?v=' + new URL(url).searchParams.get('v'); return true })
    app.renderer.page.hash = '#/search'
    await Promise.resolve() // the preload lets requests through once every module has started
    app.renderer.requestSearch({query: 'cats'})(searchResponse(shelf(
        videoTile(videoId(1), 'One', 'Channel A'), videoTile(videoId(2), 'Two', 'Channel B'))))
    assert.deepEqual((await app.state()).capabilities, ['search_results'])
    const {query, results} = (await app.send({command: 'list_results'})).result
    assert.equal(query, 'cats')
    assert.deepEqual(results[1], {video_id: videoId(2), title: 'Two', channel: 'Channel B'})
    assert.equal((await app.send({command: 'list_results', limit: 1})).error.code, 'invalid_request')
    assert.deepEqual((await app.send({command: 'open', content_type: 'video', content_id: results[1].video_id})).result, {delivery: 'video_selected'})
    assert.deepEqual((await app.state()).capabilities, [])
    assert.equal((await app.send({command: 'list_results'})).error.code, 'unsupported')
})
