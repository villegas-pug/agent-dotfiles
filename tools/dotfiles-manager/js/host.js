// Adaptador sobre la API de escritorio de Claude. Misma interfaz que host-mock.js.
import { norm, stripAnsi } from "./util.js";

const isMissing = (e) => /^(ENOENT|ENOTDIR)/.test(String(e?.message));

export function createDesktopHost(desktop, platform) {
  const { fs, childProcess: cp, shell } = desktop;
  let outsideDown = false; // execOutside no funcionó en esta sesión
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

    /**
     * Quita un enlace (o unión) sin seguir su destino, incluso si apunta a un volumen que ya no existe.
     * Si es posible comprobarlo, se niega a borrar algo que no sea un enlace.
     */
    async removeLink(path) {
      let confirmed = false; // PowerShell confirmó que es un punto de reanálisis
      let detail = "";
      // En Windows, PowerShell ve lo mismo que install.ps1 (un punto de reanálisis roto puede no parecer enlace a Node).
      // Solo borra si el elemento tiene el atributo ReparsePoint, y nunca de forma recursiva.
      if (platform === "win32" && /^[A-Za-z0-9 _.:/()@~-]+$/.test(path)) {
        // GetAttributes no sigue el enlace: sigue funcionando cuando el destino no se puede resolver, y Get-Item no.
        // Solo «no existe» cuenta como ya quitado; cualquier otro error (p. ej. el punto de montaje no resuelto) se informa.
        const script = `$p='${path}'; ` +
          "try { $a=[IO.File]::GetAttributes($p) } catch [IO.FileNotFoundException],[IO.DirectoryNotFoundException] { exit 0 } catch { Write-Output $_.Exception.Message; exit 1 }; " +
          "if (-not ($a -band [IO.FileAttributes]::ReparsePoint)) { exit 2 }; " +
          "try { if ($a -band [IO.FileAttributes]::Directory) { [IO.Directory]::Delete($p) } else { [IO.File]::Delete($p) } } catch { Write-Output $_.Exception.Message; exit 1 }; " +
          "try { [void][IO.File]::GetAttributes($p); exit 1 } catch [IO.FileNotFoundException],[IO.DirectoryNotFoundException] { exit 0 } catch { exit 1 }";
        const r = await this.exec("pwsh", ["-NoProfile", "-Command", script], { timeout: 20000 });
        if (r.code === 0) return;
        if (r.code === 2) throw new Error(`${path} es un archivo o carpeta real, no un enlace ni un punto de montaje roto: no se elimina.`);
        if (r.code === 1) confirmed = true; // sigue siendo un punto de reanálisis que .NET no pudo borrar
        detail = (r.out || r.err || "").trim();
      }
      const stat = await fs.lstat(path).catch(() => null); // un destino inalcanzable puede impedir la lectura
      // Un punto de montaje de volumen roto no se ve como enlace desde Node, pero se quita igual que uno: con rmdir sin /s,
      // que nunca borra contenido. Por eso, lo que no es un enlace solo se intenta con borrados no recursivos de carpetas
      // (quitan una carpeta vacía o un punto de montaje) y nunca con rm ni del, que borrarían un archivo real.
      const methods = [() => fs.rmdir(path)];
      const isLink = confirmed || !stat || stat.isSymbolicLink;
      if (isLink) methods.unshift(() => fs.rm(path));
      for (const remove of methods) {
        try { await remove(); return; } catch { /* se prueba el siguiente método */ }
      }
      if (platform === "win32") {
        const win = path.split("/").join("\\");
        const attempts = [["/c", "rmdir", win]];
        // Un punto de reanálisis con una etiqueta que ningún controlador resuelve no se puede abrir para borrarlo:
        // `fsutil reparsepoint delete` le quita la etiqueta (requiere administrador) y entonces del ya puede borrarlo.
        if (isLink) attempts.push(["/c", "del", "/f", "/q", "/a", win], ["/c", "fsutil", "reparsepoint", "delete", win], ["/c", "del", "/f", "/q", "/a", win]);
        for (const args of attempts) {
          if ((await run("cmd.exe", args, { timeout: 15000 })).code === 0 && !(args[1] === "fsutil")) return;
        }
      }
      throw new Error(`No se pudo quitar ${path}.${detail ? ` Windows respondió: ${detail}.` : ""} Si el punto de reanálisis no se puede borrar sin permisos elevados, abre PowerShell como administrador y ejecuta: fsutil reparsepoint delete "${path.split("/").join("\\")}" y luego del /f "${path.split("/").join("\\")}". Si es una carpeta con contenido, no se borra.`);
    },

    /**
     * Ejecuta un comando en un proceso INDEPENDIENTE de la app (lo crea el servicio WMI, no la app) y espera su resultado.
     * En algunos equipos Windows virtualiza AppData para los procesos de la app y estos no pueden tocar `AppData\Roaming`;
     * un proceso que no desciende de la app sí puede. La salida viaja por archivos en C:\Users\Public.
     * Devuelve { out, err, code } como exec, más `unavailable: true` si no se pudo crear el proceso.
     */
    async execOutside(file, args = [], { cwd, timeout = 120000 } = {}) {
      if (platform !== "win32") return this.exec(file, args, { cwd, timeout });
      if (outsideDown) return { out: "", err: "", code: 125, unavailable: true }; // ya falló en esta sesión: no se reintenta
      const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
      const exeRes = await this.exec(file, ["-NoProfile", "-Command", "[Environment]::ProcessPath"], { timeout: 15000 });
      const exe = exeRes.out.trim();
      if (exeRes.code !== 0 || !exe) return { out: "", err: exeRes.err, code: 127, unavailable: true };
      const out = `C:/Users/Public/dfm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.log`;
      const inner = `& ${q(exe)} ${args.map(q).join(" ")} *> ${q(out)}; Set-Content -LiteralPath ${q(`${out}.code`)} -Value $LASTEXITCODE`;
      const b64 = btoa(String.fromCharCode(...new Uint8Array(new Uint16Array([...inner].map((c) => c.charCodeAt(0))).buffer)));
      const cmdline = `"${exe}" -NoProfile -WindowStyle Hidden -EncodedCommand ${b64}`;
      const script = [
        "$ErrorActionPreference = 'Stop'",
        // ShowWindow = 0 (SW_HIDE): sin esto el proceso creado por WMI puede abrir una consola que parpadea al iniciar.
        "$startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }",
        `$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ${q(cmdline)}; ProcessStartupInformation = $startup${cwd ? `; CurrentDirectory = ${q(cwd.split("/").join("\\"))}` : ""} }`,
        "if ($r.ReturnValue -ne 0) { Write-Output ('No se pudo crear el proceso (' + $r.ReturnValue + ')'); exit 125 }",
        // Si en 6 s el proceso no ha creado ni su registro, no arrancó: se abandona para no dejar la app esperando.
        `$start = (Get-Date).AddSeconds(6); while (-not (Test-Path -LiteralPath ${q(out)}) -and -not (Test-Path -LiteralPath ${q(`${out}.code`)}) -and (Get-Date) -lt $start) { Start-Sleep -Milliseconds 200 }`,
        `if (-not (Test-Path -LiteralPath ${q(out)}) -and -not (Test-Path -LiteralPath ${q(`${out}.code`)})) { Write-Output 'El proceso independiente no arrancó.'; exit 125 }`,
        `$deadline = (Get-Date).AddMilliseconds(${Math.max(5000, timeout)})`,
        `while (-not (Test-Path -LiteralPath ${q(`${out}.code`)}) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 300 }`,
        `if (-not (Test-Path -LiteralPath ${q(`${out}.code`)})) { Write-Output 'Tiempo agotado esperando al proceso independiente.'; exit 124 }`,
        `Start-Sleep -Milliseconds 200; $text = if (Test-Path -LiteralPath ${q(out)}) { Get-Content -Raw -LiteralPath ${q(out)} } else { '' }`,
        `$code = [int](Get-Content -LiteralPath ${q(`${out}.code`)} | Select-Object -First 1)`,
        `Remove-Item -LiteralPath ${q(out)}, ${q(`${out}.code`)} -ErrorAction SilentlyContinue`,
        "Write-Output $text; exit $code",
      ].join("\n");
      const r = await this.exec(file, ["-NoProfile", "-Command", script], { timeout: timeout + 15000 });
      if (r.code === 125 || r.code === 127) { outsideDown = true; return { ...r, unavailable: true }; }
      return r;
    },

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
