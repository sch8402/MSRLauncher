const { spawn } = require('child_process')
const os = require('os')
const path = require('path')

const watchScript = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
function Write-ReturnLog([string]$message) {
    if (!$env:MSR_GAME_RETURN_LOG) { return }
    try {
        [IO.File]::AppendAllText($env:MSR_GAME_RETURN_LOG, [DateTime]::Now.ToString('s') + ' ' + $message + [Environment]::NewLine)
    } catch {}
}
Write-ReturnLog "Watching game PID $env:MSR_GAME_PID"
$game = Get-Process -Id ([int]$env:MSR_GAME_PID)
# Open the process handle before polling so a reused PID cannot match later.
$null = $game.Handle
try {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class MinecraftWindow {
    private delegate bool EnumWindowsCallback(IntPtr window, IntPtr data);
    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsCallback callback, IntPtr data);
    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr window, StringBuilder result, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr window, StringBuilder result, int size);
    public static bool IsVisible(int gamePid) {
        bool found = false;
        EnumWindows(delegate(IntPtr window, IntPtr data) {
            uint owner;
            GetWindowThreadProcessId(window, out owner);
            if (owner != gamePid || !IsWindowVisible(window)) return true;
            var className = new StringBuilder(256);
            GetClassName(window, className, className.Capacity);
            var title = new StringBuilder(256);
            GetWindowText(window, title, title.Capacity);
            found = className.ToString().StartsWith("GLFW", StringComparison.Ordinal)
                || (className.ToString() != "#32770"
                    && title.ToString().StartsWith("Minecraft", StringComparison.OrdinalIgnoreCase));
            return !found;
        }, IntPtr.Zero);
        return found;
    }
}
'@
    while (!$game.HasExited) {
        if ([MinecraftWindow]::IsVisible($game.Id)) {
            [Console]::WriteLine('GAME_WINDOW_READY')
            break
        }
        Start-Sleep -Milliseconds 250
    }
} catch {
    Write-ReturnLog $_.Exception.Message
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally {
    $game.WaitForExit()
    try {
        if (Test-Path -LiteralPath $env:MSR_GAME_NATIVE_PATH) {
            Remove-Item -LiteralPath $env:MSR_GAME_NATIVE_PATH -Recurse -Force
        }
    } catch {
        [Console]::Error.WriteLine($_.Exception.Message)
    }
    $game.Dispose()
}
`

const reopenScript = String.raw`
$ErrorActionPreference = 'Stop'
$game = Get-Process -Id ([int]$env:MSR_GAME_PID) -ErrorAction SilentlyContinue
$launcher = Get-Process -Id ([int]$env:MSR_RETURN_LAUNCHER_PID) -ErrorAction SilentlyContinue
if ($launcher) { $null = $launcher.Handle }
if ($game) { $game.WaitForExit(); $game.Dispose() }
[Console]::WriteLine('Game exited')
if ($launcher) {
    $stopped = $launcher.WaitForExit(15000)
    $launcher.Dispose()
    if (!$stopped) { throw 'Previous launcher did not exit in time' }
}
$startup = New-Object Diagnostics.ProcessStartInfo
$startup.FileName = $env:MSR_RETURN_LAUNCHER_EXE
$startup.WorkingDirectory = [IO.Path]::GetDirectoryName($startup.FileName)
$startup.Arguments = '--reopen-after-game'
$startup.UseShellExecute = $false
$startup.EnvironmentVariables.Remove('ELECTRON_RUN_AS_NODE')
foreach ($key in @('MSR_GAME_PID', 'MSR_RETURN_LAUNCHER_PID', 'MSR_RETURN_LAUNCHER_EXE', 'MSR_RETURN_POWERSHELL', 'MSR_RETURN_SCRIPT')) {
    $startup.EnvironmentVariables.Remove($key)
}
$child = [Diagnostics.Process]::Start($startup)
[Console]::WriteLine("Launcher started with PID $($child.Id)")
$child.Dispose()
`

function powershellPath(){
    const systemRoot = process.env.SystemRoot || 'C:\\Windows'
    return path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

function watchWindowsGameWindow(pid, nativePath, logPath = ''){
    const directory = path.resolve(nativePath)
    if(path.dirname(directory) !== path.resolve(os.tmpdir()) || !/^msrgirin-game-[a-z0-9]+$/i.test(path.basename(directory))){
        throw new Error('Invalid temporary Minecraft directory.')
    }
    const command = Buffer.from(watchScript, 'utf16le').toString('base64')
    const watcher = spawn(powershellPath(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', command], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
            ...process.env,
            MSR_GAME_PID: String(pid),
            MSR_GAME_NATIVE_PATH: directory,
            MSR_GAME_RETURN_LOG: logPath
        }
    })
    watcher.unref()
    return watcher
}

function scheduleWindowsLauncherReturn(pid, launcherPath, logPath){
    const fs = require('node:fs')
    const log = fs.openSync(logPath, 'a')
    // A detached Node process keeps the wait alive after Electron and its pipes close.
    const bootstrap = `
        const { spawnSync } = require('node:child_process')
        const result = spawnSync(process.env.MSR_RETURN_POWERSHELL, [
            '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', process.env.MSR_RETURN_SCRIPT
        ], { windowsHide: true, stdio: 'inherit' })
        if(result.error) console.error(result.error)
        process.exitCode = result.status ?? 1
    `
    try {
        const helper = spawn(process.execPath, ['-e', bootstrap], {
            windowsHide: true,
            detached: true,
            stdio: ['ignore', log, log],
            env: {
                ...process.env,
                ELECTRON_RUN_AS_NODE: '1',
                MSR_GAME_PID: String(pid),
                MSR_RETURN_LAUNCHER_PID: String(process.pid),
                MSR_RETURN_LAUNCHER_EXE: launcherPath,
                MSR_RETURN_POWERSHELL: powershellPath(),
                MSR_RETURN_SCRIPT: Buffer.from(reopenScript, 'utf16le').toString('base64')
            }
        })
        helper.unref()
        return helper
    } finally {
        fs.closeSync(log)
    }
}

module.exports = { watchWindowsGameWindow, scheduleWindowsLauncherReturn }
