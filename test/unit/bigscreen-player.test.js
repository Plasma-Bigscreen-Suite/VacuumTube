const test = require('node:test')
const assert = require('node:assert/strict')
const {ControlError} = require('../../src/bridge-protocol')
const player = require('../../src/preload/util/bigscreen-player')

const VIDEO = 'M7lc1UVf-VE'

function makePlayer(state, extra = {}) {
    const calls = []
    return {calls, getVideoData: () => ({video_id: VIDEO, title: 'Example'}), getPlayerState: () => state,
        getDuration: () => 100, getCurrentTime: () => 5, getPlaylistId: () => 'PLBCF2DAC6FFB574DE',
        playVideo: () => calls.push('play'), pauseVideo: () => calls.push('pause'), stopVideo: () => calls.push('stop'),
        seekTo: (...args) => calls.push(args), ...extra}
}

test('player commands use existing Leanback APIs and advertise only callable features', () => {
    const calls = []
    const current = {getVideoData: () => ({video_id: VIDEO, title: 'Example'}), getPlayerState: () => 1,
        getDuration: () => 100, getCurrentTime: () => 5, pauseVideo: () => calls.push('pause'),
        seekTo: (...args) => calls.push(args)}
    assert.deepEqual(player.snapshot(current).capabilities, ['pause', 'seek'])
    assert.deepEqual(player.execute(current, {command: 'pause'}), {delivery: 'player_called'})
    player.execute(current, {command: 'seek', position: 20})
    assert.deepEqual(calls, ['pause', [20, true]])
    assert.throws(() => player.execute(current, {command: 'seek', position: 101}), ControlError)
    assert.throws(() => player.execute(current, {command: 'play'}), ControlError)
})

test('a missing player, a player without video data and an invalid video ID are idle', () => {
    const idle = {media: {state: 'idle'}, capabilities: []}
    assert.deepEqual(player.snapshot(null), idle)
    assert.deepEqual(player.snapshot({}), idle)
    assert.deepEqual(player.snapshot({getVideoData: () => null}), idle)
    assert.deepEqual(player.snapshot({getVideoData: () => ({video_id: 'short'})}), idle)
    assert.deepEqual(player.snapshot({getVideoData: () => ({video_id: 12345678901})}), idle)
    assert.throws(() => player.execute(null, {command: 'stop'}), (error) => error.code === 'unsupported')
})

test('the snapshot reports the player state, times and playlist', () => {
    assert.deepEqual(player.snapshot(makePlayer(1)).media, {video_id: VIDEO, title: 'Example', state: 'playing',
        position: 5, duration: 100, playlist_id: 'PLBCF2DAC6FFB574DE'})
    assert.equal(player.snapshot(makePlayer(2)).media.state, 'paused')
    assert.equal(player.snapshot(makePlayer(3)).media.state, 'buffering')
    assert.equal(player.snapshot(makePlayer(0)).media.state, 'idle')
    const bare = player.snapshot({getVideoData: () => ({video_id: VIDEO})})
    assert.deepEqual(bare, {media: {video_id: VIDEO, title: undefined, state: 'idle', position: undefined,
        duration: undefined, playlist_id: undefined}, capabilities: []})
})

test('capabilities follow the player state and the methods the player has', () => {
    assert.deepEqual(player.snapshot(makePlayer(1)).capabilities, ['pause', 'stop', 'seek'])
    assert.deepEqual(player.snapshot(makePlayer(2)).capabilities, ['play', 'stop', 'seek'])
    assert.deepEqual(player.snapshot(makePlayer(3)).capabilities, ['stop'])
    assert.deepEqual(player.snapshot(makePlayer(1, {getDuration: () => 0})).capabilities, ['pause', 'stop'])
    assert.deepEqual(player.snapshot(makePlayer(1, {getDuration: () => NaN})).capabilities, ['pause', 'stop'])
    assert.deepEqual(player.snapshot(makePlayer(2, {playVideo: undefined, stopVideo: undefined, seekTo: undefined})).capabilities, [])
    assert.deepEqual(player.snapshot(makePlayer(1, {pauseVideo: undefined})).capabilities, ['stop', 'seek'])
})

test('play, stop and seek call exactly one player method', () => {
    const paused = makePlayer(2)
    player.execute(paused, {command: 'play'})
    player.execute(paused, {command: 'stop'})
    player.execute(paused, {command: 'seek', position: 100})
    player.execute(paused, {command: 'seek', position: 0})
    assert.deepEqual(paused.calls, ['play', 'stop', [100, true], [0, true]])
})

test('seek rejects positions that are not finite numbers inside the video', () => {
    const playing = makePlayer(1)
    for (const position of ['20', NaN, Infinity, -1, 100.5, undefined]) {
        assert.throws(() => player.execute(playing, {command: 'seek', position}), (error) => error.code === 'invalid_request')
    }
    assert.deepEqual(playing.calls, [])
})
