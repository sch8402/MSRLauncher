const { randomUUID } = require('crypto')
const fs = require('fs-extra')
const { downloadFile } = require('helios-core/dl')
const { validateLocalFile } = require('helios-core/common')

async function repairAssets(assets, onProgress){
    const pending = [...new Map(assets.map(asset => [asset.path, asset])).values()]
    let complete = 0
    for(let offset = 0; offset < pending.length; offset += 15){
        const results = await Promise.allSettled(pending.slice(offset, offset + 15).map(async asset => {
            const temporary = asset.path + '.repair-' + randomUUID()
            try {
                await downloadFile(asset.url, temporary)
                if(!await validateLocalFile(temporary, asset.algo, asset.hash)){
                    throw new Error('Downloaded asset failed verification.')
                }
                await fs.move(temporary, asset.path, { overwrite: true })
                onProgress(++complete, pending.length)
            } finally {
                await fs.remove(temporary)
            }
        }))
        const rejected = results.find(result => result.status === 'rejected')
        if(rejected){
            throw rejected.reason
        }
    }
    return complete
}

module.exports = { repairAssets }
