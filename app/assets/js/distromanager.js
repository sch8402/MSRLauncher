const { DistributionAPI, HeliosDistribution, RestResponseStatus } = require('helios-core/common')
const { createHash } = require('crypto')
const { fetchDistribution, normalizeDistribution } = require('./distribution-source')
const path = require('path')

const ConfigManager = require('./configmanager')
const bundledDistribution = require('../../distribution.json')

exports.REMOTE_DISTRO_URL = 'https://msrgirin-launcher-distribution.hospitableartichoke8.chatgpt.site/distribution.json'

class VanillaDistributionAPI extends DistributionAPI {
    sourceAddress(){
        return ConfigManager.getDistributionURL() || exports.REMOTE_DISTRO_URL
    }

    cachePath(address){
        const key = createHash('sha256').update(address).digest('hex').slice(0, 24)
        return path.join(this.launcherDirectory, 'distribution-' + key + '.json')
    }

    async pullRemote(){
        this.remoteAvailable = false
        const address = this.sourceAddress()
        this.distroPath = this.cachePath(address)
        try {
            const { data } = await fetchDistribution(address)
            this.remoteAvailable = true
            return { data, responseStatus: RestResponseStatus.SUCCESS }
        } catch(err) {
            console.warn('Unable to fetch the launcher distribution:', err.code ?? err.name)
            return { data: null, responseStatus: RestResponseStatus.ERROR }
        }
    }

    async pullLocal(){
        if(this.isDevMode()){
            return super.pullLocal()
        }
        const address = this.sourceAddress()
        this.distroPath = this.cachePath(address)
        const data = await super.pullLocal()
        if(data){
            try {
                return normalizeDistribution(data, address)
            } catch(err) {
                console.warn('Cached distribution is invalid.')
            }
        }
        return bundledDistribution
    }

    async changeSource(input){
        const { address, data } = await fetchDistribution(input || exports.REMOTE_DISTRO_URL)
        const distribution = new HeliosDistribution(data, this.commonDir, this.instanceDir)
        const nextPath = this.cachePath(address)
        await require('fs-extra').writeJson(nextPath, data)
        ConfigManager.setDistributionURL(input ? address : '')
        ConfigManager.save()
        this.distroPath = nextPath
        this.rawDistribution = data
        this.distribution = distribution
        this.remoteAvailable = true
        return distribution
    }
}

const api = new VanillaDistributionAPI(
    ConfigManager.getLauncherDirectory(),
    null, // Injected forcefully by the preloader.
    null, // Injected forcefully by the preloader.
    exports.REMOTE_DISTRO_URL,
    false
)

exports.DistroAPI = api
