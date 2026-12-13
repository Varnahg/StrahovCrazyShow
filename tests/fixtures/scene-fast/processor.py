"""Read-only process-independent PPM counters for the controlled render interval."""
import ctypes as C
import math
import os
from pathlib import Path
import time
import json
import sys


class Value(C.Structure):
    _fields_ = [("status", C.c_uint32), ("value", C.c_double)]


def measure(seconds):
    pdh = C.WinDLL("pdh")
    u32, ptr = C.c_uint32, C.c_void_p
    pdh.PdhOpenQueryW.argtypes = [ptr, C.c_uint64, C.POINTER(ptr)]
    pdh.PdhAddEnglishCounterW.argtypes = [ptr, C.c_wchar_p, C.c_uint64, C.POINTER(ptr)]
    pdh.PdhCollectQueryData.argtypes = [ptr]
    pdh.PdhGetFormattedCounterValue.argtypes = [ptr, u32, ptr, C.POINTER(Value)]
    pdh.PdhCloseQuery.argtypes = [ptr]
    query = ptr()
    if pdh.PdhOpenQueryW(None, 0, C.byref(query)):
        raise RuntimeError("PDH query unavailable")
    try:
        labels = ["% Processor Time", "% Processor Performance", "% Performance Limit",
                  "Performance Limit Flags", "Processor Frequency", "Actual Frequency"]
        cores = ["_Total"] + ["0," + str(i) for i in range(os.cpu_count())]
        handles = []
        for core in cores:
            row = []
            for name in labels:
                handle = ptr()
                key = "\\Processor Information(" + core + ")\\" + name
                status = pdh.PdhAddEnglishCounterW(query, key, 0, C.byref(handle))
                row.append(handle if not status else None)
            handles.append(row)
        print(json.dumps({"cores": cores, "labels": labels}), flush=True)
        started = time.monotonic()
        for i in range(2 * seconds + 1):
            time.sleep(max(0, started + i * .5 - time.monotonic()))
            t = time.time_ns()
            if pdh.PdhCollectQueryData(query):
                raise RuntimeError("PDH sample unavailable")
            if not i:
                continue
            rows = []
            for handles_by_core in handles:
                row = []
                for handle in handles_by_core:
                    val = Value()
                    # PDH_FMT_DOUBLE | PDH_FMT_NOCAP100 keeps turbo above nominal.
                    ok = handle and not pdh.PdhGetFormattedCounterValue(handle, 0x8200, None, C.byref(val))
                    row.append(round(val.value, 3) if ok and val.status in (0, 1) and math.isfinite(val.value) else None)
                rows.append(row)
            print(json.dumps({"utcMs": t / 1e6, "readMs": (time.time_ns() - t) / 1e6, "rows": rows}), flush=True)
    finally:
        pdh.PdhCloseQuery(query)


if __name__ == "__main__":
    duration = int(sys.argv[1])
    if not 1 <= duration <= 240:
        raise ValueError("Invalid sample duration")
    measure(duration)
