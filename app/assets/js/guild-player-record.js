const { recordsEndpoint, recordKey, getRecords, getOfflineRecords, linkRecords } = require('./play-records-client')

function createGuildPlayerRecord(root, config, safeStorage, lang){
    const find = selector => root.querySelector(selector)
    const time = find('#guildPlayedTime')
    const seen = find('#guildLastPlayed')
    const status = find('#guildRecordStatus')
    const link = find('#guildRecordLink')
    const form = find('#guildRecordLinkForm')
    const code = find('#guildRecordCode')
    const submit = find('#guildRecordSubmit')
    const cancel = find('#guildRecordCancel')
    const picture = find('#guildPlayerFace')
    const defaultFace = picture.getAttribute('src')
    const label = (key, values) => lang.queryJS('landing.playRecords.' + key, values)
    const relative = new Intl.RelativeTimeFormat(label('locale'), { numeric: 'always' })
    let active
    let operation
    let accountId
    const storageAvailable = () => safeStorage?.isEncryptionAvailable() === true

    function state(message, canLink = false){
        status.textContent = message ? label(message) : ''
        status.hidden = !message
        link.hidden = !canLink
    }

    function closeForm(){
        form.hidden = true
        code.value = ''
        submit.disabled = false
    }

    function resetValues(){
        time.textContent = '—'
        seen.textContent = '—'
        seen.removeAttribute('title')
    }

    function readSavedToken(key){
        const encrypted = config.getPlayRecordLink(key)
        return encrypted && storageAvailable() ? safeStorage.decryptString(Buffer.from(encrypted, 'base64')) : null
    }

    function readLegacyOfflineToken(key){
        try {
            return readSavedToken(key)
        } catch {
            // The Offline flow can work without a saved private link.
            return null
        }
    }

    function showRecord(record){
        const hours = Math.floor(record.playedSeconds / 3600)
        const minutes = Math.floor(record.playedSeconds / 60) % 60
        time.textContent = hours ? label('hoursMinutes', { hours, minutes })
            : minutes ? label('minutes', { minutes })
                : record.playedSeconds ? label('underMinute') : label('minutes', { minutes: 0 })
        if(record.online){
            seen.textContent = label('online')
            seen.removeAttribute('title')
        } else if(record.lastPlayedAt === null){
            seen.textContent = '—'
            seen.removeAttribute('title')
        } else {
            const elapsed = Math.max(0, Date.now() - record.lastPlayedAt)
            const minutesAgo = Math.floor(elapsed / 60_000)
            seen.textContent = minutesAgo < 1 ? label('justNow')
                : minutesAgo < 60 ? relative.format(-minutesAgo, 'minute')
                    : minutesAgo < 1440 ? relative.format(-Math.floor(minutesAgo / 60), 'hour')
                        : relative.format(-Math.floor(minutesAgo / 1440), 'day')
            seen.title = new Intl.DateTimeFormat(label('locale'), { dateStyle: 'short', timeStyle: 'short' }).format(record.lastPlayedAt)
        }
        state()
    }

    async function refresh(){
        if(!active || operation || !form.hidden) return
        const target = active
        if(target.offlineName != null){
            const controller = operation = new AbortController()
            try {
                let record = await getOfflineRecords(target.base, target.offlineName, controller.signal)
                if(active !== target) return
                if(record == null){
                    const legacyToken = readLegacyOfflineToken(target.privateKey)
                    if(legacyToken){
                        record = await getRecords(target.base, legacyToken, controller.signal)
                        if(active !== target) return
                    }
                }
                if(record == null){
                    resetValues()
                    state('offlineNotFound')
                } else {
                    showRecord(record)
                }
            } catch {
                if(active === target) state('unavailable')
            } finally {
                if(operation === controller) operation = null
            }
            return
        }
        let token
        try {
            token = readSavedToken(target.privateKey)
        } catch {
            state('linkNeeded', true)
            return
        }
        if(!token){
            const available = storageAvailable()
            state(available ? 'linkNeeded' : 'storageUnavailable', available)
            return
        }
        const controller = operation = new AbortController()
        try {
            const record = await getRecords(target.base, token, controller.signal)
            if(active !== target) return
            if(record == null){
                config.setPlayRecordLink(target.privateKey, null)
                resetValues()
                state('linkExpired', true)
            } else {
                showRecord(record)
            }
        } catch {
            if(active === target) state('unavailable')
        } finally {
            if(operation === controller) operation = null
        }
    }

    function select(account, server){
        const nextAccount = account?.uuid?.replaceAll('-', '')
        if(nextAccount !== accountId){
            accountId = nextAccount
            picture.src = /^[0-9a-f]{32}$/i.test(accountId ?? '')
                ? 'https://mc-heads.net/avatar/' + accountId + '/48' : defaultFace
        }
        let base
        try {
            if(server?.playRecordsUrl) base = recordsEndpoint(server.playRecordsUrl)
        } catch {
            // An unavailable optional endpoint should not affect play or account selection.
        }
        if(!nextAccount || !base){
            active = null
            operation?.abort()
            operation = null
            closeForm()
            resetValues()
            state(nextAccount ? 'notConfigured' : 'signIn')
            return
        }
        const offlineName = account.type === 'offline' ? (account.displayName ?? '') : null
        // Leave the persisted storage key unchanged for accounts that use a private link.
        const accountKey = (account.type ?? '') + ':' + nextAccount.toLowerCase()
        const privateKey = recordKey(server.id, base, accountKey)
        const key = offlineName == null ? privateKey : recordKey(server.id, base, JSON.stringify([accountKey, offlineName]))
        if(active?.key === key){
            void refresh()
            return
        }
        operation?.abort()
        operation = null
        active = { base, key, privateKey, offlineName }
        closeForm()
        resetValues()
        state('loading')
        void refresh()
    }

    picture.addEventListener('error', () => {
        if(picture.getAttribute('src') !== defaultFace) picture.src = defaultFace
    })
    link.addEventListener('click', () => {
        if(!active || active.offlineName != null) return
        state('linkInstructions')
        form.hidden = false
        code.focus()
    })
    cancel.addEventListener('click', () => {
        operation?.abort()
        operation = null
        closeForm()
        void refresh()
        if(!link.hidden) link.focus()
    })
    form.addEventListener('submit', async event => {
        event.preventDefault()
        if(!active || active.offlineName != null || operation) return
        const target = active
        const submitted = code.value.trim()
        if(!storageAvailable()){
            closeForm()
            state('storageUnavailable')
            return
        }
        submit.disabled = true
        state('linking')
        const controller = operation = new AbortController()
        try {
            const token = await linkRecords(target.base, submitted, controller.signal)
            if(active !== target || controller.signal.aborted) return
            if(token == null){
                state('invalidCode')
                code.focus()
                return
            }
            const encrypted = safeStorage.encryptString(token).toString('base64')
            config.setPlayRecordLink(target.privateKey, encrypted)
            closeForm()
            state('loading')
        } catch {
            if(active === target && !controller.signal.aborted) state('unavailable')
        } finally {
            if(operation === controller){
                operation = null
                submit.disabled = false
                if(form.hidden) void refresh()
            }
        }
    })
    setInterval(() => { if(!root.ownerDocument.hidden) void refresh() }, 60_000)
    return { select }
}

module.exports = { createGuildPlayerRecord }
