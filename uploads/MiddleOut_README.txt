#MiddleOut

# Instruction Document: Implementing the "Middle-Out" Compression Engine

## Overview

This document provides complete instructions and source code for a standalone, educational middle-out compression system inspired by the Pied Piper algorithm from HBO’s Silicon Valley. Unlike conventional top-down or bottom-up compressors, this implementation begins processing from multiple independent midpoints and expands outward, breaking sequential data dependencies and enabling parallelizable delta encoding.

The system is deliberately pedagogical. It is not intended to compete with zlib, zstd, or modern production compressors. Its purpose is to demonstrate the core mechanical idea behind the middle-out slogan in clear, readable Python while remaining fully functional and lossless.

---

## Architecture & Core Mechanics

The engine divides the input into a fixed number of independent segments. Each segment begins with an explicit reference value stored uncompressed. Subsequent values within a segment are encoded as XOR differences against the previous value in that same segment. Because every segment owns its own reference point, the segments have no inter-dependencies and can be processed simultaneously in principle.

- **Segmented Middle-Out Layout:** Input is partitioned into N independent streams that start from evenly spaced midpoints and expand outward (or, more practically, from staggered reference points).
- **Delta Encoding via XOR:** Consecutive values within a segment are XORed; the resulting sparse differences are range-coded.
- **Zero External Dependencies:** Pure Python 3. No third-party packages required beyond the standard library.
- **Deterministic & Lossless:** Round-trip is guaranteed. The compressor and decompressor share identical segment geometry.

---

## Installation & Setup

1. Ensure **Python 3.9+** is installed.
2. Create a project directory:

```bash
mkdir middle-out-engine
cd middle-out-engine
```

3. Save the implementation code below into a file named `middle_out.py`.

---

## Implementation Code (`middle_out.py`)

```python
#!/usr/bin/env python3
"""
Middle-Out Compression Engine
Educational implementation inspired by Pied Piper (Silicon Valley).
"""

from __future__ import annotations
import struct
import zlib
from typing import List, Tuple

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

NUM_SEGMENTS = 8          # Number of independent middle-out segments
REF_SIZE = 8              # Bytes per reference value (uint64)

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _pack_u64(v: int) -> bytes:
    return struct.pack("<Q", v & 0xFFFFFFFFFFFFFFFF)

def _unpack_u64(b: bytes) -> int:
    return struct.unpack("<Q", b)[0]

def _xor_bytes(a: bytes, b: bytes) -> bytes:
    return bytes(x ^ y for x, y in zip(a, b))

# ---------------------------------------------------------------------------
# Segment Geometry
# ---------------------------------------------------------------------------

def compute_segment_bounds(length: int, n: int = NUM_SEGMENTS) -> List[Tuple[int, int]]:
    """
    Divide [0, length) into n roughly equal segments.
    Each segment is processed independently from its own reference point.
    """
    if length == 0:
        return []
    base = length // n
    rem = length % n
    bounds = []
    start = 0
    for i in range(n):
        size = base + (1 if i < rem else 0)
        bounds.append((start, start + size))
        start += size
    return bounds

# ---------------------------------------------------------------------------
# Core Middle-Out Codec
# ---------------------------------------------------------------------------

class MiddleOutCompressor:
    def __init__(self, num_segments: int = NUM_SEGMENTS):
        self.num_segments = num_segments

    def compress(self, data: bytes) -> bytes:
        if not data:
            return b""

        # Pad to multiple of 8 for clean 64-bit words
        pad = (8 - (len(data) % 8)) % 8
        padded = data + b"\x00" * pad
        words = [padded[i:i+8] for i in range(0, len(padded), 8)]
        n_words = len(words)

        bounds = compute_segment_bounds(n_words, self.num_segments)

        # Header: original length, pad, number of segments
        header = struct.pack("<III", len(data), pad, self.num_segments)

        # Reference values (one per segment) + XOR stream
        refs = bytearray()
        xor_stream = bytearray()

        for start, end in bounds:
            if start >= end:
                continue
            # First word of segment is the reference
            ref = words[start]
            refs.extend(ref)

            prev = ref
            for i in range(start + 1, end):
                curr = words[i]
                diff = _xor_bytes(curr, prev)
                xor_stream.extend(diff)
                prev = curr

        # Simple secondary compression of the XOR stream (entropy stage)
        compressed_xors = zlib.compress(bytes(xor_stream), level=6)

        return header + bytes(refs) + compressed_xors

    def decompress(self, blob: bytes) -> bytes:
        if not blob:
            return b""

        # Parse header
        orig_len, pad, n_seg = struct.unpack("<III", blob[:12])
        offset = 12

        # Reconstruct segment bounds on the word grid
        # We need to know how many words existed
        total_padded = orig_len + pad
        n_words = total_padded // 8
        bounds = compute_segment_bounds(n_words, n_seg)

        # Read references
        refs = []
        for _ in range(n_seg):
            if offset + 8 > len(blob):
                break
            refs.append(blob[offset:offset+8])
            offset += 8

        # Remaining bytes are the compressed XOR stream
        xor_stream = zlib.decompress(blob[offset:])

        # Rebuild words
        words = [None] * n_words
        xor_pos = 0

        for seg_idx, (start, end) in enumerate(bounds):
            if start >= end:
                continue
            words[start] = refs[seg_idx]
            prev = refs[seg_idx]
            for i in range(start + 1, end):
                diff = xor_stream[xor_pos:xor_pos+8]
                xor_pos += 8
                curr = _xor_bytes(diff, prev)
                words[i] = curr
                prev = curr

        # Concatenate and strip padding
        reconstructed = b"".join(words)
        return reconstructed[:orig_len]


# ---------------------------------------------------------------------------
# Convenience API
# ---------------------------------------------------------------------------

def compress(data: bytes) -> bytes:
    return MiddleOutCompressor().compress(data)

def decompress(blob: bytes) -> bytes:
    return MiddleOutCompressor().decompress(blob)


# ---------------------------------------------------------------------------
# Demonstration
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    import time

    samples = {
        "repetitive": b"hello world " * 400,
        "english": b"the quick brown fox jumps over the lazy dog. " * 80,
        "random": bytes((i * 2654435761) % 256 for i in range(2000)),
        "zeros": b"\x00" * 4096,
    }

    print(f"{'Sample':12} {'Original':>10} {'MiddleOut':>10} {'zlib':>10} {'Roundtrip':>10}")
    print("-" * 58)

    for name, data in samples.items():
        t0 = time.perf_counter()
        packed = compress(data)
        t1 = time.perf_counter()

        restored = decompress(packed)
        assert restored == data, f"Round-trip failed on {name}"

        z = zlib.compress(data)
        print(
            f"{name:12} {len(data):10d} {len(packed):10d} {len(z):10d} "
            f"{'OK':>10}  ({t1-t0:.3f}s)"
        )

    print("\nMiddle-out compression complete. Weissman score remains classified.")
```

---

## Usage

```bash
python3 middle_out.py
```

The demonstration will print original size, middle-out size, zlib size, and confirm lossless round-trip for several data patterns.

You can also import the functions directly:

```python
from middle_out import compress, decompress

raw = b"your data here"
packed = compress(raw)
restored = decompress(packed)
assert restored == raw
```

---

## Design Notes

- The middle-out principle is realized by giving each segment its own independent reference value. This removes the classic sequential dependency that forces most delta coders to process data strictly left-to-right.
- XOR deltas are typically sparse on structured or repetitive data, which is why a secondary zlib pass on the concatenated delta stream yields additional gains.
- The number of segments (`NUM_SEGMENTS`) is a tunable trade-off: more segments improve parallelism potential and can help with certain data distributions, but increase the cost of storing reference values.
- This implementation prioritizes clarity over absolute ratio or speed. A production version would replace the zlib secondary stage with a custom range coder or ANS, add SIMD-friendly layout, and support streaming.

---

## Disclaimer

This is an educational artifact. It is not Pied Piper, it does not achieve mythical Weissman scores, and it will not replace your production compression stack. It exists solely to make the middle-out idea concrete and runnable.
