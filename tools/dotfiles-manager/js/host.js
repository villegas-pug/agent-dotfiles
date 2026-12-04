// Adaptador sobre la API de escritorio de Claude. Misma interfaz que host-mock.js.
import { norm, stripAnsi } from "./util.js";

const isMissing = (e) => /^(ENOENT|ENOTDIR)/.test(String(e?.message));

export function createDesktopHost(desktop, platform) {
  const { fs, childProcess: cp, shell } = desktop;
  let pwshPath = null; // ruta absoluta de pwsh si no estaba en el PATH
  return {
    kind: "desktop",
    platform,
    homedir: async () => norm(await desktop.os.homedir()),

    async readText(path) {
      try { return (await fs.readFile(path, "utf8")).replace(/\r\n/g, "\n"); }
      catch (e) { if (isMissing(e)) return null; throw e; }
    },
    readBytes: async (path) => new Uint8Array(await fs.readFile(path)),
    writeText: (path, text) => fs.writeFile(path, text, "utf8"),
    async list(path) {
      try { return await fs.readdir(path); }
      catch (e) { if (isMissing(e)) return []; throw e; }
    },
    exists: (path) => fs.exists(path),
    lstat: (path) => fs.lstat(path),
    realpath: async (path) => norm(await fs.realpath(path)),
    mkdirp: (path) => fs.mkdir(path, { recursive: true }),
    copyFile: (from, to) => fs.copyFile(from, to),
    trash: (path) => shell.trashItem(path),
    async unlink(path) {
      try { await fs.rm(path); } catch { await fs.rmdir(path); }
    },
    openPath: (path) => shell.openPath(path),
    showInFolder: (path) => shell.showItemInFolder(path),

    /** spawn sin shell: los argumentos nunca pasan por cmd.exe ni sh. */
    async exec(file, args = [], opts = {}) {
      const r = await run(file, args, opts);
      if (r.code !== 127 || file !== "pwsh" || platform !== "win32") return r;
      // La app puede haberse abierto con un PATH sin pwsh aunque esté instalado: probamos sus rutas habituales.
      if (pwshPath) return run(pwshPath, args, opts);
      const home = norm(await desktop.os.homedir());
      for (const candidate of [
        "C:/Program Files/PowerShell/7/pwsh.exe",
        "C:/Program Files/PowerShell/7-preview/pwsh.exe",
        `${home}/AppData/Local/Microsoft/WindowsApps/pwsh.exe`,
        `${home}/AppData/Local/Microsoft/PowerShell/pwsh.exe`,
      ]) {
        const alt = await run(candidate, args, opts);
        if (alt.code !== 127) { pwshPath = candidate; return alt; }
      }
      return r;
    },
    setBadge: (text) => desktop.app.dock.setBadge(text).catch(() => false),
    setIcon: (url) => desktop.app.dock.setIcon(url).catch(() => null),
    permission: () => desktop.permissions.state("full-access"),
    requestPermission: () => desktop.permissions.request(["full-access"]),
    managePermissions: () => desktop.permissions.manage(),
  };

  function run(file, args = [], { cwd, input, timeout = 120000 } = {}) {
      return new Promise((resolve) => {
        let out = "";
        let err = "";
        let done = false;
        const p = cp.spawn(file, args, cwd ? { cwd } : {});
        const finish = (code) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve({ out: stripAnsi(out), err: stripAnsi(err), code });
        };
        const timer = setTimeout(() => {
          err += `\nTiempo agotado tras ${Math.round(timeout / 1000)} s.`;
          p.kill().catch(() => {});
          finish(124);
        }, timeout);
        p.stdout.on("data", (c) => { out += c; });
        p.stderr.on("data", (c) => { err += c; });
        p.on("error", (e) => { err += String(e?.message || e); finish(127); });
        p.on("close", (code) => finish(code ?? 1));
        p.on("exit", (code) => setTimeout(() => finish(code ?? 1), 300));
        const stdin = input != null ? p.stdin.write(input).then(() => p.stdin.end()) : p.stdin.end();
        stdin.catch(() => {});
      });
  }
}
