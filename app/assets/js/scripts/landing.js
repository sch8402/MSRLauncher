/**
 * Script for landing.ejs
 */
// Requirements
const { URL }                 = require('url')
const { mkdir: makeScreenshotDirectory } = require('node:fs/promises')
const landingSemver           = require('semver')
const {
    MojangRestAPI,
    getServerStatus
}                             = require('helios-core/mojang')
const {
    RestResponseStatus,
    isDisplayableError,
    validateLocalFile
}                             = require('helios-core/common')
const {
    MojangIndexProcessor,
    downloadFile
}                             = require('helios-core/dl')
const {
    validateSelectedJvm,
    ensureJavaDirIsRoot,
    javaExecFromRoot,
    discoverBestJvmInstallation,
    latestOpenJDK,
    extractJdk
}                             = require('helios-core/java')

// Internal Requirements
const DiscordWrapper          = require('./assets/js/discordwrapper')
const LauncherAuthManager     = require('./assets/js/authmanager')
const ProcessBuilder          = require('./assets/js/processbuilder')
const { gameDirectory, prepareFabric } = require('./assets/js/launchprofiles')
const { repairAssets }        = require('./assets/js/repair-assets')
const { createGuildPlayerRecord } = require('./assets/js/guild-player-record')

// Launch Elements
const launch_content          = document.getElementById('launch_content')
const launch_details          = document.getElementById('launch_details')
const launch_progress         = document.getElementById('launch_progress')
const launch_progress_label   = document.getElementById('launch_progress_label')
const launch_details_text     = document.getElementById('launch_details_text')
const server_selection_button = document.getElementById('server_selection_button')
const user_text               = document.getElementById('user_text')
const guildGameVersion        = document.getElementById('guildGameVersion')
const guildPlayerRecord = createGuildPlayerRecord(document.getElementById('guildPlayerBlock'), ConfigManager, remote.safeStorage, Lang)
let guildRecordServer

document.getElementById('guildLauncherVersion').textContent = 'v' + remote.app.getVersion()

const loggerLanding = LoggerUtil.getLogger('Landing')
const launchRecordKey = 'msrgirin.launchRecord.v1'
let gameFileWorkActive = false

function readLaunchRecord(){
    return localStorage.getItem(launchRecordKey) || '아직 실행 기록이 없습니다.'
}

function appendLaunchRecord(message, reset = false){
    const previous = reset ? [] : (localStorage.getItem(launchRecordKey) ?? '').split('\n').filter(Boolean)
    localStorage.setItem(launchRecordKey, [...previous, new Date().toLocaleTimeString('ko-KR') + '  ' + message].slice(-40).join('\n'))
}

/* Launch Progress Wrapper Functions */

/**
 * Show/hide the loading area.
 * 
 * @param {boolean} loading True if the loading area should be shown, otherwise false.
 */
function toggleLaunchArea(loading){
    if(loading){
        launch_details.style.display = 'flex'
        launch_content.style.display = 'none'
    } else {
        launch_details.style.display = 'none'
        launch_content.style.display = 'inline-flex'
    }
}

/**
 * Set the details text of the loading area.
 * 
 * @param {string} details The new text for the loading details.
 */
function setLaunchDetails(details){
    launch_details_text.innerHTML = details
}

/**
 * Set the value of the loading progress bar and display that value.
 * 
 * @param {number} percent Percentage (0-100)
 */
function setLaunchPercentage(percent){
    launch_progress.setAttribute('max', 100)
    launch_progress.setAttribute('value', percent)
    launch_progress_label.innerHTML = percent + '%'
}

/**
 * Set the value of the OS progress bar and display that on the UI.
 * 
 * @param {number} percent Percentage (0-100)
 */
function setDownloadPercentage(percent){
    remote.getCurrentWindow().setProgressBar(percent/100)
    setLaunchPercentage(percent)
}

/**
 * Enable or disable the launch button.
 * 
 * @param {boolean} val True to enable, false to disable.
 */
function setLaunchEnabled(val){
    document.getElementById('launch_button').disabled = !val
}

async function getEffectiveJavaOptions(server){
    const javaOptions = { ...server.effectiveJavaOptions }
    const versionProcessor = new MojangIndexProcessor(
        ConfigManager.getCommonDirectory(),
        server.rawServer.minecraftVersion
    )
    const versionData = await versionProcessor.getVersionJson()
    const requiredMajor = Number(versionData.javaVersion?.majorVersion)

    if(Number.isInteger(requiredMajor)){
        const suggestedMajor = Number(javaOptions.suggestedMajor)
        const minimumMajor = Number.isInteger(suggestedMajor) ? Math.max(requiredMajor, suggestedMajor) : requiredMajor
        const requiredRange = `>=${minimumMajor}.0.0`
        if(landingSemver.intersects(javaOptions.supported, requiredRange)){
            javaOptions.supported = landingSemver.validRange(`${javaOptions.supported} ${requiredRange}`)
        } else {
            loggerLanding.warn(`Distribution Java range ${javaOptions.supported} does not include Minecraft's required Java ${minimumMajor}; using the Minecraft minimum.`)
            javaOptions.supported = requiredRange
        }
        javaOptions.suggestedMajor = minimumMajor
    }

    return javaOptions
}

const launcherProfile = document.getElementById('launcherProfile')
launcherProfile.value = localStorage.getItem('msrgirin.launchProfile') === 'fabric' ? 'fabric' : 'vanilla'
launcherProfile.addEventListener('change', () => localStorage.setItem('msrgirin.launchProfile', launcherProfile.value))

const launcherNotice = document.getElementById('launcherNotice')
const launcherNoticeMessage = document.getElementById('launcherNoticeMessage')
const launcherDistributionRetry = document.createElement('button')
launcherDistributionRetry.type = 'button'
launcherDistributionRetry.className = 'landingInlineButton'
launcherDistributionRetry.textContent = '배포 설정 다시 받기'

function updateLauncherNotice(data){
    const announcement = data.rawDistribution.announcement
    const message = typeof announcement === 'string' ? announcement.trim().slice(0, 280) : ''
    launcherNoticeMessage.textContent = message
    if(DistroAPI.remoteAvailable === false){
        if(message){
            launcherNoticeMessage.append(document.createElement('br'))
        }
        launcherNoticeMessage.append('최신 배포 설정을 받지 못해 저장된 설정을 사용 중입니다. ', launcherDistributionRetry)
    }
    launcherNotice.hidden = !message && DistroAPI.remoteAvailable !== false
}

launcherDistributionRetry.onclick = async () => {
    launcherDistributionRetry.disabled = true
    try {
        const data = await DistroAPI.refreshDistributionOrFallback()
        if(data){
            onDistroRefresh(data)
        }
    } catch(err) {
        loggerLanding.warn('Distribution retry failed.', err)
    } finally {
        launcherDistributionRetry.disabled = false
    }
}

const refreshMinecraftServerStatus = document.getElementById('refreshMinecraftServerStatus')
const serverStatusPing = document.getElementById('server_status_ping')

refreshMinecraftServerStatus.onclick = async () => {
    refreshMinecraftServerStatus.disabled = true
    refreshMinecraftServerStatus.setAttribute('aria-busy', 'true')
    try {
        await refreshServerStatus()
    } catch(err) {
        loggerLanding.warn('Unable to check Minecraft server status.', err)
    } finally {
        refreshMinecraftServerStatus.removeAttribute('aria-busy')
        refreshMinecraftServerStatus.disabled = !currentLauncherAddress
    }
}
let currentLauncherAddress = ''
let lastDisplayedServerStatus = null
let consecutiveServerStatusFailures = 0

async function launchSelectedProfile(){
    const button = document.getElementById('launch_button')
    if(button.disabled || proc || gameFileWorkActive || settingsDistributionApply.disabled){
        return
    }
    button.disabled = true
    appendLaunchRecord('실행 요청 · ' + (launcherProfile.value === 'fabric' ? 'Fabric' : '바닐라'), true)
    setLaunchDetails(Lang.queryJS('landing.launch.pleaseWait'))
    toggleLaunchArea(true)
    loggerLanding.info('Launching game..')
    try {
        const server = (await DistroAPI.getDistribution()).getServerById(ConfigManager.getSelectedServer())
        setLaunchDetails('서버 상태 확인 중…')
        let status = await refreshServerStatus(server)
        if(status.state === 'offline'){
            status = await refreshServerStatus(server)
        }
        if(status.state !== 'online' && !await confirmLocalGameLaunch(status.state)){
            toggleLaunchArea(false)
            return
        }
        const connectAddress = status.state === 'online' ? server.rawServer.address : null
        if(status.state !== 'online'){
            const reason = status.state === 'unconfigured' ? '서버 준비 중' : '서버 응답 없음'
            appendLaunchRecord(reason + ' · 서버 접속 없이 실행')
        }
        const javaOptions = await getEffectiveJavaOptions(server)
        appendLaunchRecord('게임 ' + server.rawServer.minecraftVersion + ' · 필요 Java ' + javaOptions.suggestedMajor)
        const jExe = ConfigManager.getJavaExecutable(ConfigManager.getSelectedServer())
        if(jExe == null){
            await asyncSystemScan(javaOptions, true, connectAddress)
        } else {

            setLaunchDetails(Lang.queryJS('landing.launch.pleaseWait'))
            toggleLaunchArea(true)
            setLaunchPercentage(0, 100)

            const details = await validateSelectedJvm(ensureJavaDirIsRoot(jExe), javaOptions.supported)
            if(details != null){
                loggerLanding.info('Jvm Details', details)
                if(/^[0-9.]+$/.test(details.semverStr ?? '')) appendLaunchRecord('선택한 Java ' + details.semverStr)
                await dlAsync(true, connectAddress)

            } else {
                await asyncSystemScan(javaOptions, true, connectAddress)
            }
        }
    } catch(err) {
        loggerLanding.error('Unhandled error in during launch process.', err)
        showLaunchFailure('실행 준비 실패', 'Java 설정 또는 게임 버전 정보를 확인하지 못했습니다. 네트워크 연결과 Java 경로를 확인하세요.', launchSelectedProfile)
    } finally {
        button.disabled = false
    }
}
document.getElementById('launch_button').addEventListener('click', () => launchSelectedProfile())

// Bind settings button
document.getElementById('settingsMediaButton').onclick = async e => {
    await prepareSettings()
    switchView(getCurrentView(), VIEWS.settings)
}

document.getElementById('screenshotFolderButton').onclick = async event => {
    const button = event.currentTarget
    button.disabled = true
    try {
        const serverId = ConfigManager.getSelectedServer()
        if(!serverId){
            throw new Error('No Minecraft profile is selected.')
        }
        const base = path.resolve(ConfigManager.getInstanceDirectory())
        const folder = path.resolve(gameDirectory(base, serverId, launcherProfile.value === 'fabric'), 'screenshots')
        const relative = path.relative(base, folder)
        if(relative.split(path.sep)[0] === '..' || path.isAbsolute(relative)){
            throw new Error('The screenshot directory is outside the game data folder.')
        }
        await makeScreenshotDirectory(folder, { recursive: true })
        const error = await shell.openPath(folder)
        if(error){
            throw new Error(error)
        }
    } catch(error) {
        loggerLanding.warn('Unable to open the screenshot folder.', error)
        setOverlayContent(
            Lang.queryJS('landing.screenshotFolder.errorTitle'),
            Lang.queryJS('landing.screenshotFolder.errorDescription'),
            Lang.queryJS('landing.launch.okay')
        )
        setOverlayHandler(null)
        toggleOverlay(true)
    } finally {
        button.disabled = false
    }
}

// Bind avatar overlay button.
document.getElementById('avatarOverlay').onclick = async e => {
    await prepareSettings()
    switchView(getCurrentView(), VIEWS.settings, 500, 500, () => {
        settingsNavItemListener(document.getElementById('settingsNavAccount'), false)
    })
}

// Bind selected account
function updateSelectedAccount(authUser){
    const username = authUser?.displayName ?? Lang.queryJS('landing.selectedAccount.noAccountSelected')
    user_text.textContent = username
    user_text.title = username
    guildPlayerRecord.select(authUser, guildRecordServer)
}
updateSelectedAccount(ConfigManager.getSelectedAccount())

// Bind selected server
function updateSelectedServer(serv){
    if(currentLauncherAddress !== (serv?.rawServer.address ?? '')){
        lastDisplayedServerStatus = null
        consecutiveServerStatusFailures = 0
        renderServerStatus({ state: serv?.hostname ? 'pending' : 'unconfigured' })
    }
    currentLauncherAddress = serv?.rawServer.address ?? ''
    refreshMinecraftServerStatus.disabled = !currentLauncherAddress
    if(getCurrentView() === VIEWS.settings){
        fullSettingsSave()
    }
    ConfigManager.setSelectedServer(serv != null ? serv.rawServer.id : null)
    ConfigManager.save()
    guildRecordServer = serv?.rawServer
    guildPlayerRecord.select(ConfigManager.getSelectedAccount(), guildRecordServer)
    server_selection_button.textContent = serv?.rawServer.name ?? Lang.queryJS('landing.selectedServer.noSelection')
    server_selection_button.title = server_selection_button.textContent
    const gameVersion = serv?.rawServer.minecraftVersion
    guildGameVersion.hidden = !gameVersion
    guildGameVersion.textContent = gameVersion ? ' · ' + gameVersion : ''
    if(getCurrentView() === VIEWS.settings){
        animateSettingsTabRefresh()
    }
    setLaunchEnabled(serv != null)
}
// Real text is set in uibinder.js on distributionIndexDone.
server_selection_button.textContent = Lang.queryJS('landing.selectedServer.loading')
server_selection_button.onclick = async e => {
    e.target.blur()
    await toggleServerSelection(true)
}

// Update Mojang Status Color
const refreshMojangStatuses = async function(){
    loggerLanding.info('Refreshing Mojang Statuses..')

    let status = 'grey'
    let tooltipEssentialHTML = ''
    let tooltipNonEssentialHTML = ''

    const response = await MojangRestAPI.status()
    let statuses
    if(response.responseStatus === RestResponseStatus.SUCCESS) {
        statuses = response.data
    } else {
        loggerLanding.warn('Unable to refresh Mojang service status.')
        statuses = MojangRestAPI.getDefaultStatuses()
    }
    
    greenCount = 0
    greyCount = 0

    for(let i=0; i<statuses.length; i++){
        const service = statuses[i]

        const tooltipHTML = `<div class="mojangStatusContainer">
            <span class="mojangStatusIcon" style="color: ${MojangRestAPI.statusToHex(service.status)};">&#8226;</span>
            <span class="mojangStatusName">${service.name}</span>
        </div>`
        if(service.essential){
            tooltipEssentialHTML += tooltipHTML
        } else {
            tooltipNonEssentialHTML += tooltipHTML
        }

        if(service.status === 'yellow' && status !== 'red'){
            status = 'yellow'
        } else if(service.status === 'red'){
            status = 'red'
        } else {
            if(service.status === 'grey'){
                ++greyCount
            }
            ++greenCount
        }

    }

    if(greenCount === statuses.length){
        if(greyCount === statuses.length){
            status = 'grey'
        } else {
            status = 'green'
        }
    }
    
    document.getElementById('mojangStatusEssentialContainer').innerHTML = tooltipEssentialHTML
    document.getElementById('mojangStatusNonEssentialContainer').innerHTML = tooltipNonEssentialHTML
    document.getElementById('mojang_status_icon').style.color = MojangRestAPI.statusToHex(status)
}

const serverStatusRequests = new Map()
const serverStatusIntervalMs = 5000
const serverStatusTimeoutMs = 6000
const serverStatusOfflineThreshold = 2

async function probeMinecraftServer(server){
    let timeout
    const startedAt = performance.now()
    try {
        const response = await Promise.race([
            getServerStatus(-1, server.hostname, server.port),
            new Promise((_, reject) => {
                timeout = setTimeout(() => reject(new Error('Server status request timed out.')), serverStatusTimeoutMs)
            })
        ])
        return {
            state: 'online',
            players: response.players,
            pingMs: Math.round(performance.now() - startedAt),
            checkedAt: new Date()
        }
    } catch(err) {
        return { state: 'offline', checkedAt: new Date() }
    } finally {
        clearTimeout(timeout)
    }
}

function renderServerStatus({ state, players, pingMs, checkedAt }){
    const checkedHint = checkedAt
        ? '\n마지막 확인 ' + checkedAt.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })
        : ''
    refreshMinecraftServerStatus.title = '서버 상태 새로고침' + checkedHint
    const labels = {
        pending: '서버 상태 확인 중',
        unconfigured: '서버 준비 중',
        offline: '서버 응답 없음',
        online: '서버 온라인'
    }
    const light = document.getElementById('server_status_light')
    light.dataset.state = state
    light.hidden = state === 'online'
    light.title = labels[state]
    document.getElementById('landingPlayerLabel').textContent = state === 'online' ? '서버 열림' : labels[state]
    document.getElementById('player_count').textContent =
        state === 'online' && players ? players.online + ' / ' + players.max : '—'
    serverStatusPing.textContent = state === 'online' ? formatServerStatusPing(pingMs) : '—'
}

function formatServerStatusPing(pingMs){
    return Number.isFinite(pingMs) ? pingMs + ' ms' : '—'
}

function updateDisplayedServerStatus(status, serverName){
    const serverReopened = status.state === 'online' && consecutiveServerStatusFailures >= serverStatusOfflineThreshold
    consecutiveServerStatusFailures = status.state === 'offline' ? consecutiveServerStatusFailures + 1 : 0
    if(lastDisplayedServerStatus?.state === 'online' && status.state === 'offline'
        && consecutiveServerStatusFailures < serverStatusOfflineThreshold){
        serverStatusPing.textContent = formatServerStatusPing()
        return
    }
    lastDisplayedServerStatus = status
    renderServerStatus(status)
    if(serverReopened && process.platform === 'win32' && ConfigManager.getServerOnlineNotification()){
        ipcRenderer.send('serverOnlineNotification', serverName)
    }
}

async function refreshServerStatus(server){
    if(!server){
        const distro = await DistroAPI.getDistribution()
        server = distro.getServerById(ConfigManager.getSelectedServer())
    }
    if(!server?.hostname){
        const status = { state: 'unconfigured' }
        renderServerStatus(status)
        return status
    }

    const address = server.rawServer.address
    if(!serverStatusRequests.has(address)){
        const request = probeMinecraftServer(server).then(status => {
            if(currentLauncherAddress === address){
                updateDisplayedServerStatus(status, server.rawServer.name)
            }
            return status
        }).finally(() => serverStatusRequests.delete(address))
        serverStatusRequests.set(address, request)
    }
    return serverStatusRequests.get(address)
}

function confirmLocalGameLaunch(state){
    const unconfigured = state === 'unconfigured'
    return new Promise(resolve => {
        setOverlayContent(
            unconfigured ? '서버 준비 중' : '서버에 연결할 수 없습니다',
            unconfigured
                ? '서버 주소가 아직 등록되지 않았습니다. 서버에 접속하지 않고 Minecraft를 실행할까요?'
                : '서버가 닫혀 있거나 응답하지 않습니다. 서버에 접속하지 않고 Minecraft를 실행할까요?',
            'Minecraft 실행',
            '취소'
        )
        const finish = accepted => {
            toggleOverlay(false)
            resolve(accepted)
        }
        setOverlayHandler(() => finish(true))
        setDismissHandler(() => finish(false))
        toggleOverlay(true, true)
    })
}

refreshMojangStatuses()
// Server Status is refreshed in uibinder.js on distributionIndexDone.

// Refresh statuses every hour. The status page itself refreshes every day so...
let mojangStatusListener = setInterval(() => refreshMojangStatuses(true), 60*60*1000)
// Keep the server state current while the launcher is open.
setInterval(() => {
    if(currentLauncherAddress && !serverStatusRequests.has(currentLauncherAddress)){
        refreshServerStatus().catch(err => loggerLanding.warn('Unable to refresh Minecraft server status.', err))
    }
}, serverStatusIntervalMs)

/**
 * Shows an error overlay, toggles off the launch area.
 * 
 * @param {string} title The overlay title.
 * @param {string} desc The overlay description.
 */
function showLaunchFailure(title, desc, retry = null){
    appendLaunchRecord('실패 · ' + title.replace(/<[^>]*>/g, ''))
    setOverlayContent(title, desc, retry ? '다시 시도' : Lang.queryJS('landing.launch.okay'), '닫기')
    setDismissHandler(null)
    setOverlayHandler(retry ? () => {
        toggleOverlay(false)
        void retry()
    } : null)
    toggleOverlay(true, retry != null)
    toggleLaunchArea(false)
}

/* System (Java) Scan */

/**
 * Asynchronously scan the system for valid Java installations.
 * 
 * @param {boolean} launchAfter Whether we should begin to launch after scanning. 
 */
async function asyncSystemScan(effectiveJavaOptions, launchAfter = true, connectAddress = null){

    setLaunchDetails(Lang.queryJS('landing.systemScan.checking'))
    toggleLaunchArea(true)
    setLaunchPercentage(0, 100)

    const jvmDetails = await discoverBestJvmInstallation(
        ConfigManager.getDataDirectory(),
        effectiveJavaOptions.supported
    )

    if(jvmDetails == null) {
        appendLaunchRecord('호환 Java 없음 · 필요 버전 ' + effectiveJavaOptions.suggestedMajor)
        // If the result is null, no valid Java installation was found.
        // Show this information to the user.
        setOverlayContent(
            Lang.queryJS('landing.systemScan.noCompatibleJava'),
            Lang.queryJS('landing.systemScan.installJavaMessage', { 'major': effectiveJavaOptions.suggestedMajor }),
            Lang.queryJS('landing.systemScan.installJava'),
            Lang.queryJS('landing.systemScan.installJavaManually')
        )
        setOverlayHandler(async () => {
            setLaunchDetails(Lang.queryJS('landing.systemScan.javaDownloadPrepare'))
            toggleOverlay(false)
            
            try {
                await downloadJava(effectiveJavaOptions, launchAfter, connectAddress)
            } catch(err) {
                loggerLanding.error('Unhandled error in Java Download', err)
                showLaunchFailure(Lang.queryJS('landing.systemScan.javaDownloadFailureTitle'), Lang.queryJS('landing.systemScan.javaDownloadFailureText'), launchSelectedProfile)
            }
        })
        setDismissHandler(() => {
            $('#overlayContent').fadeOut(250, () => {
                //$('#overlayDismiss').toggle(false)
                setOverlayContent(
                    Lang.queryJS('landing.systemScan.javaRequired', { 'major': effectiveJavaOptions.suggestedMajor }),
                    Lang.queryJS('landing.systemScan.javaRequiredMessage', { 'major': effectiveJavaOptions.suggestedMajor }),
                    Lang.queryJS('landing.systemScan.javaRequiredDismiss'),
                    Lang.queryJS('landing.systemScan.javaRequiredCancel')
                )
                setOverlayHandler(() => {
                    toggleLaunchArea(false)
                    toggleOverlay(false)
                })
                setDismissHandler(() => {
                    toggleOverlay(false, true)

                    asyncSystemScan(effectiveJavaOptions, launchAfter, connectAddress)
                })
                $('#overlayContent').fadeIn(250)
            })
        })
        toggleOverlay(true, true)
    } else {
        // Java installation found, use this to launch the game.
        const javaExec = javaExecFromRoot(jvmDetails.path)
        ConfigManager.setJavaExecutable(ConfigManager.getSelectedServer(), javaExec)
        ConfigManager.save()

        // We need to make sure that the updated value is on the settings UI.
        // Just incase the settings UI is already open.
        settingsJavaExecVal.value = javaExec
        await populateJavaExecDetails(settingsJavaExecVal.value)

        // TODO Callback hell, refactor
        // TODO Move this out, separate concerns.
        if(launchAfter){
            await dlAsync(true, connectAddress)
        }
    }

}

async function downloadJava(effectiveJavaOptions, launchAfter = true, connectAddress = null) {
    const asset = await latestOpenJDK(
        effectiveJavaOptions.suggestedMajor,
        ConfigManager.getDataDirectory(),
        effectiveJavaOptions.distribution)

    if(asset == null){
        throw new Error(Lang.queryJS('landing.downloadJava.findJdkFailure'))
    }

    let extractListener
    let newJavaExec
    try {
        await downloadFile(asset.url, asset.path, ({ transferred }) => {
            if(Number.isFinite(asset.size) && asset.size > 0){
                setDownloadPercentage(Math.min(100, Math.trunc(transferred / asset.size * 100)))
            }
        })

        const expectedHash = typeof asset.hash === 'string' ? asset.hash.trim().toLowerCase() : ''
        if(!expectedHash || !await validateLocalFile(asset.path, asset.algo, expectedHash)){
            loggerLanding.error('Java download failed checksum verification.', asset.id)
            throw new Error(Lang.queryJS('landing.downloadJava.javaDownloadCorruptedError'))
        }

        remote.getCurrentWindow().setProgressBar(2)
        const message = Lang.queryJS('landing.downloadJava.extractingJava')
        let dots = 0
        setLaunchDetails(message)
        extractListener = setInterval(() => {
            dots = (dots + 1) % 4
            setLaunchDetails(message + '.'.repeat(dots))
        }, 750)

        newJavaExec = await extractJdk(asset.path)
        if(!newJavaExec || !await validateSelectedJvm(ensureJavaDirIsRoot(newJavaExec), effectiveJavaOptions.supported)){
            throw new Error(Lang.queryJS('landing.systemScan.javaDownloadFailureText'))
        }
    } finally {
        clearInterval(extractListener)
        remote.getCurrentWindow().setProgressBar(-1)
    }

    ConfigManager.setJavaExecutable(ConfigManager.getSelectedServer(), newJavaExec)
    ConfigManager.save()
    setLaunchDetails(Lang.queryJS('landing.downloadJava.javaInstalled'))
    await asyncSystemScan(effectiveJavaOptions, launchAfter, connectAddress)
}

// Keep reference to Minecraft Process
let proc
// Is DiscordRPC enabled
let hasRPC = false
// Joined server regex
// Change this if your server uses something different.
const GAME_JOINED_REGEX = /\[.+\]: Sound engine started/
const GAME_LAUNCH_REGEX = /^\[.+\]: (?:MinecraftForge .+ Initialized|ModLauncher .+ starting: .+|Loading Minecraft .+ with Fabric Loader .+)$/
const MIN_LINGER = 5000

function launchWindowsGame(builder, logger){
    // MSR_WINDOW_LIFECYCLE_V2
    if (!remote.app.isPackaged || ConfigManager.getReopenAfterGame()) {
        const client = proc = builder.build()
        const launcherWindow = remote.getCurrentWindow()
        let started = false

        const restoreLauncher = () => {
            if (!launcherWindow.isDestroyed()) {
                launcherWindow.show()
                if (launcherWindow.isMinimized()) {
                    launcherWindow.restore()
                }
                launcherWindow.focus()
            }
        }

        client.ref()

        client.once('spawn', () => {
            if (proc !== client) return

            started = true
            appendLaunchRecord('Java started - launcher hidden')

            if (!launcherWindow.isDestroyed()) {
                launcherWindow.hide()
            }
        })

        client.once('error', err => {
            if (proc !== client) return

            proc = null
            restoreLauncher()
            logger.error('Java process failed to start.', err)

            showLaunchFailure(
                'Java execution failed',
                'Check Java settings and try again.',
                launchSelectedProfile
            )
        })

        client.once('close', (code, signal) => {
            if (proc !== client) return

            proc = null
            restoreLauncher()
            toggleLaunchArea(false)

            appendLaunchRecord(
                'Game exited - launcher restored: ' +
                (Number.isInteger(code) ? code : 'unknown')
            )

            if (!started || code !== 0) {
                showLaunchFailure(
                    'Game exited unexpectedly',
                    'Check Minecraft logs and recent MOD changes.',
                    launchSelectedProfile
                )
            }
        })

        return
    }
    const client = proc = builder.build()
    let windowConfirmed = false
    const onGameWindowReady = (_event, pid) => {
        if(pid !== client.pid){
            return
        }
        ipcRenderer.removeListener('minecraftWindowReady', onGameWindowReady)
        if(proc !== client || client.exitCode != null || client.signalCode != null){
            return
        }
        windowConfirmed = true
        appendLaunchRecord('게임 창 확인 · 런처 종료')
        ipcRenderer.send('quitForMinecraft', pid)
    }
    client.once('spawn', () => {
        ipcRenderer.on('minecraftWindowReady', onGameWindowReady)
        ipcRenderer.send('watchMinecraftWindow', client.pid, client.nativePath, ConfigManager.getReopenAfterGame())
    })
    client.once('error', err => {
        proc = null
        logger.error('Java process failed to start.', err)
        showLaunchFailure('Java 실행 실패', '설정의 Java 경로가 유효한지 확인하세요.', launchSelectedProfile)
    })
    client.once('close', (code, signal) => {
        ipcRenderer.removeListener('minecraftWindowReady', onGameWindowReady)
        if(proc !== client){
            return
        }
        proc = null
        appendLaunchRecord('게임 종료 · 코드 ' + (Number.isInteger(code) ? code : '없음'))
        if(!windowConfirmed){
            showLaunchFailure('게임이 시작 중 종료되었습니다', 'Java 설정과 최근 추가한 모드를 확인한 뒤 다시 시도하세요.', launchSelectedProfile)
        }
    })
}

async function inspectGameAssets(server, onStage){
    const processor = new MojangIndexProcessor(ConfigManager.getCommonDirectory(), server.rawServer.minecraftVersion)
    await processor.init()
    let stage = 0
    const missing = await processor.validate(async () => {
        onStage(++stage, processor.totalStages())
    })
    return { processor, assets: Object.values(missing).flat() }
}

async function repairSelectedGameProfile(profile, showStatus){
    if(gameFileWorkActive || proc || document.getElementById('launch_button').disabled || settingsDistributionApply.disabled){
        showStatus('다른 런처 작업 또는 게임 실행이 끝난 뒤 다시 시도하세요.')
        return
    }
    gameFileWorkActive = true
    try {
        showStatus('게임 파일 검사 중…')
        const distro = await DistroAPI.getDistribution()
        const server = distro.getServerById(ConfigManager.getSelectedServer()) ?? distro.getMainServer()
        const { assets } = await inspectGameAssets(server, (stage, total) => showStatus(stage + '/' + total + '단계 검사 완료'))
        const count = await repairAssets(assets, (done, total) => showStatus(done + '/' + total + '개 게임 파일 복구 중…'))
        if(profile === 'fabric'){
            showStatus('Fabric 라이브러리 검사 및 복구 중…')
            await prepareFabric(path.join(ConfigManager.getCommonDirectory(), 'libraries'), server.rawServer.minecraftVersion)
        }
        showStatus('검사 완료 · 게임 파일 ' + count + '개 복구' + (profile === 'fabric' ? ' · Fabric 라이브러리 확인 완료' : ''))
    } catch(err){
        showStatus('복구 실패. 네트워크 및 저장 공간을 확인한 뒤 다시 시도하세요.')
    } finally {
        gameFileWorkActive = false
    }
}

async function dlAsync(login = true, connectAddress = null) {
    if(gameFileWorkActive || settingsDistributionApply.disabled){
        toggleLaunchArea(false)
        return
    }
    gameFileWorkActive = true
    try {
        return await runGameLaunch(login, connectAddress)
    } finally {
        gameFileWorkActive = false
    }
}

async function runGameLaunch(login, connectAddress){

    // Login parameter is temporary for debug purposes. Allows testing the validation/downloads without
    // launching the game.

    const loggerLaunchSuite = LoggerUtil.getLogger('LaunchSuite')
    const useFabric = launcherProfile.value === 'fabric'

    appendLaunchRecord('배포 설정 확인')
    setLaunchDetails(Lang.queryJS('landing.dlAsync.loadingServerInfo'))

    let distro

    try {
        distro = await DistroAPI.refreshDistributionOrFallback()
        onDistroRefresh(distro)
        if(DistroAPI.remoteAvailable === false) appendLaunchRecord('배포 서버 연결 실패 · 저장된 설정 사용')
    } catch(err) {
        loggerLaunchSuite.error('Unable to refresh distribution index.', err)
        showLaunchFailure(Lang.queryJS('landing.dlAsync.fatalError'), Lang.queryJS('landing.dlAsync.unableToLoadDistributionIndex'), launchSelectedProfile)
        return
    }

    const serv = distro.getServerById(ConfigManager.getSelectedServer())
    if(connectAddress && serv.rawServer.address !== connectAddress){
        showLaunchFailure('서버 주소가 변경되었습니다', '새 주소의 서버 상태를 확인한 뒤 다시 접속하세요.', launchSelectedProfile)
        return
    }

    if(login) {
        const account = ConfigManager.getSelectedAccount()
        if(!account){
            appendLaunchRecord('로그인 필요')
            toggleLaunchArea(false)
            loginOptionsViewOnLoginSuccess = VIEWS.landing
            loginOptionsViewOnLoginCancel = VIEWS.landing
            loginOptionsCancelEnabled(true)
            switchView(getCurrentView(), VIEWS.loginOptions)
            return
        }
        if(account.type === 'microsoft' && !await validateSelectedAccount()){
            appendLaunchRecord('Microsoft 로그인 갱신 실패')
            toggleLaunchArea(false)
            return
        }
    }

    setLaunchDetails(Lang.queryJS('landing.dlAsync.pleaseWait'))
    toggleLaunchArea(true)
    setLaunchPercentage(0, 100)

    let processor
    let assets
    try {
        appendLaunchRecord('게임 파일 검사')
        setLaunchDetails(Lang.queryJS('landing.dlAsync.validatingFileIntegrity'))
        const result = await inspectGameAssets(serv, (stage, total) => {
            setLaunchPercentage(Math.round(stage * 100 / total))
        })
        processor = result.processor
        assets = result.assets
    } catch(err) {
        loggerLaunchSuite.error('Error during file verification.', err)
        showLaunchFailure(Lang.queryJS('landing.dlAsync.errorDuringFileVerificationTitle'), '게임 파일 또는 버전 정보를 확인하지 못했습니다. 네트워크 연결과 저장 공간을 확인하세요.', launchSelectedProfile)
        return
    }

    if(assets.length > 0){
        appendLaunchRecord('게임 파일 복구 · 검사 대상 ' + assets.length + '개')
        setLaunchDetails(Lang.queryJS('landing.dlAsync.downloadingFiles'))
        setDownloadPercentage(0)
        try {
            await repairAssets(assets, (done, total) => setDownloadPercentage(Math.round(done * 100 / total)))
        } catch(err) {
            loggerLaunchSuite.error('Error during file download.', err)
            showLaunchFailure(Lang.queryJS('landing.dlAsync.errorDuringFileDownloadTitle'), '네트워크 연결과 저장 공간을 확인한 뒤 다시 시도하세요.', launchSelectedProfile)
            return
        } finally {
            remote.getCurrentWindow().setProgressBar(-1)
        }
    }

    setLaunchDetails(Lang.queryJS('landing.dlAsync.preparingToLaunch'))
    const versionData = await processor.getVersionJson()

    let fabricProfile = null
    if(useFabric){
        try {
            appendLaunchRecord('Fabric 라이브러리 검사')
            setLaunchDetails('Fabric 라이브러리 확인 중…')
            fabricProfile = await prepareFabric(path.join(ConfigManager.getCommonDirectory(), 'libraries'), versionData.id)
        } catch(err) {
            loggerLaunchSuite.error('Fabric setup failed.', err)
            showLaunchFailure('Fabric 준비 실패', 'Fabric 라이브러리를 받거나 검증하지 못했습니다. 네트워크 연결을 확인하세요.', launchSelectedProfile)
            return
        }
    }

    if(login) {
        const authUser = ConfigManager.getSelectedAccount()
        let authXuid = null
        if(authUser.type === 'microsoft' && JSON.stringify(versionData.arguments?.game || []).includes('${auth_xuid}')){
            authXuid = await LauncherAuthManager.getSelectedXboxXuid()
            if(authXuid == null){
                loggerLaunchSuite.warn('Unable to retrieve the Xbox user ID required by this Minecraft version.')
            }
        }
        loggerLaunchSuite.info(`Sending selected account (${authUser.displayName}) to ProcessBuilder.`)
        let pb = new ProcessBuilder(serv, versionData, fabricProfile, authUser, remote.app.getVersion(), authXuid, connectAddress != null && serv.rawServer.address === connectAddress)
        if(pb.useFabricProfile){
            try {
                const { prepareManagedFabricPack } = require('./assets/js/managed-fabric-pack')
                await prepareManagedFabricPack(pb.gameDir, serv.rawServer, DistroAPI.remoteAvailable === true)
            } catch(err) {
                loggerLaunchSuite.error('MSR Fabric pack setup failed.', err)
                showLaunchFailure('MSR MOD 설치 실패', err.message, launchSelectedProfile)
                return
            }
        }
        setLaunchDetails(Lang.queryJS('landing.dlAsync.launchingGame'))

        if(process.platform === 'win32'){
            try {
                appendLaunchRecord('Java 프로세스 시작 요청')
                launchWindowsGame(pb, loggerLaunchSuite)
            } catch(err) {
                loggerLaunchSuite.error('Error during launch', err)
                showLaunchFailure(Lang.queryJS('landing.dlAsync.errorDuringLaunchTitle'), Lang.queryJS('landing.dlAsync.checkConsoleForDetails'), launchSelectedProfile)
            }
            return
        }

        // const SERVER_JOINED_REGEX = /\[.+\]: \[CHAT\] [a-zA-Z0-9_]{1,16} joined the game/
        const SERVER_JOINED_REGEX = new RegExp(`\\[.+\\]: \\[CHAT\\] ${authUser.displayName} joined the game`)

        let ready = false
        let launchClient
        const onLoadComplete = () => {
            if(ready || proc !== launchClient){
                return
            }
            ready = true
            toggleLaunchArea(false)
            if(hasRPC){
                DiscordWrapper.updateDetails(Lang.queryJS('landing.discord.loading'))
                proc.stdout.on('data', gameStateChange)
            }
            proc.stdout.removeListener('data', tempListener)
            proc.stderr.removeListener('data', gameErrorListener)
        }
        const start = Date.now()

        // Attach a temporary listener to the client output.
        // Will wait for a certain bit of text meaning that
        // the client application has started, and we can hide
        // the progress bar stuff.
        const tempListener = function(data){
            if(data.split(/\r?\n/).some(line => GAME_LAUNCH_REGEX.test(line.trim()) || /Setting user:|Reloading ResourceManager:/.test(line))){
                const diff = Date.now()-start
                if(diff < MIN_LINGER) {
                    setTimeout(onLoadComplete, MIN_LINGER-diff)
                } else {
                    onLoadComplete()
                }
            }
        }

        // Listener for Discord RPC.
        const gameStateChange = function(data){
            data = data.trim()
            if(SERVER_JOINED_REGEX.test(data)){
                DiscordWrapper.updateDetails(Lang.queryJS('landing.discord.joined'))
            } else if(GAME_JOINED_REGEX.test(data)){
                DiscordWrapper.updateDetails(Lang.queryJS('landing.discord.joining'))
            }
        }

        const gameErrorListener = function(data){
            data = data.trim()
            if(data.indexOf('Could not find or load main class net.minecraft.launchwrapper.Launch') > -1){
                loggerLaunchSuite.error('Game launch failed, LaunchWrapper was not downloaded properly.')
                showLaunchFailure(Lang.queryJS('landing.dlAsync.errorDuringLaunchTitle'), Lang.queryJS('landing.dlAsync.launchWrapperNotDownloaded'))
            }
        }

        try {
            // Build Minecraft process.
            appendLaunchRecord('Java 프로세스 시작 요청')
            proc = pb.build()
            const client = launchClient = proc
            const startupTimer = setTimeout(onLoadComplete, 15000)
            client.once('error', err => {
                clearTimeout(startupTimer)
                loggerLaunchSuite.error('Java process failed to start.', err)
                showLaunchFailure('Java 실행 실패', '설정의 Java 경로가 유효한지 확인하세요.', launchSelectedProfile)
            })
            client.once('close', (code, signal) => {
                clearTimeout(startupTimer)
                proc = null
                appendLaunchRecord('게임 종료 · 코드 ' + (Number.isInteger(code) ? code : '없음'))
                if(code !== 0 && signal == null && client.pid != null){
                    showLaunchFailure('게임이 오류로 종료되었습니다', 'Java 설정을 확인하세요. Fabric으로 실행했다면 최근 추가한 모드를 꺼 보고 다시 시도하세요.', launchSelectedProfile)
                } else {
                    toggleLaunchArea(false)
                }
            })

            // Bind listeners to stdout.
            proc.stdout.on('data', tempListener)
            proc.stderr.on('data', gameErrorListener)

            setLaunchDetails(Lang.queryJS('landing.dlAsync.doneEnjoyServer'))

            // Init Discord Hook
            if(distro.rawDistribution.discord != null && serv.rawServer.discord != null){
                DiscordWrapper.initRPC(distro.rawDistribution.discord, serv.rawServer.discord)
                hasRPC = true
                proc.on('close', (code, signal) => {
                    loggerLaunchSuite.info('Shutting down Discord Rich Presence..')
                    DiscordWrapper.shutdownRPC()
                    hasRPC = false
                })
            }

        } catch(err) {

            loggerLaunchSuite.error('Error during launch', err)
            showLaunchFailure(Lang.queryJS('landing.dlAsync.errorDuringLaunchTitle'), Lang.queryJS('landing.dlAsync.checkConsoleForDetails'), launchSelectedProfile)

        }
    }

}

/**
 * News Loading Functions
 */

// DOM Cache
const newsContent                   = document.getElementById('newsContent')
const newsArticleTitle              = document.getElementById('newsArticleTitle')
const newsArticleDate               = document.getElementById('newsArticleDate')
const newsArticleAuthor             = document.getElementById('newsArticleAuthor')
const newsArticleComments           = document.getElementById('newsArticleComments')
const newsNavigationStatus          = document.getElementById('newsNavigationStatus')
const newsArticleContentScrollable  = document.getElementById('newsArticleContentScrollable')
const nELoadSpan                    = document.getElementById('nELoadSpan')

// News slide caches.
let newsActive = false
let newsGlideCount = 0

/**
 * Show the news UI via a slide animation.
 * 
 * @param {boolean} up True to slide up, otherwise false. 
 */
function slide_(up){
    const lCUpper = document.querySelector('#landingContainer > #upper')
    const lCLLeft = document.querySelector('#landingContainer > #lower > #left')
    const lCLCenter = document.querySelector('#landingContainer > #lower > #center')
    const lCLRight = document.querySelector('#landingContainer > #lower > #right')
    const landingContainer = document.getElementById('landingContainer')
    const newsContainer = document.querySelector('#landingContainer > #newsContainer')

    newsGlideCount++

    if(up){
        lCUpper.style.top = '-200vh'
        lCLLeft.style.top = '-200vh'
        lCLCenter.style.top = '-200vh'
        lCLRight.style.top = '-200vh'
        newsContainer.style.top = '0px'
        //date.toLocaleDateString('en-US', {month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: 'numeric'})
        //landingContainer.style.background = 'rgba(29, 29, 29, 0.55)'
        landingContainer.style.background = 'rgba(0, 0, 0, 0.50)'
        setTimeout(() => {
            if(newsGlideCount === 1){
                lCLCenter.style.transition = 'none'
            }
            newsGlideCount--
        }, 2000)
    } else {
        setTimeout(() => {
            newsGlideCount--
        }, 2000)
        landingContainer.style.background = null
        lCLCenter.style.transition = null
        newsContainer.style.top = '100%'
        lCUpper.style.top = '0px'
        lCLLeft.style.top = '0px'
        lCLCenter.style.top = '0px'
        lCLRight.style.top = '0px'
    }
}

// Bind news button.


// Array to store article meta.
let newsArr = null

// News load animation listener.
let newsLoadingListener = null

/**
 * Set the news loading animation.
 * 
 * @param {boolean} val True to set loading animation, otherwise false.
 */
function setNewsLoading(val){
    if(val){
        const nLStr = Lang.queryJS('landing.news.checking')
        let dotStr = '..'
        nELoadSpan.innerHTML = nLStr + dotStr
        newsLoadingListener = setInterval(() => {
            if(dotStr.length >= 3){
                dotStr = ''
            } else {
                dotStr += '.'
            }
            nELoadSpan.innerHTML = nLStr + dotStr
        }, 750)
    } else {
        if(newsLoadingListener != null){
            clearInterval(newsLoadingListener)
            newsLoadingListener = null
        }
    }
}

// Bind retry button.
newsErrorRetry.onclick = () => {
    $('#newsErrorFailed').fadeOut(250, () => {
        initNews()
        $('#newsErrorLoading').fadeIn(250)
    })
}

newsArticleContentScrollable.onscroll = (e) => {
    if(e.target.scrollTop > Number.parseFloat($('.newsArticleSpacerTop').css('height'))){
        newsContent.setAttribute('scrolled', '')
    } else {
        newsContent.removeAttribute('scrolled')
    }
}

/**
 * Reload the news without restarting.
 * 
 * @returns {Promise.<void>} A promise which resolves when the news
 * content has finished loading and transitioning.
 */
function reloadNews(){
    return new Promise((resolve, reject) => {
        $('#newsContent').fadeOut(250, () => {
            $('#newsErrorLoading').fadeIn(250)
            initNews().then(() => {
                resolve()
            })
        })
    })
}

let newsAlertShown = false

/**
 * Show the news alert indicating there is new news.
 */
function showNewsAlert(){
    newsAlertShown = true
    $(newsButtonAlert).fadeIn(250)
}

async function digestMessage(str) {
    const msgUint8 = new TextEncoder().encode(str)
    const hashBuffer = await crypto.subtle.digest('SHA-1', msgUint8)
    const hashArray = Array.from(new Uint8Array(hashBuffer))
    const hashHex = hashArray
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('')
    return hashHex
}

/**
 * Initialize News UI. This will load the news and prepare
 * the UI accordingly.
 * 
 * @returns {Promise.<void>} A promise which resolves when the news
 * content has finished loading and transitioning.
 */
async function initNews(){

    setNewsLoading(true)

    const news = await loadNews()

    newsArr = news?.articles || null

    if(newsArr == null){
        // News Loading Failed
        setNewsLoading(false)

        await $('#newsErrorLoading').fadeOut(250).promise()
        await $('#newsErrorFailed').fadeIn(250).promise()

    } else if(newsArr.length === 0) {
        // No News Articles
        setNewsLoading(false)

        ConfigManager.setNewsCache({
            date: null,
            content: null,
            dismissed: false
        })
        ConfigManager.save()

        await $('#newsErrorLoading').fadeOut(250).promise()
        await $('#newsErrorNone').fadeIn(250).promise()
    } else {
        // Success
        setNewsLoading(false)

        const lN = newsArr[0]
        const cached = ConfigManager.getNewsCache()
        let newHash = await digestMessage(lN.content)
        let newDate = new Date(lN.date)
        let isNew = false

        if(cached.date != null && cached.content != null){

            if(new Date(cached.date) >= newDate){

                // Compare Content
                if(cached.content !== newHash){
                    isNew = true
                    showNewsAlert()
                } else {
                    if(!cached.dismissed){
                        isNew = true
                        showNewsAlert()
                    }
                }

            } else {
                isNew = true
                showNewsAlert()
            }

        } else {
            isNew = true
            showNewsAlert()
        }

        if(isNew){
            ConfigManager.setNewsCache({
                date: newDate.getTime(),
                content: newHash,
                dismissed: false
            })
            ConfigManager.save()
        }

        const switchHandler = (forward) => {
            let cArt = parseInt(newsContent.getAttribute('article'))
            let nxtArt = forward ? (cArt >= newsArr.length-1 ? 0 : cArt + 1) : (cArt <= 0 ? newsArr.length-1 : cArt - 1)
    
            displayArticle(newsArr[nxtArt], nxtArt+1)
        }

        document.getElementById('newsNavigateRight').onclick = () => { switchHandler(true) }
        document.getElementById('newsNavigateLeft').onclick = () => { switchHandler(false) }
        await $('#newsErrorContainer').fadeOut(250).promise()
        displayArticle(newsArr[0], 1)
        await $('#newsContent').fadeIn(250).promise()
    }


}

/**
 * Add keyboard controls to the news UI. Left and right arrows toggle
 * between articles. If you are on the landing page, the up arrow will
 * open the news UI.
 */
document.addEventListener('keydown', (e) => {
    if(newsActive){
        if(e.key === 'ArrowRight' || e.key === 'ArrowLeft'){
            document.getElementById(e.key === 'ArrowRight' ? 'newsNavigateRight' : 'newsNavigateLeft').click()
        }
        // Interferes with scrolling an article using the down arrow.
        // Not sure of a straight forward solution at this point.
        // if(e.key === 'ArrowDown'){
        //     document.getElementById('newsButton').click()
        // }
    } else {
        if(getCurrentView() === VIEWS.landing){
            if(e.key === 'ArrowUp'){
                document.getElementById('newsButton').click()
            }
        }
    }
})

/**
 * Display a news article on the UI.
 * 
 * @param {Object} articleObject The article meta object.
 * @param {number} index The article index.
 */
function displayArticle(articleObject, index){
    newsArticleTitle.innerHTML = articleObject.title
    newsArticleTitle.href = articleObject.link
    newsArticleAuthor.innerHTML = 'by ' + articleObject.author
    newsArticleDate.innerHTML = articleObject.date
    newsArticleComments.innerHTML = articleObject.comments
    newsArticleComments.href = articleObject.commentsLink
    newsArticleContentScrollable.innerHTML = '<div id="newsArticleContentWrapper"><div class="newsArticleSpacerTop"></div>' + articleObject.content + '<div class="newsArticleSpacerBot"></div></div>'
    Array.from(newsArticleContentScrollable.getElementsByClassName('bbCodeSpoilerButton')).forEach(v => {
        v.onclick = () => {
            const text = v.parentElement.getElementsByClassName('bbCodeSpoilerText')[0]
            text.style.display = text.style.display === 'block' ? 'none' : 'block'
        }
    })
    newsNavigationStatus.innerHTML = Lang.query('ejs.landing.newsNavigationStatus', {currentPage: index, totalPages: newsArr.length})
    newsContent.setAttribute('article', index-1)
}

/**
 * Load news information from the RSS feed specified in the
 * distribution index.
 */
async function loadNews(){

    const distroData = await DistroAPI.getDistribution()
    if(!distroData.rawDistribution.rss) {
        loggerLanding.debug('No RSS feed provided.')
        return null
    }

    const promise = new Promise((resolve, reject) => {
        
        const newsFeed = distroData.rawDistribution.rss
    })

    return await promise
}
