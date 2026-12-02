const got = require('got')
const { recordsEndpoint } = require('./play-records-client')
const { approvedPack } = require('./managed-fabric-pack')

function httpsUrl(value){
    const url = new URL(value)
    if(url.protocol !== 'https:' || url.username || url.password || url.hash){
        throw new Error('Expected an HTTPS address without credentials or a fragment.')
    }
    return url
}

function normalizeDistribution(data, source){
    if(!Array.isArray(data?.servers) || data.servers.length < 1 || data.servers.length > 25){
        throw new Error('Missing or invalid server list.')
    }
    const seen = new Set()
    const servers = data.servers.map(server => {
        const { id, name, description, address, icon, version, modules, minecraftVersion, playRecordsUrl } = server ?? {}
        const endpoint = typeof address === 'string' ? /^([a-z0-9-]+(?:\.[a-z0-9-]+)*)(?::([0-9]{1,5}))?$/i.exec(address) : null
        if(typeof id !== 'string' || !/^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9_-])?$/i.test(id) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(id) || seen.has(id.toLowerCase()) ||
            typeof name !== 'string' || !name.trim() || name.length > 60 ||
            typeof description !== 'string' || description.length > 280 ||
            typeof version !== 'string' || version.length > 32 ||
            (address !== '' && (!endpoint || (endpoint[2] && (Number(endpoint[2]) < 1 || Number(endpoint[2]) > 65535)))) ||
            minecraftVersion !== '26.3' || !Array.isArray(modules) || modules.length !== 0){
            throw new Error('Invalid Minecraft 26.3 server configuration.')
        }
        seen.add(id.toLowerCase())
        const iconUrl = typeof icon === 'string' && icon ? httpsUrl(new URL(icon, source).href).href : 'assets/images/SealCircle.png'
        const normalized = {
            id, name, description, version, address, icon: iconUrl, minecraftVersion, modules,
            javaOptions: { suggestedMajor: 25, supported: '25.x' },
            mainServer: server.mainServer === true,
            autoconnect: Boolean(address) && server.autoconnect === true
        }
        const pack = approvedPack(server)
        if(pack){
            normalized.managedFabricPack = pack
        }
        if(typeof playRecordsUrl === 'string' && playRecordsUrl.trim()){
            try {
                normalized.playRecordsUrl = recordsEndpoint(playRecordsUrl.trim())
            } catch {
                // An invalid optional records endpoint must not prevent Minecraft from launching.
            }
        }
        return normalized
    })
    return {
        version: typeof data.version === 'string' ? data.version.slice(0, 32) : '1.0.0',
        announcement: typeof data.announcement === 'string' ? data.announcement.slice(0, 280) : '',
        rss: '',
        servers
    }
}

async function fetchDistribution(address){
    const url = httpsUrl(address.trim())
    const stream = got.stream(url, { retry: 0, followRedirect: false, timeout: { request: 7000 } })
    const chunks = []
    let size = 0
    let status
    stream.once('response', response => { status = response.statusCode })
    for await (const chunk of stream){
        size += chunk.length
        if(size > 256 * 1024){
            throw new Error('Distribution exceeds 256 KiB.')
        }
        chunks.push(chunk)
    }
    if(status !== 200){
        throw new Error('Distribution must return HTTP 200.')
    }
    return { address: url.href, data: normalizeDistribution(JSON.parse(Buffer.concat(chunks).toString('utf8')), url) }
}

module.exports = { fetchDistribution, normalizeDistribution }
