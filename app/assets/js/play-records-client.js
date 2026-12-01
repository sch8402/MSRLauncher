const { createHash } = require('node:crypto')
const got = require('got')

function recordsEndpoint(value){
    const url = new URL(value)
    if(url.protocol !== 'https:' || url.username || url.password || url.search || url.hash){
        throw new Error('Expected an HTTPS play records base URL without credentials, a query or fragment.')
    }
    url.pathname = url.pathname.replace(/\/+$/, '') + '/'
    return url.href
}

function recordKey(serverId, base, accountId){
    return createHash('sha256').update(JSON.stringify([serverId, base, accountId])).digest('hex')
}

async function request(base, route, secret, method, signal, unavailableStatus = 401){
    const stream = got.stream(new URL(route, recordsEndpoint(base)), {
        method,
        body: method === 'POST' ? '' : undefined,
        headers: secret == null ? {} : { authorization: 'Bearer ' + secret },
        retry: 0,
        followRedirect: false,
        throwHttpErrors: false,
        timeout: { request: 6000 }
    })
    const chunks = []
    let size = 0
    let status
    const abort = () => stream.destroy()
    signal?.addEventListener('abort', abort, { once: true })
    if(signal?.aborted) abort()
    stream.once('response', response => { status = response.statusCode })
    try {
        for await(const chunk of stream){
            size += chunk.length
            if(size > 4096){
                throw new Error('Play records response is too large.')
            }
            chunks.push(chunk)
        }
    } finally {
        signal?.removeEventListener('abort', abort)
    }
    if(status === unavailableStatus) return null
    if(status !== 200) throw new Error('Play records are unavailable.')
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

async function linkRecords(base, code, signal){
    if(!/^[A-Za-z0-9_-]{24}$/.test(code)) return null
    const result = await request(base, 'v1/link', code, 'POST', signal)
    if(result != null && (typeof result.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(result.token))){
        throw new Error('Invalid play records credential.')
    }
    return result?.token ?? null
}

async function getRecords(base, token, signal){
    if(!/^[A-Za-z0-9_-]{43}$/.test(token)) return null
    return validateRecord(await request(base, 'v1/me', token, 'GET', signal))
}

async function getOfflineRecords(base, name, signal){
    if(!/^[A-Za-z0-9_]{1,16}$/.test(name)) return null
    return validateRecord(await request(base, 'v1/offline/' + name, null, 'GET', signal, 404))
}

function validateRecord(result){
    if(result == null) return null
    if(!Number.isSafeInteger(result.playedSeconds) || result.playedSeconds < 0 ||
        (result.lastPlayedAt !== null && (!Number.isSafeInteger(result.lastPlayedAt) ||
            result.lastPlayedAt <= 0 || result.lastPlayedAt > 8_640_000_000_000_000)) ||
        typeof result.online !== 'boolean'){
        throw new Error('Invalid play records response.')
    }
    return result
}

module.exports = { recordsEndpoint, recordKey, getRecords, getOfflineRecords, linkRecords }
