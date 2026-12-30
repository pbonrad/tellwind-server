"""
Builds server/data/german-bight.gz, the tidal current along the German North Sea coast (server/src/currents/bight.ts), from the archive of
BSH's circulation model, "Modelled currents ... in the German Bight and the western Baltic Sea, ca. 900 m, 2026" (CC BY 4.0).

  python3 scripts/currents/german-bight.py <folder>     (needs numpy and h5py; the server itself needs neither)

The folder keeps what is fetched, about 0.5 MB for each of 267 runs; fetching reads about 2 GB in ten minutes and goes on where it stopped.
One run every 30 hours from January to November, so that every hour of the day and of the tide comes round; December stayed out to test it.
Where: within 5 nm of the mainland, the islands and their flats. Further out, and around Helgoland, Open-Meteo's current is as good (compared with
a shore radar on 2026-12-30). Not on the rivers above Cuxhaven and Bremerhaven: 900 m is too coarse there.
Format: a line of JSON, a byte per cell (1: covered), then for each constituent and covered cell int16 in mm/s: u and v, each by the cosine and the sine
of the argument as in harmonics.ts; first of all the mean u and v. All low bytes, then all high bytes.
"""
import datetime
import glob
import gzip
import http.client
import io
import json
import math
import os
import ssl
import sys
import urllib.parse
from concurrent.futures import ProcessPoolExecutor

import numpy as np

URL = 'https://gdi.bsh.de/de/data/Modelled-currents-of-the-operational-circulation-model-of-BSH-in-the-German-Bight-and-the-western-Baltic-Sea-horizontal-resolution-ca-900-m-%s_000_006.nc'
ROWS, COLUMNS = slice(194, 387), slice(0, 315)  # the files' own chunks: south of 54.84 N, west of 10.5 E
LAT, LON = (56.4458, 53.2292, 387), (6.1736, 14.9097, 630)
NAMES = ['M2', 'S2', 'N2', 'K2', 'MU2', 'L2', '2SM2', 'K1', 'O1', 'P1', 'Q1', 'M4', 'MS4', 'MN4', 'S4', 'M6', 'M8']
NEAR_NM = 5
MISSING = ['2026-09_1700']  # not in the archive


class Remote(io.RawIOBase):
    """A file on the web, read in pieces."""

    def __init__(self, url):
        self.pieces, self.at, self.connection = {}, 0, None
        for _ in range(5):
            r = self.ask(url, 'HEAD')
            r.read()
            if r.status not in (301, 302, 303, 307, 308):
                break
            url, self.connection = urllib.parse.urljoin(url, r.headers['Location']), None
        assert r.status == 200, (r.status, url)
        self.url, self.size = url, int(r.headers['Content-Length'])

    def ask(self, url, method='GET', headers={}):
        q = urllib.parse.urlsplit(url)
        if self.connection is None:
            self.connection = http.client.HTTPSConnection(q.netloc, timeout=30, context=ssl.create_default_context())
        self.connection.request(method, q.path, headers={'User-Agent': 'Tellwind-build', **headers})
        return self.connection.getresponse()

    def readable(self):
        return True

    def seekable(self):
        return True

    def tell(self):
        return self.at

    def seek(self, to, whence=0):
        self.at = to + (0, self.at, self.size)[whence]
        return self.at

    def readinto(self, into):
        n, done, piece = min(len(into), self.size - self.at), 0, 1 << 18
        while done < n:
            i = (self.at + done) // piece
            if i not in self.pieces:
                r = self.ask(self.url, headers={'Range': f'bytes={i * piece}-{min(self.size, (i + 1) * piece) - 1}'})
                assert r.status == 206, r.status
                self.pieces[i] = r.read()
            start = self.at + done - i * piece
            part = self.pieces[i][start:start + n - done]
            into[done:done + len(part)] = part
            done += len(part)
        self.at += n
        return n


def fetch(job):
    """The mean of the top three layers at each full hour, in thousandths of a knot."""
    run, file = job
    if os.path.exists(file):
        return
    import h5py
    d = h5py.File(Remote(URL % run), 'r', rdcc_nbytes=64 << 20)
    # days since 1900
    ms = np.round((d['time'][:] - 25567) * 96).astype('int64') * 900_000
    hours = [i for i, t in enumerate(ms) if t % 3_600_000 == 0]
    out = {'t': ms[hours]}
    for name, var in (('u', 'uvel'), ('v', 'vvel')):
        rows = []
        for i in hours:
            a = d[var][i, 0:3, ROWS, COLUMNS].astype('f4')
            a[a < -30000] = np.nan
            n = np.isfinite(a).sum(0)
            rows.append(np.where(n > 0, np.nansum(a, 0) / np.maximum(n, 1), np.nan) * float(np.ravel(d[var].attrs['scale_factor'])[0]) * 1.94384)
        rows = np.array(rows, 'f4')
        out[name] = np.where(np.isfinite(rows), np.round(rows * 1000), -32768).astype('int16')
    np.savez_compressed(file + '.part.npz', **out)
    os.replace(file + '.part.npz', file)


def argument(name, t):
    """Factor and argument (radians), as harmonics.ts."""
    c = (t / 864e5 + 25567.5) / 36525
    moon, sun, perigee = 270.434164 + 481267.8831417 * c, 279.69668 + 36000.76892 * c, 334.329556 + 4069.0340333 * c
    n = np.radians(259.183275 - 1934.1420083 * c)
    m2 = (1.0004 - 0.0373 * np.cos(n), -2.14 * np.sin(n))
    o1 = (1.0089 + 0.1871 * np.cos(n), 10.8 * np.sin(n))
    basic = {'M2': (2, -2, 2, 0, 0, m2), 'S2': (2, 0, 0, 0, 0, (1, 0)), 'N2': (2, -3, 2, 1, 0, m2), 'L2': (2, -1, 2, -1, 180, m2), 'MU2': (2, -4, 4, 0, 0, m2),
             'K2': (2, 0, 2, 0, 0, (1.0241 + 0.2863 * np.cos(n), -17.74 * np.sin(n))), 'K1': (1, 0, 1, 0, 90, (1.006 + 0.115 * np.cos(n), -8.86 * np.sin(n))),
             'O1': (1, -2, 1, 0, -90, o1), 'P1': (1, 0, -1, 0, -90, (1, 0)), 'Q1': (1, -3, 1, 1, -90, o1)}
    compound = {'M4': {'M2': 2}, 'M6': {'M2': 3}, 'M8': {'M2': 4}, 'S4': {'S2': 2}, 'MS4': {'M2': 1, 'S2': 1}, 'MN4': {'M2': 1, 'N2': 1}, '2SM2': {'S2': 2, 'M2': -1}}
    factor, degrees = 1, 0
    for of, times in compound.get(name, {name: 1}).items():
        h, s, l, p, constant, (f, shift) = basic[of]
        factor = factor * f ** abs(times)
        degrees = degrees + times * (h * 15 * (t / 36e5 % 24) + s * moon + l * sun + p * perigee + constant + shift)
    return factor, np.radians(degrees)


def design(t):
    t = t.astype(float)
    columns = [np.ones(len(t))]
    for name in NAMES:
        f, a = argument(name, t)
        columns += [f * np.cos(a), f * np.sin(a)]
    return np.array(columns).T


def groups(cells):
    """The size of the group (8 neighbours) each cell belongs to."""
    size, seen = np.zeros(cells.shape, int), np.zeros(cells.shape, bool)
    for start in zip(*np.nonzero(cells)):
        if seen[start]:
            continue
        seen[start], stack, group = True, [start], []
        while stack:
            j, i = stack.pop()
            group.append((j, i))
            for b in range(max(0, j - 1), min(cells.shape[0], j + 2)):
                for a in range(max(0, i - 1), min(cells.shape[1], i + 2)):
                    if cells[b, a] and not seen[b, a]:
                        seen[b, a] = True
                        stack.append((b, a))
        for c in group:
            size[c] = len(group)
    return size


def main(folder):
    days = [datetime.date(2026, 1, 1) + datetime.timedelta(d) for d in range(334)]
    runs = [r for r in (f'{d:%Y-%m_%d}{h:02d}' for d in days for h in (0, 6, 12, 18)) if r not in MISSING][::5]
    os.makedirs(os.path.join(folder, 'runs'), exist_ok=True)
    files = [os.path.join(folder, 'runs', f'{r[1:]}.npz') for r in runs]
    with ProcessPoolExecutor(6) as pool:
        answers = [(r, pool.submit(fetch, (r, f))) for r, f in zip(runs, files)]
        for r, a in answers:
            if a.exception():
                print('left out', r, repr(a.exception())[:120])
    loaded = [np.load(f) for f in files if os.path.exists(f)]
    t = np.concatenate([z['t'] for z in loaded])
    t, first = np.unique(t, return_index=True)
    u, v = (np.concatenate([z[k] for z in loaded])[first] for k in ('u', 'v'))
    print(len(loaded), 'runs,', len(t), 'hours')

    wet = (u != -32768).all(0)
    dry_share = np.where(wet, ((u == 0) & (v == 0)).mean(0), 1)
    # south to north, as the other grids
    lat = np.linspace(*LAT)[ROWS]
    lon = np.linspace(*LON)[COLUMNS]
    LA, LO = np.meshgrid(lat, lon, indexing='ij')
    shore = dry_share >= 0.05
    shore &= groups(shore) >= 20
    y, x = LA * 60, LO * 60 * math.cos(math.radians(54))
    away = np.full(LA.shape, np.inf)
    for j, i in zip(*np.nonzero(shore)):
        b, a = slice(max(0, j - 12), j + 13), slice(max(0, i - 12), i + 13)
        away[b, a] = np.minimum(away[b, a], np.hypot(y[b, a] - y[j, i], x[b, a] - x[j, i]))
    rivers = ((LA < 53.95) & (LO > 8.85)) | ((LA < 53.5) & (LO > 8.3))
    use = wet & (dry_share <= 0.5) & (away <= NEAR_NM) & (LO <= 9.1) & ~rivers

    y = np.hstack([u[:, use], v[:, use]]) / 1000 / 1.94384
    A = design(t)
    c = np.linalg.lstsq(A, y, rcond=None)[0]
    off = np.abs(y - A @ c)
    # hours the wind drove far off count as the tide says
    kept = off <= 3 * 1.4826 * np.median(off, 0)
    for _ in range(3):
        c = np.linalg.lstsq(A, np.where(kept, y, A @ c), rcond=None)[0]

    n = int(use.sum())
    number = np.full(use.shape, -1)
    number[use] = np.arange(n)
    use, number = use[::-1], number[::-1]
    order = number[use]
    values = np.stack([c[:, :n][:, order], c[:, n:][:, order]], 1)  # term, u/v, cell
    rows = np.nonzero(use.any(1))[0]
    cols = np.nonzero(use.any(0))[0]
    cut = use[rows[0]:rows[-1] + 1, cols[0]:cols[-1] + 1]
    ints = np.round(values * 1000).astype('<i2').tobytes()
    head = {'format': 'TIDE1', 'source': 'BSH, Modelled currents in the German Bight and the western Baltic Sea, 2026, CC BY 4.0', 'names': NAMES,
            'lon0': round(float(lon[cols[0]]), 7), 'lat0': round(float(lat[::-1][rows[0]]), 7), 'dx': round(float(lon[1] - lon[0]), 9), 'dy': round(float(lat[0] - lat[1]), 9),
            'nx': cut.shape[1], 'ny': cut.shape[0], 'wet': n}
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '../../server/data/german-bight.gz')
    with open(out, 'wb') as f:
        f.write(gzip.compress(json.dumps(head).encode() + b'\n' + cut.astype(np.uint8).tobytes() + ints[0::2] + ints[1::2], 9, mtime=0))
    print({k: v for k, v in head.items() if k != 'names'}, os.path.getsize(out), 'bytes')


if __name__ == '__main__':
    main(sys.argv[1])
