const fs = require('fs')
const path = require('path')
const { createHash } = require('crypto')
const { execFileSync } = require('child_process')

const wallet = 'ps4wallet-client-0.1.0-alpha4-guild2-preview7-test.jar'
const previousWallet = 'EFDD27D6A4939735B71BD8C44882C9EC83F9BBBA66A7883C18EEBB2589F117A3'
const release = 'https://github.com/sch8402/MSR-Mods/releases/download/v0.1.0/'
const approved = [
    ['fabric-api', 'fabric-api-0.166.2+26.3.jar', '0.166.2+26.3', 1797523, 'E8ACACC7836F39237C83C2A664B039647EE36F93822797ACC40CDA44666002EA',
        'https://cdn.modrinth.com/data/P7dR8mSH/versions/Zns5SSRA/fabric-api-0.166.2%2B26.3.jar?mr_download_reason=standalone'],
    ['ps4wallet_client', wallet, '0.1.0-alpha4-guild2-preview7-test', 88161, 'E258CE62847D9DD49EE78B757E79D896C99635D531728BF107C4F4A41B12ACDB', release + wallet],
    ['msr_hud', 'msr-hud-0.1.0-rc.1.jar', '0.1.0-rc.1', 116843, '7561F79EAA5CFC69FEE6237DB7E086C35B91A7396ABCF02DFFA68FBB5A21F157', release + 'msr-hud-0.1.0-rc.1.jar']
].map(([modId, filename, version, bytes, sha256, url]) => ({
    modId, filename, version, bytes, sha256, url, target: 'mods/' + filename, required: true
}))

function approvedPack(server){
    const pack = server.managedFabricPack
    if(pack?.enabled !== true){
        return null
    }
    if(server.id !== 'msrgirin-vanilla-26.3' || server.address !== 'sch8402.iptime.org:25565' ||
       pack.schemaVersion !== 1 || typeof pack.id !== 'string' || !pack.id ||
       !Array.isArray(pack.artifacts) || pack.artifacts.length !== approved.length ||
       !approved.every(item => pack.artifacts.some(entry => entry && Object.keys(item).every(key =>
           key === 'sha256' ? entry[key]?.toUpperCase() === item[key] : entry[key] === item[key])))){
        throw new Error('Invalid approved MSR Fabric pack.')
    }
    return { schemaVersion: 1, id: pack.id, enabled: true, artifacts: approved }
}

function digest(file){
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if(!stat){
        return null
    }
    if(!stat.isFile()){
        throw new Error('Managed MOD path is not a regular file: ' + file)
    }
    return createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase()
}

function modId(file){
    const AdmZip = require('adm-zip')
    const entry = new AdmZip(file).getEntry('fabric.mod.json')
    return entry ? JSON.parse(entry.getData().toString('utf8')).id : null
}

async function download(item, destination){
    const stream = require('got').stream(item.url, {
        retry: 0, maxRedirects: 5, timeout: { request: 90000 },
        hooks: { beforeRedirect: [options => {
            if(options.url.protocol !== 'https:'){
                throw new Error('Non-HTTPS MOD redirect.')
            }
        }] }
    })
    const chunks = []
    let bytes = 0
    for await (const chunk of stream){
        bytes += chunk.length
        if(bytes > item.bytes){
            throw new Error('Oversized MOD: ' + item.filename)
        }
        chunks.push(chunk)
    }
    fs.writeFileSync(destination, Buffer.concat(chunks), { flag: 'wx' })
    if(bytes !== item.bytes || digest(destination) !== item.sha256 || modId(destination) !== item.modId){
        throw new Error('MOD integrity check failed: ' + item.filename)
    }
}

function checkGameStopped(){
    const list = execFileSync('tasklist.exe', ['/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true })
    if(/^"(javaw?|javaws)\.exe",/im.test(list)){
        throw new Error('Close running Java games before updating the MSR Fabric pack.')
    }
}

function restore(mods, backup, rows){
    for(const row of rows){
        const item = approved.find(entry => entry.filename === row.filename)
        if(!item || (row.previous !== null && !(item.filename === wallet && row.previous === previousWallet))){
            throw new Error('Invalid MSR rollback record.')
        }
        const target = path.join(mods, item.filename)
        const current = digest(target)
        if(current === row.previous){
            continue
        }
        if(current !== item.sha256){
            throw new Error('MSR rollback found a modified MOD: ' + item.filename)
        }
        if(row.previous){
            const saved = path.join(backup, item.filename)
            if(digest(saved) !== row.previous){
                throw new Error('MSR rollback file is missing or invalid.')
            }
            const replacement = path.join(backup, 'restore-' + item.filename)
            fs.copyFileSync(saved, replacement)
            fs.renameSync(replacement, target)
        } else {
            fs.unlinkSync(target)
        }
    }
}

async function prepareManagedFabricPack(gameDir, server, remoteAvailable){
    if(process.platform !== 'win32' || server.id !== 'msrgirin-vanilla-26.3'){
        return
    }
    const pack = remoteAvailable ? approvedPack(server) : null
    const mods = path.join(gameDir, 'mods')
    const state = path.join(gameDir, '.msr-fabric-pack')
    const pending = path.join(state, 'pending.json')
    if(!pack && !fs.existsSync(pending)){
        return
    }
    for(const directory of [gameDir, mods, state]){
        fs.mkdirSync(directory, { recursive: true })
        if(!fs.lstatSync(directory).isDirectory()){
            throw new Error('Invalid MSR directory: ' + directory)
        }
    }
    if(fs.existsSync(pending)){
        checkGameStopped()
        const { directory, rows } = JSON.parse(fs.readFileSync(pending, 'utf8'))
        if(!/^backup-[a-z0-9]+$/i.test(directory)){
            throw new Error('Invalid MSR backup directory.')
        }
        restore(mods, path.join(state, directory), rows)
        fs.unlinkSync(pending)
    }
    if(!pack){
        return
    }
    const rows = approved.map(item => ({ filename: item.filename, previous: digest(path.join(mods, item.filename)), item }))
        .filter(row => row.previous !== row.item.sha256)
    for(const entry of fs.readdirSync(mods, { withFileTypes: true })){
        if(!entry.name.toLowerCase().endsWith('.jar')){
            continue
        }
        const id = modId(path.join(mods, entry.name))
        if(approved.some(item => item.modId === id && entry.name !== item.filename)){
            throw new Error('Duplicate managed MOD ID: ' + id)
        }
    }
    if(!rows.length){
        return
    }
    for(const row of rows){
        if(row.previous !== null && !(row.filename === wallet && row.previous === previousWallet)){
            throw new Error('Existing MOD is not an approved replacement target: ' + row.filename)
        }
    }
    checkGameStopped()
    const backup = fs.mkdtempSync(path.join(state, 'backup-'))
    for(const row of rows){
        await download(row.item, path.join(backup, 'new-' + row.filename))
    }
    checkGameStopped()
    for(const row of rows){
        const target = path.join(mods, row.filename)
        if(digest(target) !== row.previous){
            throw new Error('MOD changed during download: ' + row.filename)
        }
        if(row.previous){
            const saved = path.join(backup, row.filename)
            fs.copyFileSync(target, saved, fs.constants.COPYFILE_EXCL)
            if(digest(saved) !== row.previous){
                throw new Error('Unable to verify MOD backup: ' + row.filename)
            }
        }
    }
    const record = JSON.stringify({ directory: path.basename(backup), rows })
    fs.writeFileSync(path.join(backup, 'manifest.json'), record)
    fs.linkSync(path.join(backup, 'manifest.json'), pending)
    try {
        for(const row of rows){
            fs.renameSync(path.join(backup, 'new-' + row.filename), path.join(mods, row.filename))
        }
    } catch(error) {
        restore(mods, backup, rows)
        fs.unlinkSync(pending)
        throw error
    }
    fs.unlinkSync(pending)
}

module.exports = { approvedPack, prepareManagedFabricPack }
