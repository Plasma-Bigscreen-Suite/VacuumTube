const crypto = require('crypto')
const {VIDEO_ID, MAX_RESULTS, plainText} = require('../../bridge-protocol')

function text(value) {
    if (typeof value === 'string') return value
    if (typeof value?.simpleText === 'string') return value.simpleText
    return Array.isArray(value?.runs) ? value.runs.map((run) => typeof run?.text === 'string' ? run.text : '').join('') : ''
}

// The renderers that hold search results, with the field that has their content. Anything else,
// such as an ad slot or a shelf header, is not entered.
const CONTAINERS = {sectionListRenderer: 'contents', shelfRenderer: 'content', horizontalListRenderer: 'items', gridRenderer: 'items'}
const MAX_DEPTH = 10
const MAX_NODES = 2000

function videoResult(tile) {
    // Channels, playlists and Shorts have other content types.
    if (tile?.contentType !== 'TILE_CONTENT_TYPE_VIDEO' || tile.onSelectCommand?.reelWatchEndpoint) return null
    const id = [tile.contentId, tile.onSelectCommand?.watchEndpoint?.videoId]
        .find((value) => typeof value === 'string' && VIDEO_ID.test(value))
    if (!id) return null
    const metadata = tile.metadata?.tileMetadataRenderer
    const channel = metadata?.lines?.[0]?.lineRenderer?.items?.[0]?.lineItemRenderer?.text
    return {video_id: id, title: plainText(text(metadata?.title)), channel: plainText(text(channel))}
}

function searchResults(json) {
    const results = []
    let nodes = 0
    const walk = (node, depth) => {
        if (!node || typeof node !== 'object' || depth > MAX_DEPTH) return
        for (const child of Array.isArray(node) ? node : [node]) {
            if (results.length >= MAX_RESULTS || ++nodes > MAX_NODES) return
            const result = videoResult(child?.tileRenderer)
            if (result) results.push(result)
            for (const [renderer, field] of Object.entries(CONTAINERS)) walk(child?.[renderer]?.[field], depth + 1)
        }
    }
    walk(json?.contents, 0)
    return results
}

// The query of a search request, null for any other request. The query is undefined when the
// body cannot be used; a continuation asks for more results of a search already made.
function searchRequest(url, body) {
    try {
        if (new URL(url, 'https://www.youtube.com').pathname !== '/youtubei/v1/search') return null
    } catch {
        return null
    }
    if (typeof body !== 'string' || body.length > 1048576) return {}
    try {
        const {query, continuation} = JSON.parse(body)
        return {query: typeof query === 'string' && query.length <= 200 ? query : undefined, continuation: !!continuation}
    } catch {
        return {}
    }
}

// Tells request bodies apart without keeping them: they also hold private client data.
function digest(body) {
    return crypto.createHash('sha256').update(body).digest('hex')
}

// Observe only public title/ID fields from responses Leanback already requested.
class MetadataCache {
    constructor() {
        this.titles = new Map()
        this.searchQuery = null
        this.clearResults()
    }

    // Also gives up a response that is still on its way.
    clearResults() {
        this.results = []
        this.awaitedRequest = null
    }

    remember(id, title) {
        if (typeof id !== 'string' || !VIDEO_ID.test(id) || typeof title !== 'string' || !title.trim()) return
        this.titles.delete(id)
        this.titles.set(id, title.slice(0, 2048))
        while (this.titles.size > 64) this.titles.delete(this.titles.keys().next().value)
    }

    observe(json) {
        for (const candidate of [json, json?.playerResponse]) {
            this.remember(candidate?.videoDetails?.videoId, candidate?.videoDetails?.title)
        }
        const id = json?.currentVideoEndpoint?.watchEndpoint?.videoId
        const contents = json?.contents?.singleColumnWatchNextResults?.results?.results?.contents
        if (!Array.isArray(contents)) return
        for (const section of contents) {
            const items = section?.itemSectionRenderer?.contents
            if (!Array.isArray(items)) continue
            for (const item of items) {
                const renderer = item?.videoMetadataRenderer || item?.musicWatchMetadataRenderer
                if (renderer) this.remember(id, text(renderer.title))
            }
        }
    }

    observeRequest(url, body) {
        const request = searchRequest(url, body)
        if (!request || request.continuation) return
        this.clearResults()
        if (request.query === undefined) return
        this.searchQuery = request.query
        this.awaitedRequest = digest(body)
    }

    // Takes the results from the first response to the latest search; true when there are any.
    // The request body tells the responses apart: the same query can be sent with other filters.
    observeResponse(url, response, body) {
        if (!this.awaitedRequest || typeof body !== 'string' || !searchRequest(url, body)) return false
        if (digest(body) !== this.awaitedRequest) return false
        this.clearResults()
        try {
            this.results = searchResults(JSON.parse(response))
        } catch {}
        return this.results.length > 0
    }

    get(id) { return this.titles.get(id) || '' }
}

module.exports = {MetadataCache}
