const AdmZip = require('adm-zip')
const semver = require('semver')
const path = require('path')
const profile = require('../../fabric-profile.json')

function readMetadata(file){
    const entry = new AdmZip(file).getEntry('fabric.mod.json')
    if(!entry || entry.header.size > 128 * 1024){
        return null
    }
    const data = JSON.parse(entry.getData().toString('utf8'))
    return data && typeof data.id === 'string' && typeof data.version === 'string' ? data : null
}

function satisfies(version, requirement){
    const normalized = semver.valid(version) ?? (/^\d+(?:\.\d+)?$/.test(version) ? semver.coerce(version)?.version : null)
    const range = typeof requirement === 'string' ? semver.validRange(requirement) : null
    return normalized && range ? semver.satisfies(normalized, range) : null
}

function checkFabricMods(directory, entries, minecraftVersion){
    const loaded = entries.map(entry => {
        try {
            return { ...entry, metadata: readMetadata(path.join(directory, entry.fullName)) }
        } catch {
            return { ...entry, metadata: null }
        }
    })
    const builtins = new Map([
        ['minecraft', [minecraftVersion]],
        ['fabricloader', [profile.id.split('-')[2]]]
    ])
    const nestedModsPossible = loaded.some(mod => !mod.disabled && mod.metadata?.jars?.length)
    for(const { metadata, disabled } of loaded){
        if(!metadata || disabled || metadata.environment === 'server'){
            continue
        }
        const aliases = Array.isArray(metadata.provides) ? metadata.provides : []
        for(const id of [metadata.id, ...aliases]){
            if(typeof id === 'string'){
                builtins.set(id, [...(builtins.get(id) ?? []), metadata.version])
            }
        }
    }
    return new Map(loaded.map(({ fullName, metadata, disabled }) => {
        if(!metadata){
            return [fullName, disabled ? '사용 안 함 · Fabric 정보 없음' : 'Fabric 정보 없음 또는 파일을 읽을 수 없음']
        }
        const notes = []
        if(metadata.environment === 'server'){
            notes.push('서버 전용 모드')
        }
        for(const [id, constraint] of Object.entries(metadata.depends ?? {})){
            if(id === 'java'){
                continue
            }
            const versions = builtins.get(id)
            if(!versions){
                notes.push(nestedModsPossible ? `의존성 확인 필요: ${id}` : `활성화된 의존성 없음: ${id}`)
                continue
            }
            const requirements = Array.isArray(constraint) ? constraint : [constraint]
            const checks = versions.flatMap(version => requirements.map(range => satisfies(version, range)))
            if(!checks.includes(true)){
                notes.push(checks.includes(null) ? `버전 조건 확인 필요: ${id}` : `버전 조건 불일치: ${id}`)
            }
        }
        const status = notes.length ? notes.join(' · ') : '확인 가능한 버전 및 의존성 조건 충족'
        return [fullName, disabled ? '사용 안 함 · ' + status : status]
    }))
}

module.exports = { checkFabricMods }
