"""Offline sparse CLR1 clearance map encoder (cm grid → little-endian bytes)."""
import struct

import numpy as np

TILE = 32
CONSTANT = 1 << 31


def pack_clearance(cm, origin, cell) -> bytes:
    """Pack a uint8 clearance grid (rows z, cols x) into CLR1 bytes.

    `origin` is `(origin_x, origin_z)`; grid samples sit at origin + cell * index.
    Uniform 32×32 tiles become constant entries; mixed tiles append 1024-byte blocks.
    """
    grid = np.asarray(cm, dtype=np.uint8)
    if grid.ndim != 2:
        raise ValueError("cm must be a 2D array")
    height, width = grid.shape
    if width % TILE or height % TILE:
        raise ValueError("width and height must be multiples of 32")
    if width == 0 or height == 0:
        raise ValueError("width and height must be positive")
    ox, oz = origin
    out = bytearray(
        struct.pack("<4sfffII", b"CLR1", float(ox), float(oz), float(cell), width, height)
    )
    dense = bytearray()
    dense_index = 0
    tiles_x = width // TILE
    tiles_y = height // TILE
    for tz in range(tiles_y):
        for tx in range(tiles_x):
            block = grid[tz * TILE : (tz + 1) * TILE, tx * TILE : (tx + 1) * TILE]
            flat = np.ascontiguousarray(block).reshape(-1)
            first = int(flat[0])
            if np.all(flat == first):
                out += struct.pack("<I", CONSTANT | (first & 0xFF))
            else:
                out += struct.pack("<I", dense_index)
                dense += flat.tobytes()
                dense_index += 1
    out += dense
    return bytes(out)


if __name__ == "__main__":
    g = np.full((32, 64), 10, dtype=np.uint8)
    g[0, 0] = 100
    g[31, 31] = 75
    g[:, 32:] = 20  # second tile constant
    blob = pack_clearance(g, (1.0, 2.0), 0.5)
    assert blob[:4] == b"CLR1"
    ox, oz, cell, w, h = struct.unpack_from("<fffII", blob, 4)
    assert (ox, oz, cell, w, h) == (1.0, 2.0, 0.5, 64, 32)
    e0, e1 = struct.unpack_from("<II", blob, 24)
    assert e0 & CONSTANT == 0 and e0 == 0
    assert e1 == (CONSTANT | 20)
    assert len(blob) == 24 + 8 + 1024
    tile = blob[32 : 32 + 1024]
    assert tile[0] == 100 and tile[31 * 32 + 31] == 75
    print("clearance self-test ok")
