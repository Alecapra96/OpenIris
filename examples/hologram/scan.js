// Convert standard binary 3DGS PLY files locally. Keep a bounded sample for
// mobile GPUs and read in chunks so large files never need a full RAM copy.
export async function readScan(file, progress) {
  const prefix = new TextDecoder("latin1").decode(await file.slice(0, 65536).arrayBuffer());
  const end = /^end_header\r?\n/m.exec(prefix);
  const header = prefix.slice(0, end?.index).replaceAll("\r", "");
  const vertex = /^element vertex (\d+)$/m.exec(header);
  if (!end || !vertex || !header.startsWith("ply\nformat binary_little_endian 1.0\n") ||
      header.indexOf("element ") !== vertex.index) {
    throw Error("Elegí un PLY binario de Gaussian Splatting sin comprimir.");
  }
  const rows = header.slice(vertex.index).split("\nelement ")[0].split("\n").filter(s => s.startsWith("property "));
  const names = rows.map(row => row.replace(/^property (float|float32) /, ""));
  const fields = ["x", "y", "z", "rot_0", "rot_1", "rot_2", "rot_3", "scale_0", "scale_1", "scale_2",
                  "f_dc_0", "f_dc_1", "f_dc_2", "opacity"];
  const offsets = fields.map(name => names.indexOf(name));
  const count = Number(vertex[1]), stride = rows.length * 4, start = end.index + end[0].length;
  if (!count || start + count * stride > file.size || offsets.includes(-1) || names.some(s => s.includes(" "))) {
    throw Error("El PLY está incompleto o le faltan datos de Gaussian Splatting.");
  }
  const n = Math.min(count, 250000);
  const model = {
    n, Km: 0, Kc: 0, Ko: 0, frames: 1, fps: 1, rig: { orbit: { axisZ: 0, followHead: false } },
    pivot: [0, 0, 0], img_h: 512, img_w: 512, K: [[710,0,256],[0,710,256],[0,0,1]],
    cam_c2w: [[1,0,0,0],[0,-1,0,0],[0,0,-1,2],[0,0,0,1]],
    fields: [["mean","f4",[3]],["cov","f4",[6]],["dc","f4",[3]],["op","f4",[]],
             ["rest","f2",[8,3]],["mot","f2",[0,3]],["cc","f2",[0,3]],["oc","f2",[0]]]
  };
  const json = new TextEncoder().encode(JSON.stringify(model));
  const base = 4 + Math.ceil(json.length / 4) * 4;
  const buffer = new ArrayBuffer(base + n * 100);
  new DataView(buffer).setUint32(0, base - 4, true);
  const bytes = new Uint8Array(buffer);
  bytes.fill(32, 4, base);
  bytes.set(json, 4);
  const pos = new Float32Array(buffer, base, n * 3);
  const cov = new Float32Array(buffer, base + n * 12, n * 6);
  const color = new Float32Array(buffer, base + n * 36, n * 3);
  const opacity = new Float32Array(buffer, base + n * 48, n);
  const chunk = Math.max(1, Math.floor(4194304 / stride));
  let i = 0;
  for (let first = 0; first < count; first += chunk) {
    const last = Math.min(count, first + chunk);
    const data = new Float32Array(await file.slice(start + first * stride, start + last * stride).arrayBuffer());
    while (i < n && Math.floor(i * count / n) < last) {
      const row = (Math.floor(i * count / n) - first) * names.length;
      const values = offsets.map(k => data[row + k]);
      const [px,py,pz,w,x,y,z,sx,sy,sz,r,g,b,a] = values;
      const norm = w*w + x*x + y*y + z*z;
      if (!values.every(Number.isFinite) || !norm || Math.max(sx,sy,sz) > 40) throw Error("El PLY contiene valores inválidos.");
      pos.set([-px,-py,pz], i * 3);
      color.set([r,g,b], i * 3);
      opacity[i] = a;
      // Rotate the Y-down scan upright and form R diag(scale²) Rᵀ.
      const t = 2 / norm;
      const rotation = [[t*(y*y+z*z)-1, t*(z*w-x*y), -t*(x*z+y*w)],
                        [-t*(x*y+z*w), t*(x*x+z*z)-1, t*(x*w-y*z)],
                        [t*(x*z-y*w), t*(y*z+x*w), 1-t*(x*x+y*y)]];
      const scales = [Math.exp(2*sx), Math.exp(2*sy), Math.exp(2*sz)];
      let k = i * 6;
      for (let j = 0; j < 3; j++) {
        for (let l = j; l < 3; l++) {
          cov[k++] = scales.reduce((sum, s, axis) => sum + s * rotation[j][axis] * rotation[l][axis], 0);
        }
      }
      i++;
    }
    progress(last / count);
  }
  let span = 0;
  for (let axis = 0; axis < 3; axis++) {
    const sorted = pos.filter((_, j) => j % 3 === axis).sort();
    const low = sorted[Math.floor(n * .005)], high = sorted[Math.floor(n * .995)];
    span = Math.max(span, high - low);
    for (let j = axis; j < pos.length; j += 3) pos[j] -= (high + low) / 2;
  }
  if (!span) throw Error("El escaneo no tiene volumen.");
  for (let j = 0; j < pos.length; j++) pos[j] /= span;
  for (let j = 0; j < cov.length; j++) cov[j] /= span * span;
  return buffer;
}
