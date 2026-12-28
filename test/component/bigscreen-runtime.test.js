// The renderer half, loaded in plain Node with a fake ipcRenderer, page and Leanback player.
const test = require('node:test')
const assert = require('node:assert/strict')
const {VIDEO, PLAYLIST, videoId, videoTile, shelf, searchResponse, loadRenderer, makePlayer} = require('../support/fakes')

function makeVolume() {
    return {level: 0.4, muted: false, calls: [], snapshot() { return {level: this.level, muted: this.muted} },
        setLevel(level) { this.calls.push(['level', level]); this.level = level },
        setMuted(muted) { this.calls.push(['muted', muted]); this.muted = muted }}
}

test('starting publishes state now, every second, and until the page is hidden', (t) => {
    t.mock.timers.enable({apis: ['setInterval']})
    const renderer = loadRenderer(t)
    renderer.start()
    renderer.start()
    assert.equal(renderer.states().length, 1)
    assert.deepEqual(renderer.lastState(), {media: {state: 'idle'}, capabilities: [], ready: false, content_types: [],
        view: {kind: undefined, query: null, playlist_id: null, video_id: null}})
    assert.deepEqual(renderer.page.selectors, ['.html5-video-player'])
    t.mock.timers.tick(3000)
    assert.equal(renderer.states().length, 4)
    const {listener, options} = renderer.page.listeners.get('pagehide')
    assert.deepEqual(options, {once: true})
    listener()
    assert.deepEqual(renderer.ipcRenderer.sent.at(-1), ['bigscreen-gone', undefined])
    t.mock.timers.tick(3000)
    assert.equal(renderer.states().length, 4)
})

test('the preload module starts the runtime', (t) => {
    t.mock.timers.enable({apis: ['setInterval']})
    const renderer = loadRenderer(t, {viaModule: true})
    assert.equal(renderer.states().length, 0)
    renderer.start()
    assert.equal(renderer.states().length, 1)
    assert.equal(renderer.ipcRenderer.listenerCount('bigscreen-command'), 1)
    assert.equal(renderer.page.listeners.has('pagehide'), true)
})

test('player state, volume and the route are published together', (t) => {
    const renderer = loadRenderer(t)
    renderer.page.player = makePlayer()
    renderer.page.hash = `#/watch?v=${VIDEO}&list=${PLAYLIST}`
    renderer.runtime.setVolumeController(makeVolume())
    assert.deepEqual(renderer.lastState(), {
        media: {video_id: VIDEO, title: 'Example', state: 'playing', position: 5, duration: 100, playlist_id: null,
            volume: 0.4, muted: false, output_volume: 0.4},
        capabilities: ['pause', 'stop', 'seek', 'volume_set', 'volume_mute'],
        view: {kind: 'watch', query: null, playlist_id: PLAYLIST, video_id: VIDEO}, ready: false, content_types: []})
})

test('volume is published without a player and without a readable output level', (t) => {
    const renderer = loadRenderer(t)
    renderer.runtime.setVolumeController(makeVolume())
    assert.deepEqual(renderer.lastState().media, {state: 'idle', volume: 0.4, muted: false})
    assert.deepEqual(renderer.lastState().capabilities, ['volume_set', 'volume_mute'])
    renderer.page.player = makePlayer({getVolume: () => undefined})
    renderer.runtime.setVolumeController(makeVolume())
    assert.equal(Object.hasOwn(renderer.lastState().media, 'output_volume'), false)
})

test('content types follow the link listener and the search resolver', (t) => {
    const renderer = loadRenderer(t)
    renderer.resolver.available = false
    renderer.runtime.setNavigation(() => true)
    assert.equal(renderer.lastState().ready, true)
    assert.deepEqual(renderer.lastState().content_types, ['video', 'playlist'])
    renderer.resolver.available = true
    renderer.runtime.setNavigation(() => true)
    assert.deepEqual(renderer.lastState().content_types, ['video', 'playlist', 'search'])
})

test('each Leanback route maps to a view', (t) => {
    const renderer = loadRenderer(t)
    const view = (hash) => { renderer.page.hash = hash; renderer.runtime.setNavigation(null); return renderer.lastState().view }
    assert.deepEqual(view(`#/watch?v=${VIDEO}`), {kind: 'watch', query: null, playlist_id: null, video_id: VIDEO})
    assert.deepEqual(view(`#/playlist?list=${PLAYLIST}`), {kind: 'playlist', query: null, playlist_id: PLAYLIST, video_id: null})
    assert.deepEqual(view('#/results?search_query=cats'), {kind: 'search', query: 'cats', playlist_id: null, video_id: null})
    assert.deepEqual(view('#/search?query=dogs'), {kind: 'search', query: 'dogs', playlist_id: null, video_id: null})
    assert.equal(view('#/tv').kind, 'home')
    assert.equal(view('#/settings').kind, undefined)
    assert.equal(view('').kind, 'home')
})

test('the search view takes its query from the observed search request', (t) => {
    t.mock.timers.enable({apis: ['setInterval']})
    const renderer = loadRenderer(t)
    renderer.start()
    assert.equal(renderer.upstream.requestModifiers.length, 1)
    const body = '{"query":"KDE Bigscreen"}'
    assert.equal(renderer.upstream.requestModifiers[0]('/youtubei/v1/search', body), body)
    renderer.page.hash = '#/search'
    renderer.runtime.setNavigation(null)
    assert.equal(renderer.lastState().view.query, 'KDE Bigscreen')
    renderer.page.hash = '#/watch'
    renderer.runtime.setNavigation(null)
    assert.equal(renderer.lastState().view.query, null)
})

test('a missing title is filled in from observed responses, which pass through unchanged', (t) => {
    t.mock.timers.enable({apis: ['setInterval']})
    const renderer = loadRenderer(t)
    renderer.page.player = makePlayer({title: ''})
    renderer.start()
    assert.equal(renderer.lastState().media.title, '')
    const response = {videoDetails: {videoId: VIDEO, title: 'Observed title'}}
    assert.equal(renderer.upstream.jsonModifiers[0](response), response)
    t.mock.timers.tick(1000)
    assert.equal(renderer.lastState().media.title, 'Observed title')
    renderer.page.player.title = 'From the player'
    t.mock.timers.tick(1000)
    assert.equal(renderer.lastState().media.title, 'From the player')
})

test('a page that cannot be read still reports readiness', (t) => {
    const renderer = loadRenderer(t)
    renderer.page.player = makePlayer({getVideoData() { throw new Error('player is being replaced') }})
    renderer.runtime.setNavigation(() => true)
    assert.deepEqual(renderer.lastState(), {ready: true, content_types: ['video', 'playlist', 'search']})
})

test('player commands call the player and acknowledge with fresh state', async (t) => {
    t.mock.timers.enable({apis: ['setInterval']})
    const renderer = loadRenderer(t)
    renderer.page.player = makePlayer()
    renderer.start()
    assert.deepEqual(await renderer.command({id: 'p1', command: 'pause'}), {id: 'p1', ok: true, result: {delivery: 'player_called'}})
    assert.equal(renderer.lastState().media.state, 'paused')
    assert.deepEqual(await renderer.command({id: 'p2', command: 'seek', position: 30}), {id: 'p2', ok: true, result: {delivery: 'player_called'}})
    assert.deepEqual(await renderer.command({id: 'p3', command: 'play'}), {id: 'p3', ok: true, result: {delivery: 'player_called'}})
    assert.deepEqual(await renderer.command({id: 'p4', command: 'stop'}), {id: 'p4', ok: true, result: {delivery: 'player_called'}})
    assert.deepEqual(renderer.page.player.calls, ['pause', ['seek', 30, true], 'play', 'stop'])
    // The state is published before the acknowledgement.
    const channels = renderer.ipcRenderer.sent.map(([channel]) => channel)
    assert.deepEqual(channels.slice(-2), ['bigscreen-state', 'bigscreen-complete'])
})

test('player command failures are acknowledged with a fixed message', async (t) => {
    t.mock.timers.enable({apis: ['setInterval']})
    const renderer = loadRenderer(t)
    renderer.page.player = makePlayer()
    renderer.start()
    const failed = (code) => ({ok: false, error: {code, message: 'Leanback command could not be delivered'}})
    assert.deepEqual(await renderer.command({id: 'e1', command: 'play'}), {id: 'e1', ...failed('unsupported')})
    assert.deepEqual(await renderer.command({id: 'e2', command: 'seek', position: 500}), {id: 'e2', ...failed('invalid_request')})
    renderer.page.player.pauseVideo = () => { throw new Error('internal player detail') }
    assert.deepEqual(await renderer.command({id: 'e3', command: 'pause'}), {id: 'e3', ...failed('command_failed')})
})

test('volume commands go to the shared volume controller', async (t) => {
    t.mock.timers.enable({apis: ['setInterval']})
    const renderer = loadRenderer(t)
    renderer.start()
    assert.equal((await renderer.command({id: 'v0', command: 'volume_set', volume_level: 0.25})).error.code, 'unsupported')
    assert.equal((await renderer.command({id: 'v1', command: 'volume_mute', muted: true})).error.code, 'unsupported')
    const volume = makeVolume()
    renderer.runtime.setVolumeController(volume)
    assert.deepEqual(await renderer.command({id: 'v2', command: 'volume_set', volume_level: 0.25}), {id: 'v2', ok: true, result: {delivery: 'player_called'}})
    assert.deepEqual(await renderer.command({id: 'v3', command: 'volume_mute', muted: true}), {id: 'v3', ok: true, result: {delivery: 'player_called'}})
    assert.deepEqual(volume.calls, [['level', 0.25], ['muted', true]])
    assert.deepEqual([renderer.lastState().media.volume, renderer.lastState().media.muted], [0.25, true])
})

test('video and playlist links go to the deep-link listener as fixed URLs', async (t) => {
    t.mock.timers.enable({apis: ['setInterval']})
    const renderer = loadRenderer(t)
    renderer.start()
    const links = []
    renderer.runtime.setNavigation((url) => {
        links.push(url)
        renderer.page.hash = url.includes('list=') ? `#/playlist?list=${PLAYLIST}` : `#/watch?v=${VIDEO}`
        return true
    })
    assert.deepEqual(await renderer.command({id: 'o1', command: 'open', content_type: 'video', content_id: VIDEO}),
        {id: 'o1', ok: true, result: {delivery: 'video_selected'}})
    assert.deepEqual(await renderer.command({id: 'o2', command: 'open', content_type: 'playlist', content_id: PLAYLIST}),
        {id: 'o2', ok: true, result: {delivery: 'playlist_selected'}})
    assert.deepEqual(links, [`https://www.youtube.com/watch?v=${VIDEO}`, `https://www.youtube.com/playlist?list=${PLAYLIST}`])
    assert.deepEqual(renderer.resolver.commands, [])
})

test('search goes to the command resolver as a fixed search endpoint', async (t) => {
    t.mock.timers.enable({apis: ['setInterval']})
    const renderer = loadRenderer(t)
    renderer.start()
    renderer.runtime.setNavigation(() => { throw new Error('search must not use the link listener') })
    renderer.page.hash = '#/search?query=KDE%20Bigscreen'
    assert.deepEqual(await renderer.command({id: 'o1', command: 'open', content_type: 'search', content_id: 'KDE Bigscreen'}),
        {id: 'o1', ok: true, result: {delivery: 'search_opened'}})
    assert.deepEqual(renderer.resolver.commands, [{searchEndpoint: {query: 'KDE Bigscreen'}}])
    renderer.resolver.available = false
    assert.equal((await renderer.command({id: 'o2', command: 'open', content_type: 'search', content_id: 'cats'})).error.code, 'not_ready')
})

test('navigation that cannot be delivered answers not_ready or invalid_request', async (t) => {
    t.mock.timers.enable({apis: ['setInterval']})
    const renderer = loadRenderer(t)
    renderer.start()
    const open = {command: 'open', content_type: 'video', content_id: VIDEO}
    assert.equal((await renderer.command({id: 'n1', ...open})).error.code, 'not_ready')
    renderer.runtime.setNavigation(() => false)
    assert.equal((await renderer.command({id: 'n2', ...open})).error.code, 'not_ready')
    renderer.runtime.setNavigation(() => true)
    assert.equal((await renderer.command({id: 'n3', ...open, content_id: 'javascript:alert(1)'})).error.code, 'invalid_request')
})

test('navigation that Leanback never shows fails after 18 seconds', async (t) => {
    t.mock.timers.enable({apis: ['setInterval', 'setTimeout', 'Date']})
    const renderer = loadRenderer(t)
    renderer.start()
    let deliveries = 0
    renderer.runtime.setNavigation(() => { deliveries++; return true })
    let answer = null
    renderer.command({id: 'o1', command: 'open', content_type: 'video', content_id: VIDEO}).then((result) => { answer = result })
    for (let step = 0; step < 90 && !answer; step++) {
        t.mock.timers.tick(200)
        for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve))
    }
    assert.deepEqual(answer, {id: 'o1', ok: false, error: {code: 'navigation_failed', message: 'Leanback command could not be delivered'}})
    assert.equal(deliveries, 6)
})

test('search results are offered in the search view until it is left or searched again', async (t) => {
    t.mock.timers.enable({apis: ['setInterval']})
    const renderer = loadRenderer(t)
    const offered = () => renderer.lastState().capabilities.includes('search_results')
    const list = () => renderer.command({id: 'l', command: 'list_results'})
    const response = searchResponse(shelf(videoTile(videoId(1), 'One', 'Channel A'), videoTile(videoId(2), 'Two', 'Channel B')))
    const refused = {id: 'l', ok: false, error: {code: 'unsupported', message: 'Leanback command could not be delivered'}}
    renderer.start()
    await Promise.resolve()
    // The request may be sent before the route changes.
    const answer = renderer.requestSearch({query: 'cats'})
    t.mock.timers.tick(1000)
    renderer.page.hash = '#/search'
    t.mock.timers.tick(1000)
    assert.equal(offered(), false)
    assert.deepEqual(await list(), refused)
    answer(response)
    assert.equal(offered(), true) // without waiting for the next tick
    assert.deepEqual(await list(), {id: 'l', ok: true, result: {query: 'cats', results: [
        {video_id: videoId(1), title: 'One', channel: 'Channel A'}, {video_id: videoId(2), title: 'Two', channel: 'Channel B'}]}})
    // Another search.
    const second = renderer.requestSearch({query: 'dogs'})
    t.mock.timers.tick(1000)
    assert.equal(offered(), false)
    second(response)
    assert.equal((await list()).result.query, 'dogs')
    // Leaving: refused at once, and gone for good when the search view comes back.
    renderer.page.hash = `#/watch?v=${VIDEO}`
    assert.deepEqual(await list(), refused)
    t.mock.timers.tick(1000)
    assert.equal(offered(), false)
    renderer.page.hash = '#/search'
    t.mock.timers.tick(1000)
    assert.equal(offered(), false)
    assert.deepEqual(await list(), refused)
})

test('leaving the search view is noticed when the route changes, until the page is hidden', async (t) => {
    t.mock.timers.enable({apis: ['setInterval']})
    const renderer = loadRenderer(t)
    renderer.start()
    await Promise.resolve()
    const go = (hash) => { renderer.page.hash = hash; renderer.page.listeners.get('hashchange').listener() }
    go('#/search')
    renderer.requestSearch({query: 'cats'})(searchResponse(shelf(videoTile(videoId(1), 'One', 'Channel'))))
    assert.deepEqual(renderer.lastState().capabilities, ['search_results'])
    // Away and back between two ticks: the list is gone.
    go(`#/watch?v=${VIDEO}`)
    assert.equal(renderer.lastState().view.kind, 'watch')
    go('#/search')
    assert.deepEqual(renderer.lastState().capabilities, [])
    renderer.page.listeners.get('pagehide').listener()
    assert.equal(renderer.page.listeners.has('hashchange'), false)
})
