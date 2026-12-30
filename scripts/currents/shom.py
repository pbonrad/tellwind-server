"""
Builds server/data/shom.gz, the tidal currents from the Channel Islands to Brest and off the English coast west of 2° W
(server/src/currents/atlas.ts), from SHOM's "Atlas de courants de marée 2D" (Licence Ouverte 2.0, DOI 10.17183/ATLASCOURANTS2D_NETCDF).

  python3 scripts/currents/shom.py <folder>     (needs xarray, numpy and h5netcdf; the server itself needs none of it)

The folder holds the unpacked files of the two downloads (7z; 44 and 776 MB):
  https://www.data.gouv.fr/datasets/atlas-de-courants-de-maree-2d-au-format-netcdf-manche
  https://www.data.gouv.fr/datasets/atlas-de-courants-de-maree-2d-au-format-netcdf-finistere

The areas are those that passed a comparison with ships and drifting buoys on 2026-12-30: not Biscay, not the Seine Bay.
Format: a line of JSON (the grids, the coarsest first), then for each grid a byte per cell (1: water at every hour), then for the cells with water
u and v in cm/s, neaps then springs, an hour half after the other, as differences to the one before: all low bytes, then all high bytes.
"""
import glob
import gzip
import json
import os
import sys

import numpy as np
import xarray as xr

EVERY = 6  # of the files' 5 minutes
GRIDS = [  # name, file, high water of, south, north, west, east
    ('manche', '*R1120000_MANCHE-564-2KM-5min.nc', 'cherbourg', 48.5, 50.75, -5.25, -1.8),
    ('finistere', '*R1111000_FINISTERE-560-500M-5min.nc', 'brest', 47.7, 48.9, -5.4, -4.2),
    ('iroise', '*R1111100_IROISE-560-250M-5min.nc', 'brest', 47.9, 48.6, -5.2, -4.6),
]
shapes, body = [], b''
for name, pattern, port, south, north, west, east in GRIDS:
    [file] = glob.glob(os.path.join(sys.argv[1], '**', pattern), recursive=True)
    d = xr.open_dataset(file, decode_times=False)
    assert d.Portref.strip().lower() == port and list(d.coeff.values) == [45, 95] and np.ptp(d.time.values) == 720, name
    lat, lon = d.latitude.values, d.longitude.values
    y, x = np.where((lat >= south) & (lat <= north))[0], np.where((lon >= west) & (lon <= east))[0]
    d = d.isel(Y=slice(y[0], y[-1] + 1), X=slice(x[0], x[-1] + 1), Z=0, time=slice(None, None, EVERY))
    flows = np.stack([d.U.values, d.V.values])  # u/v, coefficient, time, y, x
    wet = np.isfinite(flows).all(axis=(0, 1, 2))
    values = np.round(flows[..., wet] * 100).astype(np.int16)
    steps = np.diff(values, axis=2, prepend=0).astype('<i2').tobytes()
    body += wet.astype(np.uint8).tobytes() + steps[0::2] + steps[1::2]
    ny, nx = wet.shape
    lat, lon = lat[y], lon[x]
    shapes.append({'name': name, 'port': port, 'lon0': round(float(lon[0]), 7), 'lat0': round(float(lat[0]), 7), 'dx': round(float((lon[-1] - lon[0]) / (nx - 1)), 9), 'dy': round(float((lat[-1] - lat[0]) / (ny - 1)), 9), 'nx': nx, 'ny': ny, 'wet': int(wet.sum()), 'steps': values.shape[2]})
out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '../../server/data/shom.gz')
with open(out, 'wb') as f:
    f.write(gzip.compress(json.dumps({'format': 'SHOM1', 'source': 'Shom, 2026, Atlas de courants de marée 2D, Licence Ouverte 2.0', 'grids': shapes}).encode() + b'\n' + body, 9, mtime=0))
print(shapes, os.path.getsize(out))
