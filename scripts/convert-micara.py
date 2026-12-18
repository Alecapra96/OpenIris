from pathlib import Path
import argparse
import json
import struct

import numpy as np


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
    output.mkdir(parents=True, exist_ok=True)
    for name, limit in [('tiny', 60000), ('small', 160000), ('full', count)]:
        indices = np.arange(count) if limit >= count else np.sort(ranking[:limit])
        fields = [('mean', 'f4', [3], mean), ('cov', 'f4', [6], cov),
                  ('dc', 'f4', [3], dc), ('op', 'f4', [], op), ('rest', 'f2', [8, 3], rest),
                  ('mot', 'f2', [0, 3], np.empty((count, 0, 3))),
                  ('cc', 'f2', [0, 3], np.empty((count, 0, 3))), ('oc', 'f2', [0], np.empty((count, 0)))]
        # Focal length and pivot frame the bust for the square hologram render.
        hdr = dict(version=1, n=len(indices), Km=0, Kc=0, Ko=0, frames=1, fps=1,
                   fields=[(key, dtype, shape) for key, dtype, shape, _ in fields],
                   img_h=512, img_w=512, K=[[710, 0, 256], [0, 710, 256], [0, 0, 1]],
                   pivot=[0, 0, 0], cam_c2w=[[1, 0, 0, 0], [0, -1, 0, 0], [0, 0, -1, 1.15], [0, 0, 0, 1]],
                   rig={'orbit': {'axisZ': 0, 'followHead': False}}, antialiased=True)
        encoded = json.dumps(hdr, separators=(',', ':')).encode()
        with (output / f'{name}.bin').open('wb') as stream:
            stream.write(struct.pack('<I', len(encoded)))
            stream.write(encoded)
            for _, dtype, _, values in fields:
                stream.write(values[indices].astype('<' + dtype).tobytes())
        print(name, len(indices), (output / f'{name}.bin').stat().st_size)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Convert MICARA PLY to the OpenAvatar static model format')
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    convert(args.source, args.output)
