// Minimal ZIP writer that keeps what macOS bundles need: symlinks, unix modes and
// empty directories. No dependencies (node:zlib only). Runs on Linux/macOS, where
// lstat() reports real modes. ZIP32 only: refuses entries or archives >= 4 GiB.
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const deflateRaw = promisify(zlib.deflateRaw);
const MAX32 = 0xffffffff;

function listTree(root, rel = '') {
  const out = [];
  for (const name of fs.readdirSync(path.join(root, rel)).sort()) {
    const r = rel ? `${rel}/${name}` : name;
    const st = fs.lstatSync(path.join(root, r));
    out.push({ rel: r, st });
    if (st.isDirectory()) out.push(...listTree(root, r));
  }
  return out;
}

function dosTime(date) {
  const d = date.getUTCFullYear() < 1980 ? new Date(Date.UTC(1980, 0, 1)) : date;
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
    date: ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
}

/** Zip `parent/topName` so that `topName/` is the single top-level entry. */
export async function zipTree(parent, topName, zipPath, { date = new Date(), level = 9 } = {}) {
  const top = { rel: topName, st: fs.lstatSync(path.join(parent, topName)) };
  const entries = [top, ...listTree(path.join(parent, topName)).map((e) => ({ ...e, rel: `${topName}/${e.rel}` }))];
  if (entries.length > 0xffff) throw new Error(`too many zip entries: ${entries.length}`);
  const { time, date: day } = dosTime(date);
  const fd = fs.openSync(zipPath, 'w');
  const central = [];
  let offset = 0;
  const write = (buf) => {
    for (let done = 0; done < buf.length; ) done += fs.writeSync(fd, buf, done);
    offset += buf.length;
  };
  try {
    for (const { rel, st } of entries) {
      const full = path.join(parent, rel);
      let raw;
      let mode;
      if (st.isSymbolicLink()) {
        raw = Buffer.from(fs.readlinkSync(full), 'utf8');
        mode = 0o120755;
      } else if (st.isDirectory()) {
        raw = Buffer.alloc(0);
        mode = 0o040755;
      } else if (st.isFile()) {
        raw = fs.readFileSync(full);
        mode = 0o100000 | (st.mode & 0o777);
      } else {
        throw new Error(`unsupported file type: ${rel}`);
      }
      const name = Buffer.from(st.isDirectory() ? `${rel}/` : rel, 'utf8');
      const crc = zlib.crc32(raw);
      let data = raw;
      let method = 0;
      if (st.isFile() && raw.length > 0) {
        const packed = await deflateRaw(raw, { level });
        if (packed.length < raw.length) {
          data = packed;
          method = 8;
        }
      }
      if (raw.length >= MAX32 || offset + data.length >= MAX32) throw new Error('ZIP64 would be needed');

      // Fields shared by the local and the central header (26 bytes from "version needed").
      const common = Buffer.alloc(26);
      common.writeUInt16LE(20, 0);
      common.writeUInt16LE(0x0800, 2); // names are UTF-8
      common.writeUInt16LE(method, 4);
      common.writeUInt16LE(time, 6);
      common.writeUInt16LE(day, 8);
      common.writeUInt32LE(crc, 10);
      common.writeUInt32LE(data.length, 14);
      common.writeUInt32LE(raw.length, 18);
      common.writeUInt16LE(name.length, 22);

      const tail = Buffer.alloc(14);
      tail.writeUInt32LE(((mode << 16) | (st.isDirectory() ? 0x10 : 0)) >>> 0, 6);
      tail.writeUInt32LE(offset, 10);
      // 0x031e: made by unix (3), spec version 3.0. Without "unix" the modes are ignored.
      central.push(Buffer.concat([Buffer.from([0x50, 0x4b, 1, 2, 0x1e, 0x03]), common, tail, name]));

      write(Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), common, name]));
      write(data);
    }
    const cdOffset = offset;
    const cd = Buffer.concat(central);
    write(cd);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(cd.length, 12);
    end.writeUInt32LE(cdOffset, 16);
    write(end);
  } finally {
    fs.closeSync(fd);
  }
  return entries.length;
}
