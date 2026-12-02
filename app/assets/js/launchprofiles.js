const path = require('path')
const fs = require('fs-extra')
const { downloadFile, HashAlgo } = require('helios-core/dl')
const { validateLocalFile } = require('helios-core/common')
const profile = require('../../fabric-profile.json')

function gameDirectory(base, serverId, useFabric){
    return path.join(base, serverId, ...(useFabric ? ['fabric'] : []))
}

function fabricLibraries(root){
    return profile.libraries.map(({ name, url, sha1 }) => {
        const [group, artifact, version] = name.split(':')
        const parts = [...group.split('.'), artifact, version, `${artifact}-${version}.jar`]
        return {
            id: `${group}:${artifact}`,
            path: path.join(root, ...parts),
            url: new URL(parts.map(encodeURIComponent).join('/'), url).href,
            sha1
        }
    })
}

async function prepareFabric(libraryRoot, minecraftVersion){
    if(profile.inheritsFrom !== minecraftVersion){
        throw new Error('Fabric profile does not match the Minecraft version.')
    }
    for(const library of fabricLibraries(libraryRoot)){
        if(await validateLocalFile(library.path, HashAlgo.SHA1, library.sha1)){
            continue
        }
        await fs.ensureDir(path.dirname(library.path))
        const temp = library.path + '.part'
        try {
            await downloadFile(library.url, temp)
            if(!await validateLocalFile(temp, HashAlgo.SHA1, library.sha1)){
                throw new Error('Fabric library failed verification: ' + library.id)
            }
            await fs.move(temp, library.path, { overwrite: true })
        } finally {
            await fs.remove(temp)
        }
    }
    return profile
}

module.exports = { gameDirectory, fabricLibraries, prepareFabric }
