"""Test cho affiliate_pipeline.py, chỉ dùng thư viện chuẩn: python3 -m unittest hermes/test_affiliate_pipeline.py"""
from __future__ import annotations

import json
import re
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import affiliate_pipeline as ap  # noqa: E402

HEADER = ["STT", "Social", "Ads", "Danh Mục", "Tên Store", "Link Web", "Link Login", "User", "Pass", "Note", "Link affiliate",
          "Harness Status", "Harness Run", "Harness Updated", "Harness Note"]
SECRET = "SECRET-DO-NOT-READ"


def col_index(letters: str) -> int:
    n = 0
    for ch in letters:
        n = n * 26 + (ord(ch) - 64)
    return n - 1


class FakeSheets(ap.Sheets):
    def __init__(self, tabs: dict[str, list[list[str]]]):
        self.tabs, self.reads, self.writes = tabs, [], []

    def _parse(self, rng: str):
        m = re.fullmatch(r"'((?:[^']|'')+)'!(.+)", rng)
        assert m, rng
        tab, ref = m.group(1).replace("''", "'"), m.group(2)
        if re.fullmatch(r"\d+:\d+", ref):
            r = int(ref.split(":")[0])
            return tab, r, r, 0, None
        m2 = re.fullmatch(r"([A-Z]+)(\d+):([A-Z]+)(\d*)", ref)
        assert m2, ref
        return tab, int(m2.group(2)), int(m2.group(4)) if m2.group(4) else None, col_index(m2.group(1)), col_index(m2.group(3))

    def get(self, rng):
        self.reads.append(rng)
        tab, r0, r1, c0, c1 = self._parse(rng)
        grid = self.tabs[tab]
        r1 = r1 or len(grid)
        out = []
        for r in range(r0, r1 + 1):
            row = grid[r - 1] if r - 1 < len(grid) else []
            cells = row[c0:(c1 + 1 if c1 is not None else None)]
            for c in range(c0, (c1 + 1) if c1 is not None else len(row)):
                assert c >= len(row) or grid[0][c] not in ("Link Login", "User", "Pass") or r == 1, f"read login column {rng}"
            out.append(cells)
        while out and not any(out[-1]):
            out.pop()
        return out

    def update(self, rng, values):
        self.writes.append((rng, values))
        tab, r0, _, c0, _ = self._parse(rng)
        grid = self.tabs[tab]
        while len(grid) < r0:
            grid.append([])
        row = grid[r0 - 1]
        for j, v in enumerate(values[0]):
            while len(row) <= c0 + j:
                row.append("")
            row[c0 + j] = v

    def cell(self, tab, row, name):
        grid = self.tabs[tab]
        idx = grid[0].index(name)
        r = grid[row - 1]
        return r[idx] if idx < len(r) else ""


def row(name, note, link, status=""):
    return ["1", "", "", "", name, "https://x", SECRET, SECRET, SECRET, note, link, status, "", "", ""]


class FakeMcp:
    def __init__(self, handlers):
        self.handlers, self.calls = handlers, []

    def call(self, tool, args):
        self.calls.append((tool, args))
        return self.handlers[tool](args)


def make_cfg(tmp, tabs):
    return ap.Config(harness_url="h", harness_token="t", bulk_url="b", bulk_token="t", sheet_id="s", gapi=[],
                     state_dir=Path(tmp), tabs=tabs, batch_size=50, max_waiting=20)


CSV = (
    "brand,market,brand_type,categories,domain,affiliate_link,logo,about,kind,code,target_url,discount_type,value,min_order,product,title,ends,exclusive,Verified\n"
    "Alpha,US,dtc,Shoes,alpha.com,https://alpha.com/?ref=1,https://alpha.com/logo.png,\"Alpha makes shoes.\nSecond line.\",deal,,,% off,10,,,10% Off,,,Y\n"
    "Alpha,US,dtc,Shoes,alpha.com,https://alpha.com/?ref=1,,,code,ALPHA10,,% off,10,,,10% Off Code,,no,Y\n"
)


class Tests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()

    def test_col_letter_and_csv_lines(self):
        self.assertEqual([ap.col_letter(i) for i in (0, 25, 26, 51, 52)], ["A", "Z", "AA", "AZ", "BA"])
        header, rows = ap.parse_csv_with_lines(CSV)
        self.assertEqual(header[0], "brand")
        self.assertEqual([line for line, _ in rows], [2, 4])   # dòng 2 kéo dài 2 dòng vật lý vì about có xuống dòng

    def test_drop_rows_moves_logo_and_about(self):
        header, rows = ap.parse_csv_with_lines(CSV)
        kept = ap.drop_rows(header, rows, {2})
        self.assertEqual(len(kept), 1)
        self.assertEqual(kept[0]["code"], "ALPHA10")
        self.assertEqual(kept[0]["logo"], "https://alpha.com/logo.png")
        self.assertTrue(kept[0]["about"].startswith("Alpha makes shoes."))

    def test_scan_filters_approved_dedupes_and_never_reads_login_columns(self):
        sheets = FakeSheets({
            "A": [HEADER, row("Alpha", "", "https://alpha.com/?ref=1"), row("Beta", "Pending", "https://beta.com/?ref=1"),
                  row("Gamma", "", ""), row("Delta", "", "https://delta.com/?ref=1", ap.S_WAITING)],
            "B B": [HEADER, row("Alpha again", "", "https://alpha.com/?ref=1"), row("Eps", "", "https://eps.com/?ref=1")],
        })
        p = ap.Pipeline(make_cfg(self.tmp, ["A", "B B"]), sheets, FakeMcp({}), FakeMcp({}), out=lambda s: None)
        cands = p.scan(50, retry=False)
        self.assertEqual([c.link for c in cands], ["https://alpha.com/?ref=1", "https://eps.com/?ref=1"])
        self.assertEqual(cands[0].rows, [("A", 2), ("B B", 2)])
        for rng in sheets.reads:
            self.assertNotRegex(rng, r"!(G|H|I)\d", "login columns must never be read")
        with self.assertRaises(ValueError):
            ap.read_column(sheets, ap.read_tab_info(sheets, "A"), "Pass")

    def test_full_flow(self):
        sheets = FakeSheets({"A": [HEADER, row("Alpha", "", "https://alpha.com/?ref=1"), row("Beta", "", "https://beta.com/?ref=1"),
                                   row("Gamma", "", "https://gamma.com/?ref=1")]})
        run = {"status": "running"}
        imports = []
        harness = FakeMcp({
            "run_batch": lambda a: {"run_id": "run-1", "links": len(a["links"])},
            "get_run": lambda a: {**run, "total": 3, "done": 2, "failed": 1, "cost_usd": 0.01,
                                  "failures": [{"link": "https://gamma.com/?ref=1", "error": "network"}]},
            "get_run_file": lambda a: CSV if a["name"] == "offers.csv" else [
                {"link": "https://alpha.com/?ref=1", "brand": {"domain": "alpha.com"}, "published": [1, 2], "held": []},
                {"link": "https://beta.com/?ref=1", "brand": {"domain": "beta.com"}, "published": [], "held": [1]}],
        })
        sent = []
        bulk = FakeMcp({
            "import_status": lambda a: {"imports": imports},
            "check_sheet": lambda a: {"counts": {"ok": 1, "duplicate": 0, "error": 1}, "rows": [{"line": 2, "issue": "Deal needs a target URL", "warning": None}]},
            "send_sheet": lambda a: (sent.append(a), {"id": "imp-1"})[1],
        })
        out = []
        cfg = make_cfg(self.tmp, ["A"])

        p = ap.Pipeline(cfg, sheets, harness, bulk, out=out.append)
        p.tick(); p.report()
        self.assertEqual(harness.calls[0], ("run_batch", {"links": ["https://alpha.com/?ref=1", "https://beta.com/?ref=1", "https://gamma.com/?ref=1"]}))
        self.assertEqual(sheets.cell("A", 2, "Harness Status"), ap.S_RUNNING)
        self.assertEqual(sheets.cell("A", 2, "Note"), "")
        self.assertEqual(out, [])   # lô đầu tiên bắt đầu im lặng

        p = ap.Pipeline(cfg, sheets, harness, bulk, out=out.append)
        p.tick(); p.report()
        self.assertEqual(out, [])   # còn running: im lặng

        run["status"] = "done"
        p = ap.Pipeline(cfg, sheets, harness, bulk, out=out.append)
        p.tick(); p.report()
        self.assertEqual(len(sent), 1)
        self.assertEqual(sent[0]["name"], "Harness run-1 (3 brand)")
        _, kept = ap.parse_csv_with_lines(sent[0]["csv"])
        self.assertEqual([r["code"] for _, r in kept], ["ALPHA10"])
        self.assertEqual(kept[0][1]["logo"], "https://alpha.com/logo.png")
        self.assertEqual(sheets.cell("A", 2, "Harness Status"), ap.S_WAITING)
        self.assertIn("1 offer gửi duyệt, 1 dòng bị bỏ", sheets.cell("A", 2, "Harness Note"))
        self.assertEqual(sheets.cell("A", 3, "Harness Status"), ap.S_ZERO)
        # Gamma lỗi ở lần đầu, rồi được chạy lại ngay trong tick này nên đang ở trạng thái Đang chạy
        errors = [(r, v[0]) for r, v in sheets.writes if v[0][0] == ap.S_ERROR]
        self.assertEqual([(r, v[0], v[1], v[3]) for r, v in errors], [("'A'!L4:O4", ap.S_ERROR, "run-1", "network")])
        self.assertEqual(sheets.cell("A", 4, "Harness Status"), ap.S_RUNNING)
        self.assertEqual(p.state.data["attempts"], {"https://gamma.com/?ref=1": 1})
        self.assertIn("Lô run-1 xong", out[-1])
        self.assertIn("check_issue 1", out[-1])
        anomalies = [json.loads(l)["kind"] for l in (Path(self.tmp) / "anomalies.jsonl").read_text().splitlines()]
        self.assertEqual(sorted(anomalies), ["check_issue", "harness_failed"])
        # cùng tick: không còn brand mới nên chạy lại Gamma (lỗi lần đầu)
        self.assertEqual(harness.calls[-1], ("run_batch", {"links": ["https://gamma.com/?ref=1"]}))
        self.assertIn("Bắt đầu lô run-1", out[-1])

        imports.append({"id": "imp-1", "name": "Harness run-1 (3 brand)", "state": "saved"})
        run["status"] = "running"
        p = ap.Pipeline(cfg, sheets, harness, bulk, out=out.append)
        p.tick(); p.report()
        self.assertEqual(sheets.cell("A", 2, "Harness Status"), ap.S_IMPORTED)
        self.assertEqual(p.state.data["imports"], [])

    def test_adopt_run_sends_reused_brands_only_for_rows_not_yet_run(self):
        # Alpha: chưa chạy; Beta: Hermes đã chạy ở production (có Harness Status); Delta: không có trên sheet.
        sheets = FakeSheets({"A": [HEADER, row("Alpha", "", "https://alpha.com/?ref=1"),
                                   row("Beta", "", "https://beta.com/?ref=1", status=ap.S_WAITING)]})
        csv_text = CSV + "Beta,US,dtc,Shoes,beta.com,https://beta.com/?ref=1,,,code,BETA5,,% off,5,,,5% Off Code,,no,Y\n"
        harness = FakeMcp({
            "get_run": lambda a: {"status": "done", "total": 3, "done": 3, "failed": 0, "failures": []},
            "get_run_file": lambda a: csv_text if a["name"] == "offers.csv" else [
                {"link": "https://alpha.com/?ref=1", "brand": {"domain": "alpha.com"}, "published": [1, 2], "held": []},
                {"link": "https://beta.com/?ref=1", "brand": {"domain": "beta.com"}, "published": [1], "held": []},
                {"link": "https://delta.com/?ref=1", "brand": {"domain": "delta.com"}, "published": [1], "held": []}],
            "run_batch": lambda a: self.fail("must not start a new batch while adopting"),
        })
        sent = []
        bulk = FakeMcp({
            "import_status": lambda a: {"imports": []},
            "check_sheet": lambda a: {"rows": []},
            "send_sheet": lambda a: (sent.append(a), {"id": "imp-7"})[1],
        })
        out = []
        cfg = make_cfg(self.tmp, ["A"])
        p = ap.Pipeline(cfg, sheets, harness, bulk, out=out.append)
        p.state.data["adopt"] = ["run-reuse-1"]
        p.state.save()
        p.tick(); p.report()
        self.assertEqual(p.state.data["current"]["run_id"], "run-reuse-1")
        self.assertTrue(p.state.data["current"]["adopted"])
        self.assertEqual([i["link"] for i in p.state.data["current"]["items"]], ["https://alpha.com/?ref=1"])
        self.assertEqual(sheets.cell("A", 2, "Harness Status"), ap.S_RUNNING)
        self.assertEqual(sheets.cell("A", 3, "Harness Status"), ap.S_WAITING)   # Beta giữ nguyên
        self.assertIn("Dùng lại run run-reuse-1", out[-1])

        p = ap.Pipeline(cfg, sheets, harness, bulk, out=out.append)
        p.tick(); p.report()
        self.assertEqual(len(sent), 1)
        self.assertIn("dùng lại từ dev", sent[0]["name"])
        _, kept = ap.parse_csv_with_lines(sent[0]["csv"])
        self.assertEqual(sorted({r["domain"] for _, r in kept}), ["alpha.com"])
        self.assertEqual(sheets.cell("A", 2, "Harness Status"), ap.S_WAITING)
        self.assertIn("(dùng lại từ dev)", sheets.cell("A", 2, "Harness Note"))
        self.assertEqual(p.state.data["adopt"], [])
        self.assertIsNone(p.state.data["current"])

    def test_normal_batch_marks_brands_the_worker_reused_from_dev(self):
        sheets = FakeSheets({"A": [HEADER, row("Alpha", "", "https://alpha.com/?ref=1")]})
        harness = FakeMcp({
            "run_batch": lambda a: {"run_id": "run-9"},
            "get_run": lambda a: {"status": "done", "total": 1, "done": 1, "failed": 0, "failures": []},
            "get_run_file": lambda a: CSV if a["name"] == "offers.csv" else [
                {"link": "https://alpha.com/?ref=1", "brand": {"domain": "alpha.com"}, "published": [1, 2], "held": [],
                 "review": ["reused from dev database (last dev run 2026-12-30), rechecked 2027-01-02"]}],
        })
        bulk = FakeMcp({"import_status": lambda a: {"imports": []}, "check_sheet": lambda a: {"rows": []},
                        "send_sheet": lambda a: {"id": "imp-8"}})
        cfg = make_cfg(self.tmp, ["A"])
        p = ap.Pipeline(cfg, sheets, harness, bulk, out=lambda s: None)
        p.tick(); p.report()
        p = ap.Pipeline(cfg, sheets, harness, bulk, out=lambda s: None)
        p.tick(); p.report()
        self.assertEqual(sheets.cell("A", 2, "Harness Status"), ap.S_WAITING)
        self.assertEqual(sheets.cell("A", 2, "Harness Note"), "2 offer gửi duyệt (dùng lại từ dev)")

    def test_send_once_does_not_resend_after_lost_answer(self):
        sheets = FakeSheets({"A": [HEADER]})
        bulk = FakeMcp({"import_status": lambda a: {"imports": [{"id": "imp-9", "name": "N", "state": "waiting"}]},
                        "send_sheet": lambda a: {"id": "new"}})
        p = ap.Pipeline(make_cfg(self.tmp, ["A"]), sheets, FakeMcp({}), bulk, out=lambda s: None)
        p.state.data["pending_send"] = {"name": "N", "run_id": "r"}
        self.assertEqual(p.send_once("N", "csv", "r"), "imp-9")
        self.assertNotIn("send_sheet", [c[0] for c in bulk.calls])

    def test_waiting_limit_stops_new_batches(self):
        sheets = FakeSheets({"A": [HEADER, row("Alpha", "", "https://alpha.com/?ref=1")]})
        harness = FakeMcp({"run_batch": lambda a: {"run_id": "x"}})
        bulk = FakeMcp({"import_status": lambda a: {"imports": [{"id": str(i), "name": str(i), "state": "waiting"} for i in range(18)]}})
        out = []
        p = ap.Pipeline(make_cfg(self.tmp, ["A"]), sheets, harness, bulk, out=out.append)
        p.tick(); p.report()
        self.assertEqual(harness.calls, [])
        self.assertIn("18 import chờ duyệt", out[0])

    def test_init_columns_only_writes_header(self):
        header = HEADER[:11]
        sheets = FakeSheets({"A": [header, ["1"] * 11], "B": [HEADER]})
        res = ap.init_columns(make_cfg(self.tmp, ["A", "B"]), sheets)
        self.assertEqual(sheets.writes, [("'A'!L1:O1", [ap.HARNESS_COLS])])
        self.assertEqual(len(res), 1)

    def test_env_file_parsing(self):
        f = Path(self.tmp) / ".env"
        f.write_text('A=1\n# c\nB="two words"\nexport C=3 # note\nD=\n')
        self.assertEqual(ap.read_env_file(f), {"A": "1", "B": "two words", "C": "3", "D": ""})

    def test_mcp_client_reads_json_and_sse_and_reports_tool_errors(self):
        import http.server
        import threading
        seen = []

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                seen.append((self.headers.get("Authorization"), body["method"]))
                if body["method"] == "initialize":
                    payload, sse = {"jsonrpc": "2.0", "id": 0, "result": {}}, False
                elif body["params"]["name"] == "get_run":
                    payload, sse = {"jsonrpc": "2.0", "id": 1, "result": {"content": [{"type": "text", "text": '{"status": "done"}'}]}}, True
                else:
                    payload, sse = {"jsonrpc": "2.0", "id": 1, "result": {"content": [{"type": "text", "text": "run not found"}], "isError": True}}, False
                raw = (f"event: message\ndata: {json.dumps(payload)}\n\n" if sse else json.dumps(payload)).encode()
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream" if sse else "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

        srv = http.server.HTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            c = ap.McpClient(f"http://127.0.0.1:{srv.server_port}/mcp", "tok")
            self.assertEqual(c.call("get_run", {"run_id": "r"}), {"status": "done"})
            with self.assertRaises(ap.ToolError):
                c.call("export", {"run_id": "r"})
            self.assertEqual(seen[0], ("Bearer tok", "initialize"))
            self.assertEqual([m for _, m in seen], ["initialize", "tools/call", "tools/call"])
        finally:
            srv.shutdown()


if __name__ == "__main__":
    unittest.main()
