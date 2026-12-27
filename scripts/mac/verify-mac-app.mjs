// Checks a macOS .app without a Mac: recomputes every hash of the code signature seal
// and checks the static launch preconditions of an Electron bundle. It is written
// independently of the signing tool, so it does not repeat that tool's mistakes.
//
//   node verify-mac-app.mjs <path/to/App.app> [dir whose node_modules has @electron/packager]
//
// It checks hashes only. It does not evaluate certificates, and it cannot tell what
// Gatekeeper will say. Needs a file system with real symlinks and modes (Linux/macOS).
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** The plist module that @electron/packager itself uses, found from `tooling`/node_modules. */
export function loadPlist(tooling) {
  const packager = createRequire(path.resolve(tooling, 'package.json')).resolve('@electron/packager');
  return createRequire(packager)('plist');
}

const sha = (alg, buf) => crypto.createHash(alg).update(buf).digest();
const HASHES = { 1: ['sha1', 20], 2: ['sha256', 32], 3: ['sha256', 20], 4: ['sha384', 48] };
const MAGIC64 = 0xfeedfacf;
const FAT = 0xcafebabe;

/** @returns thin 64-bit slices of a Mach-O file, or null when it is not Mach-O. */
function machoSlices(buf) {
  if (buf.length < 32) return null;
  if (buf.readUInt32LE(0) === MAGIC64) return [buf];
  if (buf.readUInt32BE(0) !== FAT) return null;
  const n = buf.readUInt32BE(4);
  if (n > 16) return null; // a Java class file shares this magic
  return Array.from({ length: n }, (_, i) => {
    const off = buf.readUInt32BE(8 + i * 20 + 8);
    return buf.subarray(off, off + buf.readUInt32BE(8 + i * 20 + 12));
  });
}

export function isMacho(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(8);
    if (fs.readSync(fd, head, 0, 8, 0) < 8) return false;
    return head.readUInt32LE(0) === MAGIC64 || (head.readUInt32BE(0) === FAT && head.readUInt32BE(4) <= 16);
  } finally {
    fs.closeSync(fd);
  }
}

function parseMacho(buf) {
  const info = { cpu: buf.readUInt32LE(4), type: buf.readUInt32LE(12), dylibs: [], rpaths: [], minos: null, sig: null };
  const ver = (v) => `${v >>> 16}.${(v >>> 8) & 255}`;
  let off = 32;
  for (let i = 0; i < buf.readUInt32LE(16); i++) {
    const cmd = buf.readUInt32LE(off);
    const size = buf.readUInt32LE(off + 4);
    const str = () => {
      const s = buf.subarray(off + buf.readUInt32LE(off + 8), off + size);
      return s.subarray(0, s.indexOf(0) < 0 ? s.length : s.indexOf(0)).toString('utf8');
    };
    if (cmd === 0xc || cmd === 0x8000001f || cmd === 0x80000018) info.dylibs.push({ name: str(), weak: cmd === 0x80000018 });
    else if (cmd === 0x8000001c) info.rpaths.push(str());
    else if (cmd === 0x32) info.minos = ver(buf.readUInt32LE(off + 12));
    else if (cmd === 0x24) info.minos = ver(buf.readUInt32LE(off + 8));
    else if (cmd === 0x1d) info.sig = [buf.readUInt32LE(off + 8), buf.readUInt32LE(off + 12)];
    off += size;
  }
  return info;
}

function parseSignature(buf, [off, size]) {
  const sb = buf.subarray(off, off + size);
  if (sb.readUInt32BE(0) !== 0xfade0cc0) throw new Error('bad signature superblob');
  const blobs = new Map();
  for (let i = 0; i < sb.readUInt32BE(8); i++) {
    const at = sb.readUInt32BE(12 + i * 8 + 4);
    blobs.set(sb.readUInt32BE(12 + i * 8), sb.subarray(at, at + sb.readUInt32BE(at + 4)));
  }
  const dirs = [...blobs].filter(([slot]) => slot === 0 || (slot >= 0x1000 && slot < 0x1005)).map(([, cd]) => {
    const [alg, len] = HASHES[cd[37]];
    const identAt = cd.readUInt32BE(20);
    const hashAt = cd.readUInt32BE(16);
    const nSpecial = cd.readUInt32BE(24);
    return {
      alg,
      flags: cd.readUInt32BE(12),
      ident: cd.subarray(identAt, cd.indexOf(0, identAt)).toString(),
      nSpecial,
      nCode: cd.readUInt32BE(28),
      codeLimit: cd.readUInt32BE(32),
      pageSize: 2 ** cd[39],
      hashLen: len,
      slot: (n) => cd.subarray(hashAt + n * len, hashAt + (n + 1) * len), // negative n = special slot
      cdhash: sha(alg, cd).subarray(0, 20),
    };
  });
  return { blobs, dirs };
}

/** Checks all hashes in one Mach-O. `info` and `resources` are the files the special slots 1 and 3 bind. */
function checkMachoSignature(file, { info, resources } = {}, problems, label) {
  const result = [];
  for (const buf of machoSlices(fs.readFileSync(file))) {
    const m = parseMacho(buf);
    if (!m.sig) {
      problems.push(`${label}: not signed`);
      continue;
    }
    if (m.sig[0] + m.sig[1] !== buf.length) problems.push(`${label}: data after the signature`);
    const { blobs, dirs } = parseSignature(buf, m.sig);
    for (const cd of dirs) {
      if (cd.codeLimit !== m.sig[0]) problems.push(`${label}: codeLimit ${cd.codeLimit} != signature offset ${m.sig[0]}`);
      if (cd.nCode !== Math.ceil(cd.codeLimit / cd.pageSize)) problems.push(`${label}: wrong number of page hashes`);
      let bad = 0;
      for (let p = 0; p < cd.nCode; p++) {
        const page = buf.subarray(p * cd.pageSize, Math.min((p + 1) * cd.pageSize, cd.codeLimit));
        if (!sha(cd.alg, page).subarray(0, cd.hashLen).equals(cd.slot(p))) bad++;
      }
      if (bad) problems.push(`${label}: ${bad} of ${cd.nCode} page hashes differ`);
      const special = { 1: info, 2: blobs.get(2), 3: resources, 5: blobs.get(5), 7: blobs.get(7) };
      for (const [n, content] of Object.entries(special)) {
        const want = Number(n) <= cd.nSpecial ? cd.slot(-n) : null;
        const wantSet = want && !want.every((b) => b === 0);
        if (!content && !wantSet) continue;
        if (!wantSet) problems.push(`${label}: special slot ${n} is missing`);
        else if (!content) problems.push(`${label}: special slot ${n} is set but its content is missing`);
        else if (!sha(cd.alg, content).subarray(0, cd.hashLen).equals(want)) problems.push(`${label}: special slot ${n} differs`);
      }
    }
    result.push({ ...m, ...dirs.at(-1), entitlements: blobs.has(5), cms: (blobs.get(0x10000)?.length ?? 0) > 8, cdhashes: dirs.map((d) => d.cdhash) });
  }
  return result;
}

const walk = (dir, rel = '') =>
  fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    const r = rel ? `${rel}/${e.name}` : e.name;
    return e.isDirectory() ? walk(dir, r) : [r];
  });

/** Verifies one bundle (.app or .framework) and, recursively, the code nested in it. */
function checkBundle(plist, bundle, root, problems, found) {
  const label = path.relative(path.dirname(root), bundle);
  const isFramework = bundle.endsWith('.framework');
  const base = isFramework ? fs.realpathSync(path.join(bundle, 'Versions/Current')) : path.join(bundle, 'Contents');
  const infoPath = path.join(base, isFramework ? 'Resources/Info.plist' : 'Info.plist');
  const info = plist.parse(fs.readFileSync(infoPath, 'utf8'));
  const mainRel = isFramework ? info.CFBundleExecutable : `MacOS/${info.CFBundleExecutable}`;
  const sealPath = path.join(base, '_CodeSignature/CodeResources');
  if (!fs.existsSync(sealPath)) {
    problems.push(`${label}: no _CodeSignature/CodeResources`);
    return null;
  }
  const seal = fs.readFileSync(sealPath);
  const main = checkMachoSignature(path.join(base, mainRel), { info: fs.readFileSync(infoPath), resources: seal }, problems, `${label} (main)`);
  found.push({ label, main: main[0] });
  if (main[0] && main[0].ident !== info.CFBundleIdentifier) problems.push(`${label}: identifier ${main[0].ident} != ${info.CFBundleIdentifier}`);

  const { files = {}, files2 = {}, rules2 = {} } = plist.parse(seal.toString('utf8'));
  const nested = [];
  for (const [rel, entry] of Object.entries(files2)) {
    const full = path.join(base, rel);
    const st = fs.lstatSync(full, { throwIfNoEntry: false });
    if (!st) {
      if (!entry.optional) problems.push(`${label}: sealed file is missing: ${rel}`);
    } else if (entry.symlink !== undefined) {
      if (!st.isSymbolicLink() || fs.readlinkSync(full) !== entry.symlink) problems.push(`${label}: symlink differs: ${rel}`);
    } else if (entry.cdhash) {
      nested.push(rel);
      let code;
      if (st.isDirectory()) code = checkBundle(plist, full, root, problems, found);
      else {
        code = checkMachoSignature(full, {}, problems, `${label}/${rel}`);
        found.push({ label: `${label}/${rel}`, main: code[0] });
      }
      if (!code?.some((c) => c.cdhashes.some((h) => h.equals(entry.cdhash)))) problems.push(`${label}: cdhash differs: ${rel}`);
    } else if (!st.isFile() || !sha('sha256', fs.readFileSync(full)).equals(entry.hash2)) {
      problems.push(`${label}: hash2 differs: ${rel}`);
    }
  }
  for (const [rel, entry] of Object.entries(files)) {
    const full = path.join(base, rel);
    const want = Buffer.isBuffer(entry) ? entry : entry.hash;
    if (!want) continue;
    if (!fs.existsSync(full)) {
      if (!entry.optional) problems.push(`${label}: sealed (v1) file is missing: ${rel}`);
    } else if (!sha('sha1', fs.readFileSync(full)).equals(want)) problems.push(`${label}: v1 hash differs: ${rel}`);
  }
  const allowed = isFramework ? (n) => n === 'Versions' || fs.lstatSync(path.join(bundle, n)).isSymbolicLink() : (n) => n === 'Contents';
  for (const n of fs.readdirSync(bundle)) if (!allowed(n)) problems.push(`${label}: unsealed content in the bundle root: ${n}`);
  // Reverse direction: every file on disk must be sealed, nested code, or omitted by a rule.
  const omit = Object.entries(rules2).filter(([, r]) => r?.omit).map(([re]) => new RegExp(re));
  for (const rel of walk(base)) {
    if (rel in files2 || rel === mainRel || rel === '_CodeSignature/CodeResources') continue;
    if (rel === 'CodeResources') continue; // a stapled notarization ticket, added after signing
    if (nested.some((n) => rel.startsWith(`${n}/`)) || omit.some((re) => re.test(rel))) continue;
    problems.push(`${label}: file is not sealed: ${rel}`);
  }
  // Mach-O sealed only as data, not as code. Apple's codesign does this too under Resources/.
  for (const rel of Object.keys(files2)) {
    const full = path.join(base, rel);
    if (!files2[rel].hash2 || files2[rel].symlink || !fs.existsSync(full) || !isMacho(full)) continue;
    const code = checkMachoSignature(full, {}, problems, `${label}/${rel}`);
    found.push({ label: `${label}/${rel} [sealed as resource]`, main: code[0] });
  }
  return main;
}

/** Static launch preconditions, from Electron's main_application_bundle.mm and electron_main_delegate_mac.mm. */
function checkElectronLayout(plist, app, problems) {
  const contents = path.join(app, 'Contents');
  const frameworks = path.join(contents, 'Frameworks');
  const info = plist.parse(fs.readFileSync(path.join(contents, 'Info.plist'), 'utf8'));
  const suffixes = [' Helper', ' Helper (Plugin)', ' Helper (Renderer)', ' Helper (GPU)'];
  if (!info.ElectronMainProcess && / Helper( \((Plugin|Renderer|GPU)\))?$/.test(info.CFBundleExecutable)) {
    problems.push(`CFBundleExecutable "${info.CFBundleExecutable}" makes Electron treat the main process as a helper`);
  }
  for (const s of suffixes) {
    const exe = path.join(frameworks, `${info.CFBundleName}${s}.app/Contents/MacOS/${info.CFBundleName}${s}`);
    if (!fs.existsSync(exe)) problems.push(`helper not found: ${exe}`);
  }
  for (const f of [path.join(contents, 'Resources', info.CFBundleIconFile), path.join(contents, 'Resources/app.asar')]) {
    if (!fs.existsSync(f)) problems.push(`missing: ${f}`);
  }
  // Every executable: exec bit set, and all bundled libraries it needs resolve.
  const exes = walk(contents).map((r) => path.join(contents, r)).filter((f) => fs.lstatSync(f).isFile() && isMacho(f));
  const mainExe = path.join(contents, 'MacOS', info.CFBundleExecutable);
  for (const file of exes) {
    if ((fs.statSync(file).mode & 0o111) !== 0o111) problems.push(`not executable: ${file}`);
    for (const m of machoSlices(fs.readFileSync(file)).map(parseMacho)) {
      const own = path.dirname(file);
      const exeDir = m.type === 2 ? own : path.dirname(mainExe);
      const expand = (p) => p.replace('@executable_path', exeDir).replace('@loader_path', own);
      // A library also searches the run paths of the executable that loads it.
      const rpaths = [...m.rpaths, ...(m.type === 2 ? [] : parseMacho(machoSlices(fs.readFileSync(mainExe))[0]).rpaths)].map(expand);
      for (const { name, weak } of m.dylibs) {
        if (weak || /^\/(System|usr\/lib)\//.test(name)) continue;
        const tries = name.startsWith('@rpath/') ? rpaths.map((r) => path.join(r, name.slice(7))) : [expand(name)];
        if (!tries.some((t) => fs.existsSync(t))) problems.push(`${path.relative(app, file)}: cannot resolve ${name}`);
      }
    }
  }
  return info;
}

/** @returns {{problems: string[], code: {label: string, main: object}[], info: object}} */
export function verifyMacApp(plist, app) {
  const problems = [];
  const code = [];
  const root = path.resolve(app);
  checkBundle(plist, root, root, problems, code);
  const info = checkElectronLayout(plist, root, problems);
  return { problems, code, info };
}

export function formatReport({ problems, code, info }) {
  const lines = code.map(({ label, main }) =>
    main
      ? `  ${main.cdhash.toString('hex')} flags=0x${main.flags.toString(16)} ${main.alg} minos=${main.minos} ent=${main.entitlements ? 'yes' : 'no'} cms=${main.cms ? 'yes' : 'no'} id=${main.ident}  ${label}`
      : `  UNSIGNED  ${label}`,
  );
  return [
    `${info.CFBundleName} ${info.CFBundleShortVersionString} (${info.CFBundleIdentifier}), macOS ${info.LSMinimumSystemVersion}+`,
    ...lines,
    ...problems.map((p) => `PROBLEM: ${p}`),
    problems.length ? `FAILED: ${problems.length} problem(s)` : `OK: seal and layout are consistent (${code.length} code objects)`,
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [app, tooling = process.cwd()] = process.argv.slice(2);
  const report = verifyMacApp(loadPlist(tooling), app);
  console.log(formatReport(report));
  process.exitCode = report.problems.length ? 1 : 0;
}
