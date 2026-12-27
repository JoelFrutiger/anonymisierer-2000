// Builds a distributable Intel (darwin-x64) macOS .app zip without a Mac.
//
// On Windows the script downloads pinned tools, then runs itself inside WSL, because
// NTFS can keep neither the framework symlinks nor the unix modes. On Linux it runs
// directly. Usage (one command, from Windows or Linux):
//
//   node package-mac.mjs --app <built app dir> --name "Anonymisierer 2000"
//     --bundle-id ch.anonymisierer2000.app --version 1.0.0 --icon app.icns --out <dir>
//     [--extra <file or dir>]...   copied to Contents/Resources/<basename>
//     [--electron 43.10.1]         default: version of the installed "electron" package
//     [--tooling <dir>]            has node_modules/@electron/{packager,fuses}; default: cwd
//     [--cache <dir>]              verified downloads; default: <out>/.mac-cache
//     [--copyright <text>] [--distro Ubuntu] [--no-fuses]
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { formatReport, isMacho, loadPlist, verifyMacApp } from './verify-mac-app.mjs';
import { zipTree } from './zip-tree.mjs';

const NODE = {
  file: 'node-v24.24.0-linux-x64.tar.xz',
  url: 'https://nodejs.org/dist/v24.24.0/node-v24.24.0-linux-x64.tar.xz',
  sha256: 'e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17',
};
const RCODESIGN = {
  file: 'apple-codesign-0.29.0-x86_64-unknown-linux-musl.tar.gz',
  url: 'https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign%2F0.29.0/apple-codesign-0.29.0-x86_64-unknown-linux-musl.tar.gz',
  sha256: 'dbe85cedd8ee4217b64e9a0e4c2aef92ab8bcaaa41f20bde99781ff02e600002',
};
// Used only when the "electron" npm package (which has its own checksums.json) is not installed.
const ELECTRON_SHA256 = {
  '43.10.1': 'e858eedb493d9280a51c17bfb29c37416a22a702d61519adce85d3bd0ead6089',
  '45.8.2': '5f24b6b10fdc4c40ca1ff4927cc4f7f29a3743f63230a4970d10c282f5b8ab2f',
};

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const fail = (message) => {
  throw new Error(message);
};

function run(cmd, args, options = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 28, ...options });
  if (r.error) throw r.error;
  if (r.status !== 0) fail(`${path.basename(cmd)} ${args[0]} exited with ${r.status}\n${r.stdout ?? ''}${r.stderr ?? ''}`);
  return `${r.stdout ?? ''}${r.stderr ?? ''}`;
}

async function download(cache, { file, url, sha256: want }) {
  const target = path.join(cache, file);
  if (!fs.existsSync(target)) {
    console.log(`Downloading ${url}`);
    const res = await fetch(url);
    if (!res.ok) fail(`HTTP ${res.status} for ${url}`);
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(`${target}.part`));
    fs.renameSync(`${target}.part`, target);
  }
  const got = sha256(target);
  if (got !== want) fail(`sha256 mismatch for ${target}: ${got}, expected ${want}. Delete the file and retry.`);
  return target;
}

function electronSource(tooling, wanted) {
  const req = createRequire(path.join(tooling, 'package.json'));
  let installed;
  try {
    installed = req('electron/package.json').version;
  } catch {
    // not installed: fall back to the pinned table
  }
  const version = wanted ?? installed ?? fail('give --electron <version> or install the "electron" npm package');
  const file = `electron-v${version}-darwin-x64.zip`;
  const sum = (installed === version ? req('electron/checksums.json')[file] : undefined) ?? ELECTRON_SHA256[version];
  if (!sum) fail(`no known sha256 for ${file}; install electron@${version} or add it to ELECTRON_SHA256`);
  return { version, file, url: `https://github.com/electron/electron/releases/download/v${version}/${file}`, sha256: sum };
}

const toWsl = (p) => {
  const m = /^([A-Za-z]):[\\/](.*)$/.exec(path.resolve(p)) ?? fail(`not a local drive path: ${p}`);
  return `/mnt/${m[1].toLowerCase()}/${m[2].replaceAll('\\', '/')}`;
};

async function main() {
  const { values: o } = parseArgs({
    options: {
      app: { type: 'string' },
      name: { type: 'string' },
      'bundle-id': { type: 'string' },
      version: { type: 'string' },
      icon: { type: 'string' },
      out: { type: 'string' },
      extra: { type: 'string', multiple: true, default: [] },
      electron: { type: 'string' },
      tooling: { type: 'string', default: process.cwd() },
      cache: { type: 'string' },
      copyright: { type: 'string', default: '' },
      distro: { type: 'string', default: 'Ubuntu' },
      'no-fuses': { type: 'boolean', default: false },
    },
  });
  for (const k of ['app', 'name', 'bundle-id', 'version', 'icon', 'out']) if (!o[k]) fail(`--${k} is required`);
  if (!/^\d+\.\d+\.\d+$/.test(o.version)) fail('--version must look like 1.2.3');
  if (!/^[A-Za-z0-9.-]+$/.test(o['bundle-id'])) fail('--bundle-id may only contain A-Z a-z 0-9 . -');
  if (!/^[A-Za-z0-9][A-Za-z0-9 -]*$/.test(o.name)) fail('--name may only contain ASCII letters, digits, space and -');
  if (!fs.existsSync(path.join(o.app, 'package.json'))) fail(`no package.json in ${o.app}`);
  if (fs.readFileSync(o.icon).toString('latin1', 0, 4) !== 'icns') fail(`${o.icon} is not an .icns file`);
  for (const e of o.extra) if (!fs.existsSync(e)) fail(`--extra not found: ${e}`);

  const win = process.platform === 'win32';
  if (!win && process.platform !== 'linux') fail('run this on Windows (with WSL) or Linux');
  const map = win ? toWsl : (p) => path.resolve(p);
  fs.mkdirSync(o.out, { recursive: true });
  const cache = path.resolve(o.cache ?? path.join(o.out, '.mac-cache'));
  fs.mkdirSync(cache, { recursive: true });

  const electron = electronSource(path.resolve(o.tooling), o.electron);
  const files = {};
  for (const [key, spec] of Object.entries({ electron, rcodesign: RCODESIGN, ...(win && { node: NODE }) })) {
    files[key] = map(await download(cache, spec));
  }
  const zipName = `${o.name.replaceAll(' ', '-')}-${o.version}-mac-intel.zip`;
  const job = {
    name: o.name,
    bundleId: o['bundle-id'],
    version: o.version,
    copyright: o.copyright,
    fuses: !o['no-fuses'],
    electronVersion: electron.version,
    app: map(o.app),
    icon: map(o.icon),
    extra: o.extra.map(map),
    tooling: map(o.tooling),
    zip: map(path.join(o.out, zipName)),
    ...files,
  };
  // Options go through a JSON file, so that no shell or wsl.exe quoting is involved.
  const runDir = fs.mkdtempSync(path.join(cache, 'run-'));
  try {
    const jobFile = path.join(runDir, 'job.json');
    fs.writeFileSync(jobFile, JSON.stringify(job));
    const self = fileURLToPath(import.meta.url);
    let r;
    if (win) {
      const boot = path.join(runDir, 'boot.sh');
      fs.writeFileSync(
        boot,
        [
          'set -euo pipefail',
          'node_dir=$(mktemp -d /tmp/mac-node-XXXXXX)',
          'trap \'rm -rf "$node_dir"\' EXIT',
          'tar -xJf "$1" -C "$node_dir" --strip-components=1',
          '"$node_dir/bin/node" "$2" --worker "$3"',
          '',
        ].join('\n'),
      );
      r = spawnSync('wsl.exe', ['-d', o.distro, '--exec', 'bash', toWsl(boot), files.node, toWsl(self), toWsl(jobFile)], { stdio: 'inherit' });
    } else {
      r = spawnSync(process.execPath, [self, '--worker', jobFile], { stdio: 'inherit' });
    }
    if (r.error) throw r.error;
    if (r.status !== 0) fail(`packaging failed (exit ${r.status})`);
  } finally {
    fs.rmSync(runDir, { recursive: true, force: true });
  }
  const zip = path.join(path.resolve(o.out), zipName);
  console.log(`\n${zip}\n${fs.statSync(zip).size} bytes, sha256 ${sha256(zip)}`);
}

/** Copies a file or tree with normalized modes: files from /mnt/c all look like 0777. */
function stage(from, to) {
  fs.cpSync(from, to, { recursive: true, dereference: true });
  const fix = (p) => {
    if (fs.statSync(p).isDirectory()) {
      fs.chmodSync(p, 0o755);
      for (const n of fs.readdirSync(p)) fix(path.join(p, n));
    } else {
      fs.chmodSync(p, isMacho(p) ? 0o755 : 0o644);
    }
  };
  fix(to);
}

/** macOS shows this when it asks for the first time whether the app may use one of these places. */
const FOLDER_ACCESS = Object.fromEntries(
  ['DocumentsFolder', 'DesktopFolder', 'DownloadsFolder', 'NetworkVolumes', 'RemovableVolumes'].map((place) => [
    `NS${place}UsageDescription`,
    'Die App liest hier die ausgewählten Dokumente und legt die Ordner der Projekte an.',
  ]),
);

/**
 * Gives the bundle its final name. @electron/packager refuses names that end in " Helper",
 * because Electron treats a process whose *executable* ends like that as a helper process.
 * So the main executable keeps the name without spaces, and only the names the user sees and
 * the helper apps, which Electron looks up as "<CFBundleName> Helper*", get the real name.
 */
function applyDisplayName(plist, app, internal, name) {
  const edit = (file, change) => {
    const data = plist.parse(fs.readFileSync(file, 'utf8'));
    change(data);
    fs.writeFileSync(file, plist.build(data));
  };
  const frameworks = path.join(app, 'Contents/Frameworks');
  for (const entry of fs.readdirSync(frameworks)) {
    if (!entry.startsWith(`${internal} Helper`) || !entry.endsWith('.app')) continue;
    const oldBase = entry.slice(0, -4);
    const newBase = name + oldBase.slice(internal.length);
    const dir = path.join(frameworks, `${newBase}.app`);
    fs.renameSync(path.join(frameworks, entry), dir);
    fs.renameSync(path.join(dir, 'Contents/MacOS', oldBase), path.join(dir, 'Contents/MacOS', newBase));
    edit(path.join(dir, 'Contents/Info.plist'), (d) => {
      for (const k of ['CFBundleExecutable', 'CFBundleName', 'CFBundleDisplayName']) d[k] = d[k].replace(internal, name);
    });
  }
  edit(path.join(app, 'Contents/Info.plist'), (d) => {
    d.CFBundleName = name;
    d.CFBundleDisplayName = name;
  });
  const renamed = path.join(path.dirname(app), `${name}.app`);
  if (renamed !== app) fs.renameSync(app, renamed);
  return renamed;
}

async function worker(jobFile) {
  const job = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-package-'));
  const step = (text) => console.log(`[${(performance.now() / 1000).toFixed(1)}s] ${text}`);
  try {
    const req = createRequire(path.join(job.tooling, 'package.json'));
    const load = async (id) => import(pathToFileURL(req.resolve(id)).href);
    const { packager } = await load('@electron/packager');
    const plist = loadPlist(job.tooling);

    step('staging input');
    const input = path.join(work, 'in');
    fs.mkdirSync(path.join(input, 'extra'), { recursive: true });
    stage(job.app, path.join(input, 'app'));
    stage(job.icon, path.join(input, 'app.icns'));
    const extra = job.extra.map((from) => {
      const to = path.join(input, 'extra', path.basename(from));
      if (fs.existsSync(to)) fail(`two --extra entries are called ${path.basename(from)}`);
      stage(from, to);
      return to;
    });
    const zips = path.join(work, 'electron');
    fs.mkdirSync(zips);
    fs.copyFileSync(job.electron, path.join(zips, `electron-v${job.electronVersion}-darwin-x64.zip`));

    step(`packaging with Electron ${job.electronVersion}`);
    const internal = job.name.replaceAll(' ', '');
    const [outDir] = await packager({
      dir: path.join(input, 'app'),
      out: path.join(work, 'out'),
      name: internal,
      platform: 'darwin',
      arch: 'x64',
      electronVersion: job.electronVersion,
      electronZipDir: zips,
      appBundleId: job.bundleId,
      appVersion: job.version,
      appCategoryType: 'public.app-category.productivity',
      appCopyright: job.copyright || undefined,
      icon: path.join(input, 'app.icns'),
      extraResource: extra,
      extendInfo: FOLDER_ACCESS,
      asar: true,
      asarIntegrityDigest: false,
      prune: false,
      quiet: true,
    });
    if (!outDir) fail('@electron/packager skipped the darwin platform (no symlink support?)');
    const app = applyDisplayName(plist, path.join(outDir, `${internal}.app`), internal, job.name);
    // Electron and Chromium licence texts must travel with the binaries.
    const licences = path.join(app, 'Contents/Resources/electron-licenses');
    fs.mkdirSync(licences);
    for (const f of ['LICENSE', 'LICENSES.chromium.html']) fs.renameSync(path.join(outDir, f), path.join(licences, f));

    if (job.fuses) {
      const { flipFuses, FuseVersion, FuseV1Options: F } = await load('@electron/fuses');
      await flipFuses(app, {
        version: FuseVersion.V1,
        [F.RunAsNode]: false, // also disables child_process.fork(); use utilityProcess or worker_threads
        [F.EnableNodeOptionsEnvironmentVariable]: false,
        [F.EnableNodeCliInspectArguments]: false,
        [F.OnlyLoadAppFromAsar]: true,
      });
    }

    step('signing (ad hoc, no hardened runtime)');
    const rdir = path.join(work, 'rcodesign');
    fs.mkdirSync(rdir);
    run('tar', ['-xzf', job.rcodesign, '-C', rdir, '--strip-components=1']);
    const rcodesign = path.join(rdir, 'rcodesign');
    run(rcodesign, ['sign', '--config-file', '/dev/null', app]);

    step('zipping');
    const zip = path.join(work, 'app.zip');
    const count = await zipTree(outDir, `${job.name}.app`, zip);

    step('verifying the zip: extracting it again and recomputing the whole seal');
    const { extract } = await import(pathToFileURL(createRequire(req.resolve('@electron/packager')).resolve('@electron-internal/extract-zip')).href);
    const check = path.join(work, 'check');
    await extract(zip, { dir: check });
    const report = verifyMacApp(plist, path.join(check, `${job.name}.app`));
    console.log(formatReport(report));
    if (report.problems.length) fail('verification failed');

    fs.mkdirSync(path.dirname(job.zip), { recursive: true });
    fs.copyFileSync(zip, job.zip);
    step(`done, ${count} zip entries`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

await (process.argv[2] === '--worker' ? worker(process.argv[3]) : main()).catch((e) => {
  console.error(`ERROR: ${e.message}`);
  process.exitCode = 1;
});
