#!/usr/bin/env python3
"""Check that a full read-back of the M5Stack's 16 MB flash is blank (every byte 0xFF).

Usage: python3 tools/check_blank.py readback.bin
Reads the file only. Exits 0 when blank, 1 when not blank or the wrong size, 2 when it cannot be read.
"""
import os
import sys

FLASH_SIZE = 16 * 1024 * 1024
CHUNK = 64 * 1024


def main(argv):
    if len(argv) != 2:
        print("Usage: python3 tools/check_blank.py readback.bin", file=sys.stderr)
        return 2
    path = argv[1]
    if not os.path.isfile(path):
        print(f"FAIL: {path} is not a file. Give the file that read-flash saved.", file=sys.stderr)
        return 2
    try:
        with open(path, "rb") as f:
            size = os.fstat(f.fileno()).st_size
            if size != FLASH_SIZE:
                print(f"FAIL: the file is {size} bytes, expected exactly {FLASH_SIZE}.")
                return 1
            offset = 0
            while chunk := f.read(CHUNK):
                rest = chunk.lstrip(b"\xff")
                if rest:
                    bad = offset + len(chunk) - len(rest)
                    print(f"FAIL: not blank. First byte that is not 0xFF is at offset 0x{bad:06X} ({bad}): 0x{rest[0]:02X}.")
                    return 1
                offset += len(chunk)
    except OSError as error:
        print(f"FAIL: could not read {path}: {error}", file=sys.stderr)
        return 2
    if offset != FLASH_SIZE:
        print(f"FAIL: only {offset} bytes could be read, expected {FLASH_SIZE}.")
        return 1
    print(f"BLANK: all {FLASH_SIZE} bytes are 0xFF.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
