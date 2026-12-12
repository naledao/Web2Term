"""User-run offline tests: python3 tests/ssh-monitor-sampler.py

All Linux files, system calls and GPU queries use fixtures.
"""
import importlib.util
import io
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
source = Path(__file__).resolve().parents[1] / "src/main/ssh-monitor/sampler.py"
spec = importlib.util.spec_from_file_location("sampler", source)
sampler = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sampler)


class SamplerTest(unittest.TestCase):
    def test_cpu_and_memory(self):
        files = {"/proc/stat": "cpu  45 0 5 80 20 0 0 0 30 0\ncpu0 0 0\n",
                 "/proc/meminfo": "MemTotal: 8192 kB\nMemFree: 32 kB\nMemAvailable: 2048 kB\n"}
        with patch.object(sampler, "read", side_effect=files.__getitem__):
            self.assertEqual(sampler.cpu_times(), (150, 100))
            self.assertEqual(sampler.cpu_percent((100, 70), (150, 100)), 40)
            self.assertIsNone(sampler.cpu_percent((100, 70), (100, 70)))
            self.assertEqual(sampler.meminfo(), (8192 * 1024, 6144 * 1024))

    def test_multiple_gpus_and_missing_metrics(self):
        base = "/sys/class/drm/card10/device/"
        files = {base + "vendor": "0x1002\n", base + "gpu_busy_percent": "50\n",
                 base + "mem_info_vram_used": "4096", base + "mem_info_vram_total": "8192"}
        responses = [[["0", "A100", "10", "32", "40960"], ["1", "GPU", "0", "[N/A]", "N/A"]],
                     [["7", "11"], ["7", "21"], ["8", "[N/A]"]]]
        with patch.object(sampler, "smi", side_effect=responses), \
                patch.object(sampler.glob, "glob", return_value=["/sys/class/drm/card10"]), \
                patch.object(sampler, "read", side_effect=lambda path: files.get(path, "")):
            cards, vram, error = sampler.gpus()
            self.assertFalse(error)
            self.assertEqual(len(cards), 3)
            self.assertEqual(cards[0]["used"], 32 * 2**20)
            self.assertIsNone(cards[1]["used"])
            self.assertEqual(cards[1]["util"], 0)
            self.assertEqual((cards[2]["used"], cards[2]["util"]), (4096, 50))
            self.assertEqual(vram, {7: 32 * 2**20})

    def test_bad_driver_values_do_not_replace_missing_data_with_zero(self):
        responses = [[["0", "GPU", "4294967295", "-1", "2048"]], [["0", "1024"]]]
        with patch.object(sampler.glob, "glob", return_value=[]), \
                patch.object(sampler, "smi", side_effect=responses):
            cards, vram, _ = sampler.gpus()
            self.assertIsNone(cards[0]["util"])
            self.assertIsNone(cards[0]["used"])
            self.assertEqual(cards[0]["total"], 2048 * 2**20)
            self.assertEqual(vram, {})

    def test_missing_or_failing_nvidia_smi(self):
        with patch.object(sampler.glob, "glob", return_value=[]), \
                patch.object(sampler.subprocess, "run", side_effect=[FileNotFoundError(), OSError()]):
            self.assertEqual(sampler.gpus(), ([], {}, False))
            self.assertEqual(sampler.gpus(), ([], {}, True))

    def test_compute_query_failure_is_not_an_empty_process_list(self):
        device = [["0", "GPU", "10", "32", "2048"]]
        with patch.object(sampler.glob, "glob", return_value=[]), \
                patch.object(sampler, "smi", side_effect=[device, None, device, []]):
            cards, vram, error = sampler.gpus()
            self.assertEqual(cards[0]["util"], 10)
            self.assertEqual(vram, {})
            self.assertTrue(error)
            self.assertEqual(sampler.gpus(), (cards, {}, False))

    def test_process_name_rss_and_reused_pid(self):
        fields = ["S"] + ["0"] * 10 + ["250", "55"] + ["0"] * 6 + ["1234", "0", "8"]
        stat = "7 (a ) b) " + " ".join(fields)
        with patch.object(sampler.os, "listdir", return_value=["7", "8"]), \
                patch.object(sampler, "read", side_effect=[stat, ""]), \
                patch.object(sampler.os, "sysconf", create=True, side_effect=[4096, 100]):
            cur = sampler.proc_times()
            self.assertEqual(cur, {7: (1234, 305, 32768, "a ) b")})
            cur[9] = (100, 231, 500, "worker")
            prev = {7: (1233, 10, 0, "old"), 9: (100, 31, 0, "worker")}
            rows = {p["pid"]: p for p in sampler.top_procs(prev, cur, 1, {15: 256})}
            self.assertIsNone(rows[7]["cpu"])
            self.assertEqual(rows[9]["cpu"], 200)
            self.assertEqual(rows[15]["vram"], 256)
            self.assertIsNone(rows[15]["rss"])

    def test_only_one_frame_per_request_and_exit_on_eof(self):
        with patch.object(sampler.sys, "platform", "linux"), \
                patch.object(sampler.sys, "stdin", io.TextIOWrapper(io.BytesIO(b"next\nnext\n"))), \
                patch.object(sampler.sys, "stdout", new_callable=io.StringIO) as stdout, \
                patch.object(sampler.signal, "alarm", create=True), patch.object(sampler.time, "sleep"), \
                patch.object(sampler, "cpu_times", side_effect=[(100, 50), (200, 60), (300, 120)]), \
                patch.object(sampler, "proc_times", return_value={}), \
                patch.object(sampler, "meminfo", return_value=(4096, 1024)), \
                patch.object(sampler, "gpus", return_value=([], {}, False)), \
                patch.object(sampler.os, "cpu_count", return_value=8), \
                patch.object(sampler.os, "sysconf", create=True, return_value=100):
            sampler.main()
            lines = stdout.getvalue().splitlines()
            self.assertEqual(len(lines), 2)
            self.assertTrue(all(line.startswith("W2T-MON ") for line in lines))
            self.assertEqual([json.loads(line[8:])["cpu"] for line in lines], [90, 40])


if __name__ == "__main__":
    unittest.main()
