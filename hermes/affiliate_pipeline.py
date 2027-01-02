"""
Affiliate pipeline cho Hermes Agent: sheet "Đăng Ký Dự Án" -> brand-offer-harness (MCP) -> bulk-import (MCP) -> sheet.

Chạy bằng cron của Hermes, kiểu chỉ chạy script (không gọi model):

    hermes cron create "every 30m" --no-agent --script affiliate_pipeline.py --deliver telegram --name affiliate-pipeline

Mỗi lần chạy (tick) làm một việc rồi thoát:
  1. cập nhật trạng thái các Agent Import đã gửi (Đã import / Bị từ chối / Hết hạn),
  2. nếu có lô harness đang chạy: hỏi get_run; xong thì lấy offers.csv + results.json, check_sheet, bỏ dòng lỗi,
     send_sheet, ghi kết quả từng brand vào sheet,
  3. nếu không có lô nào: chọn tối đa 50 brand approved chưa chạy và gọi run_batch.

stdout rỗng = không có gì mới (Hermes không gửi tin). Có nội dung = báo cáo, Hermes gửi nguyên văn qua Telegram.
Chuyện lạ ghi vào <state_dir>/anomalies.jsonl để phân tích sau.

Không bao giờ đọc ba cột "Link Login", "User", "Pass": script chỉ đọc dòng tiêu đề rồi đọc riêng các cột cần dùng,
và chỉ ghi vào 4 cột "Harness Status", "Harness Run", "Harness Updated", "Harness Note".

Lệnh:
    python affiliate_pipeline.py                 một tick (cron gọi kiểu này)
    python affiliate_pipeline.py --dry-run       chỉ đọc sheet và in lô sẽ chạy, không gọi MCP, không ghi sheet
    python affiliate_pipeline.py --limit 3       lô nhỏ, cho lần chạy thử
    python affiliate_pipeline.py --init-columns  thêm 4 cột Harness vào tab nào còn thiếu (ghi dòng tiêu đề)
    python affiliate_pipeline.py --status        in tóm tắt file trạng thái
    python affiliate_pipeline.py --adopt-run RUN_ID [RUN_ID ...]
                                                 xếp run đã có sẵn của harness (ví dụ run "reuse" dùng lại dữ liệu dev) để
                                                 các tick sau gửi đi như một lô thường, thay cho chọn brand mới
Chỉ dùng thư viện chuẩn của Python 3.9+.
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import os
import shlex
import subprocess
import sys
import time
import traceback
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Optional

# ---------------------------------------------------------------- hằng số

DEFAULT_TABS = [
    "Uppromote", "Postaffiliatepro", "Tapfiliate", "Refersion", "Shopify Collabs", "Thầy N.Quang", "socialsnowball",
    "Goaffpro", "typeform", "Rakuten", "Elevatedfaith", "Kickbooster", "superfiliate", "Impact", "CJ", "Partnerize",
    "Affiliatly", "Growthhero", "Awin", "Other", "Dub", "tolt.io", "Shoutout", "Partnerstack", "Firstpromoter",
    "Leaddyno", "Getrewardful",
]
COL_NOTE, COL_LINK, COL_NAME = "Note", "Link affiliate", "Tên Store"
COL_STATUS, COL_RUN, COL_UPDATED, COL_HNOTE = "Harness Status", "Harness Run", "Harness Updated", "Harness Note"
HARNESS_COLS = [COL_STATUS, COL_RUN, COL_UPDATED, COL_HNOTE]
NEVER_READ = {"link login", "user", "pass"}   # so khớp không phân biệt hoa thường, sau khi bỏ khoảng trắng
READ_COLS = [COL_NOTE, COL_LINK, COL_NAME, COL_STATUS]

S_RUNNING, S_WAITING, S_IMPORTED, S_ZERO, S_ERROR = "Đang chạy", "Chờ duyệt", "Đã import", "0 offer", "Lỗi"
S_REJECTED, S_EXPIRED = "Bị từ chối", "Hết hạn"
IMPORT_STATE_TO_STATUS = {"saved": S_IMPORTED, "rejected": S_REJECTED, "expired": S_EXPIRED}

MAX_RETRIES = 1            # brand Lỗi được chạy lại tối đa 1 lần
STUCK_HOURS = 3            # run vẫn running quá 3 giờ thì báo
CSV_MAX_ROWS = 500
CSV_MAX_BYTES = 1_000_000


def now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


# ---------------------------------------------------------------- cấu hình

def read_env_file(path: Path) -> dict[str, str]:
    """Đọc file .env đơn giản: KEY=VALUE, bỏ dòng trống, dòng #, dấu nháy bao ngoài và chú thích # sau giá trị không nháy."""
    out: dict[str, str] = {}
    if not path.exists():
        return out
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        key, val = key.strip(), val.strip()
        if key.startswith("export "):
            key = key[7:].strip()
        if len(val) >= 2 and val[0] == val[-1] and val[0] in "\"'":
            val = val[1:-1]
        elif " #" in val:
            val = val.split(" #", 1)[0].rstrip()
        out[key] = val
    return out


@dataclass
class Config:
    harness_url: str
    harness_token: str
    bulk_url: str
    bulk_token: str
    sheet_id: str
    gapi: list[str]
    state_dir: Path
    tabs: list[str]
    batch_size: int = 50
    max_waiting: int = 20

    @staticmethod
    def load(env: Optional[dict[str, str]] = None) -> "Config":
        home = Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes")
        merged = {**read_env_file(Path(os.environ.get("PIPELINE_ENV_FILE") or home / ".env")), **os.environ, **(env or {})}

        def need(k: str) -> str:
            v = merged.get(k, "").strip()
            if not v:
                raise SystemExit(f"Thiếu biến {k} trong .env của Hermes")
            return v

        gapi = merged.get("PIPELINE_GAPI") or f"python3 {home}/skills/productivity/google-workspace/scripts/google_api.py"
        tabs = [t.strip() for t in merged.get("PIPELINE_TABS", "").split(",") if t.strip()] or DEFAULT_TABS
        return Config(
            harness_url=need("HARNESS_MCP_URL"), harness_token=need("HARNESS_MCP_TOKEN"),
            bulk_url=merged.get("BULK_IMPORT_URL", "https://everydayaudit.com/api/mcp"), bulk_token=need("EVERYDAY_AUDIT_TOKEN"),
            sheet_id=need("PIPELINE_SHEET_ID"), gapi=shlex.split(gapi),
            state_dir=Path(merged.get("PIPELINE_STATE_DIR") or home / "pipeline"), tabs=tabs,
            batch_size=int(merged.get("PIPELINE_BATCH_SIZE", "50")), max_waiting=int(merged.get("PIPELINE_MAX_WAITING", "20")),
        )


# ---------------------------------------------------------------- MCP qua HTTP

class ToolError(RuntimeError):
    pass


class McpClient:
    """Gọi tool của một MCP server Streamable HTTP không giữ phiên (mỗi request một server mới)."""

    def __init__(self, url: str, token: str, timeout: int = 120):
        self.url, self.token, self.timeout = url, token, timeout
        self._ready = False

    def _post(self, body: dict[str, Any]) -> dict[str, Any]:
        req = urllib.request.Request(self.url, json.dumps(body).encode("utf-8"), {
            "Authorization": f"Bearer {self.token}", "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream"}, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                raw = r.read().decode("utf-8")
        except urllib.error.HTTPError as e:   # không in thân lỗi: có thể lặp lại header
            raise ToolError(f"HTTP {e.code} từ {self.url.split('/')[2]}") from None
        except urllib.error.URLError as e:
            raise ToolError(f"không kết nối được {self.url.split('/')[2]}: {e.reason}") from None
        if "data:" in raw[:200]:   # server trả dạng SSE
            datas = [l[5:].strip() for l in raw.splitlines() if l.startswith("data:")]
            raw = datas[-1] if datas else ""
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            raise ToolError(f"câu trả lời không phải JSON từ {self.url.split('/')[2]}") from None

    def call(self, tool: str, args: dict[str, Any]) -> Any:
        if not self._ready:
            self._post({"jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {
                "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "affiliate-pipeline", "version": "1"}}})
            self._ready = True
        res = self._post({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": tool, "arguments": args}})
        if "error" in res:
            raise ToolError(f"{tool}: {str(res['error'])[:300]}")
        out = res.get("result") or {}
        content = out.get("content") or [{}]
        text = content[0].get("text", "") if content else ""
        if out.get("isError"):
            raise ToolError(f"{tool}: {text[:300]}")
        if text[:1] in "[{":
            try:
                return json.loads(text)
            except json.JSONDecodeError:
                pass
        return text


# ---------------------------------------------------------------- Google Sheets qua skill google-workspace

def quote_tab(tab: str) -> str:
    return "'" + tab.replace("'", "''") + "'"


def col_letter(idx: int) -> str:
    """0 -> A, 25 -> Z, 26 -> AA."""
    s, n = "", idx + 1
    while n:
        n, r = divmod(n - 1, 26)
        s = chr(65 + r) + s
    return s


class Sheets:
    """Giao diện tối thiểu script cần: đọc một dải, ghi một dải."""

    def get(self, rng: str) -> list[list[str]]:
        raise NotImplementedError

    def update(self, rng: str, values: list[list[str]]) -> None:
        raise NotImplementedError


class GapiSheets(Sheets):
    """Gọi `google_api.py sheets get|update` của skill google-workspace. Giãn cách lệnh để ở dưới hạn mức 60 lần/phút của Sheets API."""

    def __init__(self, cmd: list[str], sheet_id: str, min_interval: float = 1.1):
        self.cmd, self.sheet_id, self.min_interval, self._last = cmd, sheet_id, min_interval, 0.0

    def _run(self, args: list[str]) -> str:
        wait = self._last + self.min_interval - time.monotonic()
        if wait > 0:
            time.sleep(wait)
        self._last = time.monotonic()
        p = subprocess.run([*self.cmd, *args], capture_output=True, text=True, timeout=120)
        if p.returncode != 0:
            raise ToolError(f"sheets {args[0]} lỗi: {(p.stderr or p.stdout).strip()[:300]}")
        return p.stdout

    def get(self, rng: str) -> list[list[str]]:
        out = self._run(["sheets", "get", self.sheet_id, rng]).strip()
        if not out:
            return []
        data = json.loads(out)
        if isinstance(data, dict):
            data = data.get("values", [])
        return [[("" if c is None else str(c)) for c in row] for row in (data or [])]

    def update(self, rng: str, values: list[list[str]]) -> None:
        self._run(["sheets", "update", self.sheet_id, rng, "--values", json.dumps(values, ensure_ascii=False)])


@dataclass
class TabInfo:
    name: str
    cols: dict[str, int]   # tên cột (đã strip) -> chỉ số 0-based

    def has(self, *names: str) -> bool:
        return all(n in self.cols for n in names)


def read_tab_info(sheets: Sheets, tab: str) -> TabInfo:
    rows = sheets.get(f"{quote_tab(tab)}!1:1")
    header = rows[0] if rows else []
    cols: dict[str, int] = {}
    for i, h in enumerate(header):
        name = (h or "").strip()
        if name and name not in cols:
            cols[name] = i
    return TabInfo(tab, cols)


def read_column(sheets: Sheets, info: TabInfo, name: str) -> list[str]:
    """Giá trị từ dòng 2 trở xuống của một cột, theo tên. Từ chối đọc các cột đăng nhập."""
    if name.strip().lower() in NEVER_READ:
        raise ValueError(f"không được đọc cột {name}")
    letter = col_letter(info.cols[name])
    rows = sheets.get(f"{quote_tab(info.name)}!{letter}2:{letter}")
    return [(r[0] if r else "").strip() for r in rows]


def write_harness(sheets: Sheets, info: TabInfo, row: int, values: dict[str, str]) -> None:
    """Ghi các ô Harness của một dòng; cột liền nhau thì ghi một lần."""
    items = sorted(((info.cols[k], k) for k in values if k in HARNESS_COLS and k in info.cols))
    groups: list[list[tuple[int, str]]] = []
    for idx, k in items:
        if groups and groups[-1][-1][0] == idx - 1:
            groups[-1].append((idx, k))
        else:
            groups.append([(idx, k)])
    for g in groups:
        rng = f"{quote_tab(info.name)}!{col_letter(g[0][0])}{row}:{col_letter(g[-1][0])}{row}"
        sheets.update(rng, [[values[k] for _, k in g]])


# ---------------------------------------------------------------- trạng thái và log

class State:
    def __init__(self, path: Path):
        self.path = path
        self.data: dict[str, Any] = {"current": None, "imports": [], "attempts": {}, "pending_send": None, "flags": {}, "adopt": []}
        if path.exists():
            self.data.update(json.loads(path.read_text(encoding="utf-8")))

    def save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.data, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, self.path)


class Anomalies:
    def __init__(self, path: Path):
        self.path, self.counts = path, {}

    def log(self, kind: str, **detail: Any) -> None:
        self.counts[kind] = self.counts.get(kind, 0) + 1
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.path.open("a", encoding="utf-8") as f:
            f.write(json.dumps({"at": now_iso(), "kind": kind, **detail}, ensure_ascii=False) + "\n")

    def summary(self) -> str:
        return ", ".join(f"{k} {v}" for k, v in sorted(self.counts.items()))


# ---------------------------------------------------------------- CSV

def parse_csv_with_lines(text: str) -> tuple[list[str], list[tuple[int, dict[str, str]]]]:
    """Header và các dòng kèm số dòng vật lý nơi bản ghi bắt đầu (dòng tiêu đề là 1), giống cách importer đếm."""
    reader = csv.reader(io.StringIO(text))
    header: list[str] = []
    rows: list[tuple[int, dict[str, str]]] = []
    prev_end = 0
    for rec in reader:
        start = prev_end + 1
        prev_end = reader.line_num
        if not header:
            header = rec
            continue
        if not any(c.strip() for c in rec):
            continue
        rows.append((start, {h: (rec[i] if i < len(rec) else "") for i, h in enumerate(header)}))
    return header, rows


def to_csv(header: list[str], rows: list[dict[str, str]]) -> str:
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(header)
    for r in rows:
        w.writerow([r.get(h, "") for h in header])
    return buf.getvalue()


def drop_rows(header: list[str], rows: list[tuple[int, dict[str, str]]], bad_lines: set[int]) -> list[dict[str, str]]:
    """Bỏ các dòng lỗi. logo và about của dòng bị bỏ chuyển sang dòng còn lại kế tiếp của cùng brand (logo) hoặc brand + market (about)."""
    kept: list[dict[str, str]] = []
    carry_logo: dict[str, str] = {}
    carry_about: dict[tuple[str, str], str] = {}
    for line, r in rows:
        brand, market = r.get("brand", ""), r.get("market", "")
        if line in bad_lines:
            if r.get("logo"):
                carry_logo.setdefault(brand, r["logo"])
            if r.get("about"):
                carry_about.setdefault((brand, market), r["about"])
            continue
        r = dict(r)
        if not r.get("logo") and brand in carry_logo:
            r["logo"] = carry_logo.pop(brand)
        if not r.get("about") and (brand, market) in carry_about:
            r["about"] = carry_about.pop((brand, market))
        kept.append(r)
    return kept


# ---------------------------------------------------------------- pipeline

@dataclass
class Candidate:
    link: str
    name: str
    rows: list[tuple[str, int]] = field(default_factory=list)   # (tab, số dòng trên sheet)


class Pipeline:
    def __init__(self, cfg: Config, sheets: Sheets, harness: McpClient, bulk: McpClient, out: Callable[[str], None] = print):
        self.cfg, self.sheets, self.harness, self.bulk = cfg, sheets, harness, bulk
        self.state = State(cfg.state_dir / "state.json")
        self.anom = Anomalies(cfg.state_dir / "anomalies.jsonl")
        self.msgs: list[str] = []
        self.out = out
        self._tabs: dict[str, TabInfo] = {}
        self._links: dict[str, list[str]] = {}

    # ---- sheet

    def tab(self, name: str) -> TabInfo:
        if name not in self._tabs:
            self._tabs[name] = read_tab_info(self.sheets, name)
        return self._tabs[name]

    def scan(self, want: int, retry: bool, only: Optional[set[str]] = None) -> list[Candidate]:
        """Brand approved (Note trống, có Link affiliate). retry=False: Harness Status trống; retry=True: Status = Lỗi và còn lượt.
        only: chỉ lấy các link này (run dùng lại từ dev)."""
        found: dict[str, Candidate] = {}
        attempts = self.state.data["attempts"]
        for tab in self.cfg.tabs:
            info = self.tab(tab)
            if not info.has(COL_NOTE, COL_LINK):
                continue
            if not info.has(*HARNESS_COLS):
                if not self.state.data["flags"].get(f"missing:{tab}"):
                    self.anom.log("missing_columns", tab=tab, missing=[c for c in HARNESS_COLS if c not in info.cols])
                    self.msgs.append(f"Tab {tab} thiếu cột Harness, mình bỏ qua tab này. Chạy --init-columns để thêm.")
                    self.state.data["flags"][f"missing:{tab}"] = True
                continue
            notes, links = read_column(self.sheets, info, COL_NOTE), read_column(self.sheets, info, COL_LINK)
            self._links[tab] = links
            names = read_column(self.sheets, info, COL_NAME) if COL_NAME in info.cols else []
            status = read_column(self.sheets, info, COL_STATUS)
            for i, link in enumerate(links):
                if not link or (i < len(notes) and notes[i]) or (only is not None and link not in only):
                    continue
                st = status[i] if i < len(status) else ""
                if retry:
                    if st != S_ERROR or attempts.get(link, 1) > MAX_RETRIES:
                        continue
                elif st:
                    continue
                c = found.get(link)
                if c is None:
                    if len(found) >= want:
                        continue
                    c = found[link] = Candidate(link, names[i] if i < len(names) else "")
                c.rows.append((tab, i + 2))
            if len(found) >= want:
                break
        return list(found.values())

    def write_rows(self, rows: list[tuple[str, int]], link: str, values: dict[str, str]) -> None:
        """Ghi vào các dòng của một link, sau khi kiểm lại ô Link affiliate; link đã dời chỗ thì tìm lại trong cùng tab."""
        values = {**values, COL_UPDATED: now_iso()}
        by_tab: dict[str, list[int]] = {}
        for tab, row in rows:
            by_tab.setdefault(tab, []).append(row)
        for tab, rws in by_tab.items():
            info = self.tab(tab)
            if tab not in self._links:   # cột Link affiliate không đổi trong một tick, đọc một lần mỗi tab
                self._links[tab] = read_column(self.sheets, info, COL_LINK)
            links = self._links[tab]
            for row in rws:
                target = row
                if not (0 <= row - 2 < len(links) and links[row - 2] == link):
                    hits = [i + 2 for i, l in enumerate(links) if l == link]
                    if not hits:
                        self.anom.log("row_moved", tab=tab, row=row, link=link, found=False)
                        continue
                    target = hits[0]
                    self.anom.log("row_moved", tab=tab, row=row, link=link, found=True, new_row=target)
                write_harness(self.sheets, info, target, values)

    # ---- bulk-import

    def waiting_imports(self) -> list[dict[str, Any]]:
        res = self.bulk.call("import_status", {})
        return res.get("imports", []) if isinstance(res, dict) else []

    def refresh_imports(self, imports: list[dict[str, Any]]) -> None:
        by_id = {i.get("id"): i for i in imports}
        keep = []
        for rec in self.state.data["imports"]:
            cur = by_id.get(rec["id"])
            new = IMPORT_STATE_TO_STATUS.get((cur or {}).get("state", ""))
            if not new:
                keep.append(rec)
                continue
            for item in rec["items"]:
                self.write_rows([tuple(r) for r in item["rows"]], item["link"], {COL_STATUS: new})
            self.msgs.append(f"Import {rec['name']}: {new.lower()} ({len(rec['items'])} brand).")
        self.state.data["imports"] = keep

    # ---- harness

    def start_batch(self, imports: list[dict[str, Any]], limit: int) -> None:
        waiting = sum(1 for i in imports if i.get("state") == "waiting")
        if waiting >= self.cfg.max_waiting - 2:
            if not self.state.data["flags"].get("waiting_full"):
                self.msgs.append(f"Đang có {waiting} import chờ duyệt (giới hạn {self.cfg.max_waiting}), mình tạm chưa chạy lô mới.")
                self.state.data["flags"]["waiting_full"] = True
            return
        self.state.data["flags"].pop("waiting_full", None)
        if self.adopt_next():
            return
        cands = self.scan(limit, retry=False) or self.scan(limit, retry=True)
        if not cands:
            if not self.state.data["flags"].get("all_done"):
                left = len(self.state.data["imports"])
                self.msgs.append("Đã chạy hết brand approved trong sheet." + (f" Còn {left} import chờ anh duyệt." if left else ""))
                self.state.data["flags"]["all_done"] = True
            return
        self.state.data["flags"].pop("all_done", None)
        res = self.harness.call("run_batch", {"links": [c.link for c in cands]})
        run_id = res["run_id"]
        self.state.data["current"] = {"run_id": run_id, "started_at": now_iso(),
                                      "items": [{"link": c.link, "name": c.name, "rows": c.rows} for c in cands]}
        self.state.save()
        for c in cands:
            self.write_rows(c.rows, c.link, {COL_STATUS: S_RUNNING, COL_RUN: run_id, COL_HNOTE: ""})
        if self.msgs:   # lô đầu tiên chạy im lặng; khi vừa báo lô trước xong thì nói luôn lô kế tiếp
            self.msgs.append(f"Bắt đầu lô {run_id}: {len(cands)} brand.")

    def adopt_next(self) -> bool:
        """Nhận run kế tiếp trong hàng --adopt-run làm lô hiện tại. True khi đã nhận một run (không chọn brand mới ở tick này)."""
        queue = self.state.data.setdefault("adopt", [])
        while queue:
            run_id = queue[0]
            s = self.harness.call("get_run", {"run_id": run_id})
            if s.get("status") == "running":
                return True
            results = self.harness.call("get_run_file", {"run_id": run_id, "name": "results.json"})
            if isinstance(results, str):
                results = json.loads(results)
            links = {r.get("link") for r in results if r.get("brand") and r.get("link")}
            queue.pop(0)
            cands = self.scan(len(links), retry=False, only=links) if links else []
            if not cands:
                self.msgs.append(f"Run {run_id}: không còn brand nào chưa chạy trên sheet, mình bỏ qua run này.")
                self.state.save()
                continue
            missing = len(links) - len(cands)
            if missing:
                self.anom.log("adopt_links_not_on_sheet", run_id=run_id, count=missing)
            self.state.data["current"] = {"run_id": run_id, "started_at": now_iso(), "adopted": True,
                                          "items": [{"link": c.link, "name": c.name, "rows": c.rows} for c in cands]}
            self.state.save()
            for c in cands:
                self.write_rows(c.rows, c.link, {COL_STATUS: S_RUNNING, COL_RUN: run_id, COL_HNOTE: "dùng lại từ dev"})
            self.msgs.append(f"Dùng lại run {run_id} từ dữ liệu dev: {len(cands)} brand" + (f", {missing} brand đã chạy hoặc không có trên sheet" if missing else "") + ".")
            return True
        return False

    def check_running(self) -> bool:
        """True khi run hiện tại đã xong (done hoặc failed)."""
        cur = self.state.data["current"]
        s = self.harness.call("get_run", {"run_id": cur["run_id"]})
        if s.get("status") == "running":
            started = datetime.fromisoformat(cur["started_at"].replace("Z", "+00:00"))
            if (datetime.now(timezone.utc) - started).total_seconds() > STUCK_HOURS * 3600 and not cur.get("stuck_alerted"):
                self.anom.log("run_stuck", run_id=cur["run_id"], summary={k: s.get(k) for k in ("total", "done", "failed", "running", "queued")})
                self.msgs.append(f"Lô {cur['run_id']} vẫn đang chạy sau {STUCK_HOURS} giờ ({s.get('done')}/{s.get('total')} xong). Anh xem worker harness giúp.")
                cur["stuck_alerted"] = True
            return False
        cur["summary"] = s
        return True

    def finish_batch(self) -> None:
        cur = self.state.data["current"]
        run_id, summary = cur["run_id"], cur.get("summary") or {}
        failures = {f.get("link"): (f.get("error") or "") for f in summary.get("failures", [])}
        results = self.harness.call("get_run_file", {"run_id": run_id, "name": "results.json"})
        if isinstance(results, str):
            results = json.loads(results)
        csv_text = self.harness.call("get_run_file", {"run_id": run_id, "name": "offers.csv"})
        if not isinstance(csv_text, str):
            raise ToolError("offers.csv không phải chữ")
        by_link = {r.get("link"): r for r in results}
        domain_to_link = {(r.get("brand") or {}).get("domain"): r.get("link") for r in results if r.get("brand")}

        header, rows = parse_csv_with_lines(csv_text)
        adopted = bool(cur.get("adopted"))
        if adopted:
            # Run dùng lại từ dev: chỉ gửi brand vừa nhận trên sheet, không gửi brand đã chạy hoặc không có trên sheet.
            item_links = {i["link"] for i in cur["items"]}
            keep = [r for _, r in rows if domain_to_link.get(r.get("domain", "")) in item_links]
            if len(keep) != len(rows):
                csv_text = to_csv(header, keep)
                header, rows = parse_csv_with_lines(csv_text)
        bad: dict[int, str] = {}
        if rows:
            check = self.bulk.call("check_sheet", {"csv": csv_text})
            for r in check.get("rows", []):
                if r.get("issue"):
                    bad[int(r["line"])] = str(r["issue"])
        line_link = {line: domain_to_link.get(r.get("domain", "")) for line, r in rows}
        for line, issue in bad.items():
            self.anom.log("check_issue", run_id=run_id, line=line, link=line_link.get(line), issue=issue[:300])
        kept = drop_rows(header, rows, set(bad))
        sent_per_link: dict[str, int] = {}
        for r in kept:
            lk = domain_to_link.get(r.get("domain", ""))
            if lk:
                sent_per_link[lk] = sent_per_link.get(lk, 0) + 1
        dropped_per_link: dict[str, int] = {}
        for line in bad:
            lk = line_link.get(line)
            if lk:
                dropped_per_link[lk] = dropped_per_link.get(lk, 0) + 1

        import_id = ""
        name = f"Harness {run_id} ({len(cur['items'])} brand{', dùng lại từ dev' if adopted else ''})"[:100]
        if kept:
            clean = to_csv(header, kept)
            if len(kept) > CSV_MAX_ROWS or len(clean.encode("utf-8")) > CSV_MAX_BYTES:
                self.anom.log("csv_too_big", run_id=run_id, rows=len(kept), bytes=len(clean.encode("utf-8")))
                raise ToolError(f"CSV của {run_id} vượt 500 dòng hoặc 1 MB")
            import_id = self.send_once(name, clean, run_id)

        counts = {S_WAITING: 0, S_ZERO: 0, S_ERROR: 0}
        import_items = []
        attempts = self.state.data["attempts"]
        for item in cur["items"]:
            link, res = item["link"], by_link.get(item["link"])
            rows_ = [tuple(r) for r in item["rows"]]
            if link in failures or res is None or not res.get("brand"):
                why = failures.get(link) or ("không có kết quả" if res is None else "không lấy được thông tin brand")
                self.anom.log("harness_failed" if link in failures else "no_brand", run_id=run_id, link=link, error=why[:300])
                attempts[link] = attempts.get(link, 0) + 1
                self.write_rows(rows_, link, {COL_STATUS: S_ERROR, COL_RUN: run_id, COL_HNOTE: why[:100]})
                counts[S_ERROR] += 1
                continue
            sent, dropped = sent_per_link.get(link, 0), dropped_per_link.get(link, 0)
            held = len(res.get("held") or [])
            if sent and import_id:
                from_dev = adopted or any(str(x).startswith("reused from dev database") for x in (res.get("review") or []))
                note = f"{sent} offer gửi duyệt" + (f", {dropped} dòng bị bỏ" if dropped else "") + (" (dùng lại từ dev)" if from_dev else "")
                self.write_rows(rows_, link, {COL_STATUS: S_WAITING, COL_RUN: f"{run_id} · import {import_id}", COL_HNOTE: note})
                import_items.append({"link": link, "rows": item["rows"]})
                counts[S_WAITING] += 1
            else:
                parts = [p for p in (f"{dropped} dòng bị check_sheet bỏ" if dropped else "", f"{held} offer chờ review harness" if held else "") if p]
                self.write_rows(rows_, link, {COL_STATUS: S_ZERO, COL_RUN: run_id, COL_HNOTE: ", ".join(parts)})
                counts[S_ZERO] += 1
        if import_id:
            self.state.data["imports"].append({"id": import_id, "name": name, "run_id": run_id, "items": import_items})
        self.state.data["current"] = None
        self.state.data["pending_send"] = None
        cost = summary.get("cost_usd")
        self.msgs.append(
            f"Lô {run_id} xong: {counts[S_WAITING]} brand có offer gửi duyệt ({len(kept)} dòng), {counts[S_ZERO]} brand 0 offer, "
            f"{counts[S_ERROR]} brand lỗi, {len(bad)} dòng bị check_sheet bỏ" + (f", chi phí model ${cost}" if cost is not None else "") + ".")

    def send_once(self, name: str, csv_text: str, run_id: str) -> str:
        """send_sheet, nhưng không gửi trùng: nếu lần trước lỗi mạng, xem import_status đã có import cùng tên chưa."""
        pend = self.state.data.get("pending_send")
        if pend and pend.get("name") == name:
            for i in self.waiting_imports():
                if i.get("name") == name:
                    return str(i.get("id"))
        self.state.data["pending_send"] = {"name": name, "run_id": run_id}
        self.state.save()
        res = self.bulk.call("send_sheet", {"csv": csv_text, "name": name})
        return str(res.get("id")) if isinstance(res, dict) else str(res)

    # ---- tick

    def tick(self, limit: Optional[int] = None) -> None:
        limit = limit or self.cfg.batch_size
        imports = self.waiting_imports()
        if self.state.data["imports"]:
            self.refresh_imports(imports)
            self.state.save()
        if self.state.data["current"]:
            if not self.check_running():
                self.state.save()
                return
            self.state.save()
            self.finish_batch()
            self.state.save()
            imports = self.waiting_imports()
        self.start_batch(imports, limit)
        self.state.save()

    def report(self) -> None:
        if self.anom.counts:
            self.msgs.append(f"Chuyện lạ ghi lại: {self.anom.summary()}.")
        if self.msgs:
            self.out("\n".join(self.msgs))


# ---------------------------------------------------------------- lệnh

def init_columns(cfg: Config, sheets: Sheets) -> list[str]:
    """Thêm 4 tiêu đề Harness ngay sau cột cuối có tiêu đề, ở tab nào còn thiếu. Chỉ ghi dòng 1."""
    done = []
    for tab in cfg.tabs:
        info = read_tab_info(sheets, tab)
        missing = [c for c in HARNESS_COLS if c not in info.cols]
        if not missing:
            continue
        if len(missing) != len(HARNESS_COLS):
            done.append(f"{tab}: thiếu một phần ({', '.join(missing)}), mình không tự thêm, anh thêm tay giúp")
            continue
        start = (max(info.cols.values()) + 1) if info.cols else 0
        sheets.update(f"{quote_tab(tab)}!{col_letter(start)}1:{col_letter(start + 3)}1", [HARNESS_COLS])
        done.append(f"{tab}: thêm ở {col_letter(start)}1:{col_letter(start + 3)}1")
    return done


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(description="Affiliate pipeline cho Hermes")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--limit", type=int)
    ap.add_argument("--init-columns", action="store_true")
    ap.add_argument("--status", action="store_true")
    ap.add_argument("--adopt-run", nargs="+", metavar="RUN_ID")
    a = ap.parse_args(argv)
    cfg = Config.load()
    sheets = GapiSheets(cfg.gapi, cfg.sheet_id)
    if a.init_columns:
        print("\n".join(init_columns(cfg, sheets)) or "Tab nào cũng đã có đủ 4 cột Harness.")
        return 0
    p = Pipeline(cfg, sheets, McpClient(cfg.harness_url, cfg.harness_token), McpClient(cfg.bulk_url, cfg.bulk_token))
    if a.adopt_run:
        q = p.state.data.setdefault("adopt", [])
        added = [r for r in a.adopt_run if r not in q]
        q.extend(added)
        p.state.save()
        print(f"Đã xếp {len(added)} run để gửi ở các tick sau: {', '.join(added) or '(không có run mới)'}. Hàng chờ: {len(q)} run.")
        return 0
    if a.status:
        d = p.state.data
        cur = d["current"]
        print(f"Lô đang chạy: {cur['run_id'] + ' (' + str(len(cur['items'])) + ' brand)' if cur else 'không'}")
        print(f"Import chờ duyệt đang theo dõi: {len(d['imports'])}")
        print(f"Run dùng lại đang chờ gửi: {len(d.get('adopt', []))}")
        print(f"Brand đã lỗi ít nhất một lần: {len(d['attempts'])}")
        return 0
    if a.dry_run:
        cands = p.scan(a.limit or cfg.batch_size, retry=False) or p.scan(a.limit or cfg.batch_size, retry=True)
        for c in cands:
            print(f"{c.name or '(không tên)'} | {c.link} | " + ", ".join(f"{t} dòng {r}" for t, r in c.rows))
        print(f"{len(cands)} brand sẽ chạy." + (f" {'; '.join(p.msgs)}" if p.msgs else ""))
        return 0
    lock = cfg.state_dir / "tick.lock"
    cfg.state_dir.mkdir(parents=True, exist_ok=True)
    try:
        import fcntl
        fh = lock.open("w")
        fcntl.flock(fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return 0   # tick trước chưa xong: thoát im lặng
    except ImportError:
        pass
    try:
        p.tick(a.limit)
    except Exception as e:   # noqa: BLE001 - mọi lỗi đều ghi lại và báo
        kind = "tool_error" if isinstance(e, ToolError) else "unexpected"
        p.anom.log(kind, error=str(e)[:500], trace="".join(traceback.format_exc(limit=5))[-1500:])
        p.state.save()
        p.msgs.append(f"Tick lỗi ({kind}): {str(e)[:200]}")
        p.report()
        return 1
    p.report()
    return 0


if __name__ == "__main__":
    sys.exit(main())
