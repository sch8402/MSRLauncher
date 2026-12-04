const fs = require('fs')
const path = require('path')
const { createHash } = require('crypto')
const AdmZip = require('adm-zip')

const bundle = path.join(__dirname, '..', 'managed-mods')

const legacyHashes = new Set([
    'AF7CB91D3042A80F39F831D462236A8929E0694413C23D5F6D697D73D5DB96C1',
    'B4F331BEE9446C6BC37421A37D9109C205DC6CD0E13C0151E7125D2689446331',
    '44685FA2080B878E65DCECDDD687269075385B5DBB57BC79274E32EACE7DD701',
    'A6C41D413ABF85A63D73516EE65229E529B9DF3BBD05294B9BCE8122752A554B',
    'CA8C5EC59E3468F92B203188BFFF0194399A3A7E233000D9828530099D106F07',
    '7F4F070074A700607C6970CCE11C0A9E569ED9976287520446585AA20D5554EA',
    'BC6D7CDE0891D95E3CB8C44F74653FB95310D3C86B09EDE6D37AAFB4F8AD219C',
    '58B85A933FF76D4B22BD1DA45E9D2756E85C5B5C44F06EB756A54ABE4FBCAF97',
    'EFDD27D6A4939735B71BD8C44882C9EC83F9BBBA66A7883C18EEBB2589F117A3',
    'E258CE62847D9DD49EE78B757E79D896C99635D531728BF107C4F4A41B12ACDB',
    '50554ECA29258A0AFC0DF431FCC516B3373A78CFC24FEA95AA346A64E5722DFD',
    '7561F79EAA5CFC69FEE6237DB7E086C35B91A7396ABCF02DFFA68FBB5A21F157',
    '043E0B9742ED349750FDE9BB2FB7872B67EB5FE49583FD5207FA64318FEDF6C5',
    'A12FDFA9057B51AF1ED3A20E8EC14B761B36885D13E435E42A656E082317A912',
    'ED919EF0AEA4742DDC0B89DC13245AEC139B3FA6E014DEA0260D535C3AB38BFD',
    'E2E4A83F60D2267FDAAE444CCA2AFC5612EF2B77FBBE3FC669CED6A9B5AA0828'
])

function digest(file) {
    return createHash('sha256')
        .update(fs.readFileSync(file))
        .digest('hex').toUpperCase()
}

function modId(file) {
    const entry = new AdmZip(file).getEntry('fabric.mod.json')
    return entry
        ? JSON.parse(entry.getData().toString('utf8')).id
        : null
}

function verify(file, item) {
    if (fs.statSync(file).size !== item.bytes ||
        digest(file) !== item.sha256 ||
        modId(file) !== item.modId) {
        throw new Error('Bundled MOD integrity failure: ' + item.filename)
    }
}

function recover(mods, backup, plan) {
    for (const item of plan.install) {
        const destination = path.join(mods, item.filename)
        if (fs.existsSync(destination)) {
            if (digest(destination) !== item.sha256) {
                throw new Error('Modified MOD during recovery.')
            }
            fs.unlinkSync(destination)
        }
    }

    for (const item of plan.remove) {
        const saved = path.join(backup, item.filename)
        const destination = path.join(mods, item.filename)

        if (digest(saved) !== item.sha256) {
            throw new Error('Invalid MOD backup.')
        }

        if (fs.existsSync(destination)) {
            if (digest(destination) !== item.sha256) {
                throw new Error('MOD recovery conflict.')
            }
        } else {
            fs.copyFileSync(saved, destination, fs.constants.COPYFILE_EXCL)
        }
    }
}

function checkGameStopped() {
    const { execFileSync } = require('child_process')
    const script = "Get-CimInstance Win32_Process | Where-Object { $_.Name -in @('java.exe','javaw.exe') -and $_.CommandLine -match 'KnotClient|net\\.minecraft\\.client\\.main\\.Main' } | Select-Object -ExpandProperty ProcessId"
    const result = execFileSync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command', script
    ], { encoding: 'utf8', windowsHide: true }).trim()

    if (result) {
        throw new Error('Close Minecraft before updating MSR MODs.')
    }
}

function prepareBundledFabricPack(gameDir) {
    const pack = JSON.parse(fs.readFileSync(
        path.join(bundle, 'manifest.json'), 'utf8'
    ))

    const mods = path.join(gameDir, 'mods')
    const state = path.join(gameDir, '.msr-bundled-pack')
    const pending = path.join(state, 'pending.json')

    fs.mkdirSync(mods, { recursive: true })
    fs.mkdirSync(state, { recursive: true })

    if (fs.existsSync(pending)) {
        checkGameStopped()
        const plan = JSON.parse(fs.readFileSync(pending, 'utf8'))

        if (!/^backup-[a-z0-9]+$/i.test(plan.directory)) {
            throw new Error('Invalid recovery directory.')
        }

        for (const row of [...plan.install, ...plan.remove]) {
            if (path.basename(row.filename) !== row.filename ||
                !/^[a-f0-9]{64}$/i.test(row.sha256)) {
                throw new Error('Invalid recovery record.')
            }
        }

        recover(mods, path.join(state, plan.directory), plan)
        fs.unlinkSync(pending)
    }

    for (const item of pack) {
        verify(path.join(bundle, item.filename), item)
    }

    const existing = fs.readdirSync(mods)
        .filter(name => name.toLowerCase().endsWith('.jar'))
        .map(filename => {
            const file = path.join(mods, filename)
            return { filename, modId: modId(file), file }
        })

    const remove = []
    const install = []

    for (const item of pack) {
        const matching = existing.filter(row => row.modId === item.modId)

        let present = false

        for (const row of matching) {
            const sha256 = digest(row.file)

            if (row.filename === item.filename &&
                sha256 === item.sha256) {
                present = true
                continue
            }

            if (sha256 !== item.sha256 && !legacyHashes.has(sha256)) {
                throw new Error('Unrecognized existing MOD: ' + row.filename)
            }

            remove.push({ filename: row.filename, sha256 })
        }

        if (!present) {
            const destination = path.join(mods, item.filename)

            if (fs.existsSync(destination) &&
                !remove.some(row => row.filename === item.filename)) {
                throw new Error('MOD filename conflict.')
            }

            install.push(item)
        }
    }

    if (!remove.length && !install.length) {
        return
    }

    checkGameStopped()
    const backup = fs.mkdtempSync(path.join(state, 'backup-'))

    for (const item of remove) {
        const saved = path.join(backup, item.filename)

        fs.copyFileSync(path.join(mods, item.filename), saved)

        if (digest(saved) !== item.sha256) {
            throw new Error('MOD backup verification failed.')
        }
    }

    for (const item of install) {
        const staged = path.join(backup, 'new-' + item.filename)
        fs.copyFileSync(path.join(bundle, item.filename), staged)
        verify(staged, item)
    }

    const plan = {
        directory: path.basename(backup),
        remove,
        install
    }

    fs.writeFileSync(pending, JSON.stringify(plan), { flag: 'wx' })

    try {
        for (const item of remove) {
            fs.unlinkSync(path.join(mods, item.filename))
        }

        for (const item of install) {
            fs.copyFileSync(
                path.join(backup, 'new-' + item.filename),
                path.join(mods, item.filename),
                fs.constants.COPYFILE_EXCL
            )
        }

        for (const item of pack) {
            verify(path.join(mods, item.filename), item)
        }
    } catch (error) {
        recover(mods, backup, plan)
        fs.unlinkSync(pending)
        throw error
    }

    fs.unlinkSync(pending)
    console.log('MSR bundled Fabric pack installed.')
}

module.exports = { prepareBundledFabricPack }