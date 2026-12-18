from pathlib import Path
import argparse
import json
import struct

import numpy as np

CONTROLS = ['ah', 'wide', 'oo', 'ee', 'mid', 'smile', 'press']


def speech_motion(mean):
    # Landmarks measured on a 600 px frontal render of this scan.
    x, y, z = mean.T
    scale = 832 / (.55 - z)
    u = x * scale - 16
    v = 300 - (y - .125) * scale
    seam = v - (399 + .002 * u**2)
    front = np.clip((z - .035) / .055, 0, 1)
    lips = front * np.exp(-(u / 51)**4 - (seam / 26)**2)
    # Keep the corners joined. Blend into the chin below the lip instead
    # of splitting the cheeks along the entire horizontal seam.
    lower = np.clip(.5 + seam / 2, 0, 1)
    aperture = np.clip(1 - (u / 49)**2, 0, 1)**1.4
    chin = np.clip(seam / 40, 0, 1)
    jaw = front * lower * (aperture * (1 - chin) + .72 * chin)
    jaw *= np.exp(-(u / 90)**4 - ((v - 442) / 68)**4)
    motion = np.zeros((len(x), len(CONTROLS), 3), dtype='<f2')
    # Downward jaw travel, lateral stretch, forward rounding, corner lift (mm).
    shapes = [(8, 0, 0, 0), (5, 3, 0, 1), (5, -5, 3, 0),
              (2, 4, 0, 1), (4, 0, 1, 0), (0, 4, 0, 3), (0, 0, .5, 0)]
    for k, (opening, stretch, pucker, lift) in enumerate(shapes):
        motion[:, k, 0] = stretch * lips * u / 40 / 1000
        motion[:, k, 1] = (opening * (.12 * aperture * lips * (1 - lower) - jaw)
                           + lift * lips * (u / 40)**2) / 1000
        motion[:, k, 2] = (pucker * lips - .2 * opening * jaw) / 1000
    motion[np.abs(motion) < .00005] = 0
    return motion


def convert(source, output):
    # OpenAvatar stores covariances rather than the 3DGS scale/rotation pair.
    with source.open('rb') as stream:
        header = []
        for line in iter(stream.readline, b''):
            header.append(line.decode('ascii').strip())
            if header[-1] == 'end_header':
                break
        if header[:2] != ['ply', 'format binary_little_endian 1.0']:
            raise ValueError('Expected binary little-endian PLY')
        names = [line.split()[-1] for line in header if line.startswith('property float ')]
        count = int(next(line.split()[-1] for line in header if line.startswith('element vertex ')))
        data = np.fromfile(stream, dtype='<f4').reshape(count, len(names))

    def columns(*names_to_read):
        return data[:, [names.index(name) for name in names_to_read]]

    # MICARA was captured with its Y axis down and its face toward +Z.
    # Rotate around Z to put the head upright, including covariance and SH.
    signs = np.array([-1., -1., 1.])
    mean = columns('x', 'y', 'z') * signs
    low, high = np.quantile(mean, [0.005, 0.995], axis=0)
    mean -= (low + high) / 2
    q = columns('rot_0', 'rot_1', 'rot_2', 'rot_3')
    q /= np.linalg.norm(q, axis=1, keepdims=True)
    w, x, y, z = q.T
    rotation = np.stack([
        1-2*(y*y+z*z), 2*(x*y-z*w), 2*(x*z+y*w),
        2*(x*y+z*w), 1-2*(x*x+z*z), 2*(y*z-x*w),
        2*(x*z-y*w), 2*(y*z+x*w), 1-2*(x*x+y*y),
    ], axis=1).reshape(-1, 3, 3)
    scales = np.exp(columns('scale_0', 'scale_1', 'scale_2'))
    transform = rotation * scales[:, None, :] * signs[None, :, None]
    matrix = transform @ transform.transpose(0, 2, 1)
    cov = matrix[:, [0, 0, 0, 1, 1, 2], [0, 1, 2, 1, 2, 2]]
    dc = columns('f_dc_0', 'f_dc_1', 'f_dc_2')
    op = columns('opacity').ravel()
    # The existing viewer evaluates up to degree 2, eight coefficients per colour.
    rest = columns(*(f'f_rest_{i}' for i in range(45))).reshape(-1, 3, 15)[:, :, :8].transpose(0, 2, 1)
    rest = rest * np.array([-1, 1, -1, 1, -1, 1, -1, 1])[None, :, None]
    if not all(np.isfinite(field).all() for field in (mean, cov, dc, op, rest)):
        raise ValueError('Invalid splat data')

    # Keep high-impact splats in the smaller variants, and the original opacity
    # and covariance of every retained Gaussian. The full variant retains all rows.
    alpha = 1 / (1 + np.exp(-op))
    area = np.sort(scales, axis=1)[:, 1:].prod(axis=1)
    ranking = np.argsort(-(alpha * area), kind='stable')
    motion = speech_motion(mean)
    # The scan has closed lips. Place a dark, recessed surface behind the
    # seam, revealed only when the jaw opens.
    u, v = np.meshgrid(np.arange(-42, 43, 3), np.arange(-3, 19, 3))
    inside = (u / 43)**2 + ((v - 7) / 11)**2 < 1
    u, v = u[inside], v[inside]
    depth = .094 - .007 * (u / 45)**2
    pixel = (.55 - depth) / 832
    cavity = np.column_stack(((u + 16) * pixel, .125 - (99 + v + .002 * u**2) * pixel, depth))
    extra = len(cavity)
    mean = np.vstack((mean, cavity))
    cov = np.vstack((cov, np.tile([3e-6, 0, 0, 3e-6, 0, 1e-6], (extra, 1))))
    shade = np.exp(-((v - 14) / 5)**2)[:, None]
    dc = np.vstack((dc, [-1.56, -1.68, -1.66] + shade * [.32, .12, .11]))
    rest = np.concatenate((rest, np.zeros((extra, 8, 3))))
    motion = np.concatenate((motion, np.zeros((extra, len(CONTROLS), 3), dtype='<f2')))
    # Fade the cavity out completely at rest and on closed consonants.
    op = np.append(op, np.full(extra, -7.0))
    opacity = np.zeros((len(mean), len(CONTROLS)), dtype='<f2')
    opacity[count:] = [19, 17, 17, 14, 17, 0, 0]
    output.mkdir(parents=True, exist_ok=True)
    for name, limit in [('tiny', 60000), ('small', 160000), ('full', count)]:
        indices = np.arange(count) if limit >= count else np.sort(ranking[:limit])
        indices = np.append(indices, np.arange(count, count + extra))
        fields = [('mean', 'f4', [3], mean), ('cov', 'f4', [6], cov),
                  ('dc', 'f4', [3], dc), ('op', 'f4', [], op), ('rest', 'f2', [8, 3], rest),
                  ('cc', 'f2', [0, 3], np.empty((len(mean), 0, 3))),
                  ('oc', 'f2', [len(CONTROLS)], opacity)]
        # Compact format stores only moving rows for each control.
        moves = motion[indices].transpose(1, 0, 2)
        masks = np.any(moves != 0, axis=2)
        layout = [(key, dtype, shape) for key, dtype, shape, _ in fields]
        layout.append(('mot', 'cells', [len(CONTROLS), 3], {'counts': masks.sum(axis=1).tolist()}))
        # Focal length and pivot frame the bust for the square hologram render.
        hdr = dict(version=2, n=len(indices), Km=len(CONTROLS), Kc=0, Ko=len(CONTROLS), frames=1, fps=1,
                   fields=layout,
                   img_h=512, img_w=512, K=[[710, 0, 256], [0, 710, 256], [0, 0, 1]],
                   pivot=[0, .085, 0], cam_c2w=[[1, 0, 0, 0], [0, -1, 0, .085], [0, 0, -1, .72], [0, 0, 0, 1]],
                   rig={'controls': CONTROLS, 'Ks': len(CONTROLS),
                        'orbit': {'axisZ': 0, 'followHead': False, 'exprFadeDeg': [105, 150]}}, antialiased=True)
        encoded = json.dumps(hdr, separators=(',', ':')).encode()
        encoded += b' ' * (-len(encoded) % 4)
        with (output / f'{name}.bin').open('wb') as stream:
            stream.write(struct.pack('<I', len(encoded)))
            stream.write(encoded)
            for _, dtype, _, values in fields:
                stream.write(values[indices].astype('<' + dtype).tobytes())
                stream.write(bytes(-stream.tell() % 4))
            for mask in masks:
                stream.write(np.packbits(mask, bitorder='little').tobytes())
                stream.write(bytes(-stream.tell() % 4))
            stream.write(moves[masks].tobytes())
            stream.write(bytes(-stream.tell() % 4))
        print(name, len(indices), (output / f'{name}.bin').stat().st_size)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Build the Alejandro speech model from MICARA PLY')
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    convert(args.source, args.output)
