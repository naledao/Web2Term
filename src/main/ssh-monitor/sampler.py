"""Adapted from s3644/sysmon, sampler.py (Apache-2.0, see LICENSE).
https://github.com/s3644/sysmon/blob/c751137efa96ef8d0926ab9d9b11398e1cef76f9/sampler.py

Modified for Web2Term: request-driven SSH sampling, AMD support, bounded
process rankings and no command lines, user lookups, network or disk metrics.
"""
import csv
import glob
import json
import os
import signal
import subprocess
import sys
import time


def read(path):
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            return f.read()
    except OSError:
        return ""


def cpu_times():
    values = list(map(int, read("/proc/stat").splitlines()[0].split()[1:]))
    # Guest ticks are already included in user/nice. Treat iowait as idle.
    return sum(values[:8]), values[3] + values[4]


def cpu_percent(prev, cur):
    dt = cur[0] - prev[0]
    if dt <= 0:
        return None
    busy = 100.0 * (1 - (cur[1] - prev[1]) / dt)
    return round(min(100, max(0, busy)), 1)


def meminfo():
    m = {}
    for line in read("/proc/meminfo").splitlines():
        key, value = line.split(":", 1)
        m[key] = int(value.split()[0]) * 1024
    total = m["MemTotal"]
    avail = m.get("MemAvailable")
    if avail is None:
        avail = m["MemFree"] + m.get("Cached", 0) + m.get("Buffers", 0)
    return total, max(0, total - avail)


def number(value, scale=1, limit=2**53 - 1):
    try:
        n = int(value) * scale
        return n if 0 <= n <= limit else None
    except ValueError:
        return None  # e.g. [N/A] on shared-memory GPUs


def smi(query):
    try:
        result = subprocess.run(
            ["nvidia-smi", query, "--format=csv,noheader,nounits"],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            timeout=2, check=True)
        return list(csv.reader(result.stdout.decode("utf-8", "replace").splitlines(),
                               skipinitialspace=True))
    except FileNotFoundError:
        return []
    except (OSError, subprocess.SubprocessError, csv.Error):
        return None


def gpus():
    cards, vram = [], {}
    rows = smi("--query-gpu=index,name,utilization.gpu,memory.used,memory.total")
    for fields in rows or []:
        if len(fields) != 5 or number(fields[0]) is None:
            continue
        index, name, util, used, total = fields
        cards.append(dict(id="GPU " + index, name=name[:100], util=number(util, limit=100),
                          used=number(used, 2**20), total=number(total, 2**20)))

    # Per-process numbers cover NVIDIA compute contexts only. Sum across cards.
    nvidia_error = rows is None
    if cards:
        processes = smi("--query-compute-apps=pid,used_memory")
        nvidia_error = processes is None
        for fields in processes or []:
            if len(fields) != 2:
                continue
            pid, size = number(fields[0], limit=2**31 - 1), number(fields[1], 2**20)
            if pid and size is not None:
                vram[pid] = vram.get(pid, 0) + size

    for path in sorted(glob.glob("/sys/class/drm/card[0-9]*")):
        card = path.split("/")[-1]
        base = path + "/device/"
        if not card[4:].isdigit() or read(base + "vendor").strip() != "0x1002":
            continue
        cards.append(dict(id="AMD " + card[4:], name=read(base + "product_name").strip()[:100] or card,
                          util=number(read(base + "gpu_busy_percent"), limit=100),
                          used=number(read(base + "mem_info_vram_used")),
                          total=number(read(base + "mem_info_vram_total"))))
    return cards[:64], vram, nvidia_error


def proc_times():
    out = {}
    page = os.sysconf("SC_PAGE_SIZE")
    for pid in os.listdir("/proc"):
        if not pid.isdigit():
            continue
        stat = read(f"/proc/{pid}/stat")
        # comm can itself contain whitespace and parentheses.
        end = stat.rfind(")")
        fields = stat[end + 2:].split()
        try:
            ticks = int(fields[11]) + int(fields[12])
            start, rss = int(fields[19]), max(0, int(fields[21])) * page
            out[int(pid)] = (start, ticks, rss, stat[stat.find("(") + 1:end][:64])
        except (ValueError, IndexError):  # exited or inaccessible
            continue
    return out


def top_procs(prev, cur, dt, vram):
    elapsed = os.sysconf("SC_CLK_TCK") * dt
    rows = []
    for pid, (start, ticks, rss, name) in cur.items():
        cpu = None
        if pid in prev and prev[pid][0] == start and elapsed > 0:
            cpu = round(100.0 * max(0, ticks - prev[pid][1]) / elapsed, 1)
        rows.append(dict(pid=pid, name=name, cpu=cpu, rss=rss, vram=vram.get(pid)))
    # A GPU process may be outside this PID namespace or hidden by hidepid.
    for pid, size in vram.items():
        if pid not in cur:
            rows.append(dict(pid=pid, name="—", cpu=None, rss=None, vram=size))
    ranked = {}
    for key in ("cpu", "rss", "vram"):
        candidates = (r for r in rows if r[key] is not None)
        for row in sorted(candidates, key=lambda r: (-r[key], -(r["rss"] or 0), r["pid"]))[:20]:
            ranked[row["pid"]] = row
    return list(ranked.values())


def main():
    if not sys.platform.startswith("linux"):
        sys.exit(72)
    signal.alarm(30)
    prev_cpu, prev_procs, previous = cpu_times(), proc_times(), time.monotonic()
    time.sleep(0.35)
    # No background polling. EOF stops the sampler even if the tab closed mid-read.
    for request in sys.stdin.buffer:
        if request != b"next\n":
            break
        signal.alarm(30)
        cur_cpu, cur_procs, now = cpu_times(), proc_times(), time.monotonic()
        total, used = meminfo()
        cards, vram, nvidia_error = gpus()
        sample = dict(cpu=cpu_percent(prev_cpu, cur_cpu), cores=os.cpu_count() or 1,
                      memoryTotal=total, memoryUsed=used, gpus=cards, nvidiaError=nvidia_error,
                      processCount=len(cur_procs),
                      processes=top_procs(prev_procs, cur_procs, now - previous, vram))
        print("W2T-MON " + json.dumps(sample, separators=(",", ":")), flush=True)
        prev_cpu, prev_procs, previous = cur_cpu, cur_procs, now


if __name__ == "__main__":
    try:
        main()
    except BrokenPipeError:
        pass
    except (KeyError, IndexError, ValueError, OSError):
        sys.exit(73)
