"""Host side of the measure: once a second, how adb sees the emulator and what its process costs the runner."""

from __future__ import annotations

import os
import subprocess
import sys
import time
from pathlib import Path

SERIAL = "emulator-5554"
TICKS = os.sysconf("SC_CLK_TCK")
PAGE = os.sysconf("SC_PAGE_SIZE")


def read(path: str) -> str:
    try:
        return Path(path).read_text()
    except OSError:
        return ""


def adb_state() -> str:
    try:
        out = subprocess.run(["adb", "devices"], capture_output=True, text=True, timeout=5, check=False).stdout
    except subprocess.TimeoutExpired:
        return "adb-timeout"
    for line in out.splitlines():
        if line.startswith(SERIAL):
            return line.split()[1]
    return "absent"


def emulator_pid() -> int | None:
    for entry in os.listdir("/proc"):
        if entry.isdigit() and read(f"/proc/{entry}/comm").startswith("qemu-system"):
            return int(entry)
    return None


def stat_fields(text: str) -> tuple[str, list[str]]:
    # The name can hold spaces and parentheses: cut on the last one.
    name, _, rest = text.partition("(")[2].rpartition(")")
    return name, rest.split()


def threads(pid: int) -> dict[str, tuple[str, int, str]]:
    found = {}
    try:
        ids = os.listdir(f"/proc/{pid}/task")
    except OSError:
        return found
    for tid in ids:
        name, fields = stat_fields(read(f"/proc/{pid}/task/{tid}/stat"))
        if len(fields) > 12:
            found[tid] = (name, int(fields[11]) + int(fields[12]), fields[0])
    return found


def main(folder: Path) -> None:
    samples = (folder / "host.tsv").open("a", buffering=1)
    tops = (folder / "threads.tsv").open("a", buffering=1)
    events = (folder / "events.txt").open("a", buffering=1)
    samples.write("at\tadb\tadb_ms\temu_cpu\temu_rss_mb\temu_threads\tload1\tmem_avail_mb\tcpu_busy\tcpu_steal\tcpu_iowait\tpsi_cpu\tpsi_mem\tpsi_io\n")
    pid, before, cpu_before, at_before, state_before = None, {}, None, None, None
    while True:
        started = time.time()
        state = adb_state()
        adb_ms = (time.time() - started) * 1000
        if pid is None or not Path(f"/proc/{pid}").exists():
            pid, before = emulator_pid(), {}
        now = threads(pid) if pid else {}
        at = time.time()
        elapsed = at - at_before if at_before else 1.0
        burnt = {tid: value[1] - before[tid][1] for tid, value in now.items() if tid in before}
        percent = {tid: ticks / TICKS / elapsed * 100 for tid, ticks in burnt.items()}
        cpu = [int(value) for value in read("/proc/stat").splitlines()[0].split()[1:9]]
        delta = [a - b for a, b in zip(cpu, cpu_before)] if cpu_before else [0] * 8
        total = sum(delta) or 1
        mem = {line.split(":")[0]: int(line.split()[1]) for line in read("/proc/meminfo").splitlines() if ":" in line}
        psi = [(read(f"/proc/pressure/{kind}").split("avg10=") + ["", ""])[1].split(" ")[0] for kind in ("cpu", "memory", "io")]
        rss = read(f"/proc/{pid}/statm").split() if pid else []
        samples.write(
            f"{at:.3f}\t{state}\t{adb_ms:.0f}\t{sum(percent.values()):.0f}\t{int(rss[1]) * PAGE // 2**20 if rss else ''}\t{len(now)}\t"
            f"{read('/proc/loadavg').split()[0]}\t{mem.get('MemAvailable', 0) // 1024}\t{100 * (total - delta[3] - delta[4]) / total:.0f}\t"
            f"{100 * delta[7] / total:.1f}\t{100 * delta[4] / total:.1f}\t" + "\t".join(psi) + "\n"
        )
        busiest = sorted(percent, key=percent.get, reverse=True)[:8]
        tops.write(f"{at:.3f}\t" + "\t".join(f"{now[tid][0]}/{tid}/{now[tid][2]}={percent[tid]:.0f}" for tid in busiest) + "\n")
        if state != state_before:
            events.write(f"{at:.3f} adb {state_before} -> {state}\n")
            if state_before == "device" and pid:
                for tid, (name, _, run_state) in sorted(now.items(), key=lambda item: item[1][0]):
                    events.write(f"  thread {name}/{tid} {run_state} {percent.get(tid, 0):.0f}% wchan={read(f'/proc/{pid}/task/{tid}/wchan')}\n")
        before, cpu_before, at_before, state_before = now, cpu, at, state
        time.sleep(max(0.0, 1.0 - (time.time() - started)))


if __name__ == "__main__":
    main(Path(sys.argv[1]))
