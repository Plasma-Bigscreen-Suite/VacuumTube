const test = require('node:test')
const assert = require('node:assert/strict')
const {confirmNavigation} = require('../../src/preload/util/bigscreen-navigation')

const VIDEO = 'M7lc1UVf-VE'
const PLAYLIST = 'PLBCF2DAC6FFB574DE'

function clock() {
    const state = {now: 0, deliveries: 0}
    return {state, now: () => state.now, delay: async (ms) => { state.now += ms }, deliver: () => { state.deliveries++ }}
}

test('cold navigation retries a discarded startup link until the requested view exists', async () => {
    const {state, ...options} = clock()
    const result = await confirmNavigation({content_type: 'video', content_id: VIDEO}, {...options,
        read: () => ({view: state.deliveries >= 2 ? {kind: 'watch', video_id: VIDEO} : {kind: 'home'}, media: {}})})
    assert.equal(result, 'video_selected')
    assert.equal(state.deliveries, 2)
    assert.equal(state.now, 3200)
})

test('old player metadata alone cannot acknowledge navigation and failed links time out', async () => {
    const {state, ...options} = clock()
    await assert.rejects(confirmNavigation({content_type: 'video', content_id: VIDEO}, {...options,
        read: () => ({view: {kind: 'search'}, media: {video_id: VIDEO}})}), (error) => error.code === 'navigation_failed')
    assert.equal(state.now, 18000)
    assert.equal(state.deliveries, 6)
})

test('a watch view is confirmed by the player when the route has no video ID', async () => {
    const {state, ...options} = clock()
    const result = await confirmNavigation({content_type: 'video', content_id: VIDEO}, {...options,
        read: () => ({view: {kind: 'watch', video_id: null}, media: {video_id: VIDEO}})})
    assert.equal(result, 'video_selected')
    assert.equal(state.deliveries, 1)
})

test('a playlist is confirmed by the route or by the player', async () => {
    const request = {content_type: 'playlist', content_id: PLAYLIST}
    assert.equal(await confirmNavigation(request, {...clock(),
        read: () => ({view: {kind: 'playlist', playlist_id: PLAYLIST}, media: {}})}), 'playlist_selected')
    assert.equal(await confirmNavigation(request, {...clock(),
        read: () => ({view: {kind: 'watch'}, media: {playlist_id: PLAYLIST}})}), 'playlist_selected')
    await assert.rejects(confirmNavigation(request, {...clock(),
        read: () => ({view: {kind: 'playlist', playlist_id: 'PLanotherPlaylist'}, media: {}})}), (error) => error.code === 'navigation_failed')
})

test('search acknowledgement requires the actual query', async () => {
    const {state, ...options} = clock()
    const result = await confirmNavigation({content_type: 'search', content_id: 'KDE'}, {...options,
        read: () => ({view: {kind: 'search', query: state.now < 600 ? 'old query' : 'KDE'}, media: {}})})
    assert.equal(result, 'search_opened')
    assert.equal(state.now, 600)
    await assert.rejects(confirmNavigation({content_type: 'search', content_id: 'KDE'}, {...clock(),
        read: () => ({view: {kind: 'home', query: 'KDE'}, media: {}})}), (error) => error.code === 'navigation_failed')
})

test('without an injected clock it waits in real 200 ms steps', async (t) => {
    t.mock.timers.enable({apis: ['setTimeout', 'Date']})
    let reads = 0
    const pending = confirmNavigation({content_type: 'video', content_id: VIDEO}, {deliver: () => {},
        read: () => ({view: ++reads >= 3 ? {kind: 'watch', video_id: VIDEO} : {kind: 'home'}, media: {}})})
    for (let step = 0; step < 2; step++) {
        await new Promise((resolve) => setImmediate(resolve))
        t.mock.timers.tick(200)
    }
    assert.equal(await pending, 'video_selected')
    assert.equal(Date.now(), 400)
})
