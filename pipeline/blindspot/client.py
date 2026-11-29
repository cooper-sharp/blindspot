"""A small OpenAlex API client with a disk cache, retries and a spending budget.

Every response is cached on disk keyed by its URL (without the API key), so an
interrupted or over-budget run resumes where it stopped instead of paying again.
"""

from __future__ import annotations

import hashlib
import json
import logging
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any, NamedTuple

import requests

log = logging.getLogger(__name__)

BASE_URL = "https://api.openalex.org"
USER_AGENT = "blindspot-pipeline/0.1"
DEFAULT_COST_USD = 0.0001
PER_PAGE = 200


class GroupResult(NamedTuple):
    counts: dict[str, int]
    total: int
    truncated: bool  # True when only the largest 200 groups could be fetched


class BudgetExceeded(RuntimeError):
    """Raised before a request that would go past the configured budget."""


class OpenAlexError(RuntimeError):
    pass


class OpenAlex:
    def __init__(
        self,
        api_key: str | None = None,
        cache_dir: str | Path = ".cache/openalex",
        budget_usd: float = 0.9,
        session: requests.Session | None = None,
        sleep: Callable[[float], None] = time.sleep,
        max_retries: int = 5,
        timeout: float = 60.0,
    ) -> None:
        self.api_key = api_key or None
        self.cache_dir = Path(cache_dir)
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self.budget_usd = budget_usd
        self.session = session or requests.Session()
        self.session.headers["User-Agent"] = USER_AGENT
        self.sleep = sleep
        self.max_retries = max_retries
        self.timeout = timeout
        self.spent_usd = 0.0
        self.last_cost = DEFAULT_COST_USD
        self.calls = 0
        self.cache_hits = 0
        self.truncated = 0  # group_by queries cut off at 200 groups (keyless runs only)
        if not self.api_key:
            log.warning(
                "No OPENALEX_API_KEY set: requests share a tiny anonymous daily budget. "
                "Fine for a small --fields dry run, not for a full build."
            )

    # ------------------------------------------------------------------ core

    @staticmethod
    def cache_key(path: str, params: dict[str, Any]) -> str:
        clean = {k: str(v) for k, v in sorted(params.items()) if k != "api_key"}
        raw = path + "?" + json.dumps(clean, sort_keys=True)
        return hashlib.sha1(raw.encode()).hexdigest()

    def _cache_path(self, key: str) -> Path:
        return self.cache_dir / key[:2] / f"{key}.json"

    def get(self, path: str, params: dict[str, Any] | None = None) -> dict:
        params = dict(params or {})
        key = self.cache_key(path, params)
        cpath = self._cache_path(key)
        if cpath.exists():
            self.cache_hits += 1
            return json.loads(cpath.read_text())

        if self.spent_usd + self.last_cost > self.budget_usd:
            raise BudgetExceeded(
                f"Budget of ${self.budget_usd:.2f} reached after {self.calls} calls. "
                "Re-run later: cached responses will be reused."
            )

        if self.api_key:
            params["api_key"] = self.api_key
        url = BASE_URL + path
        data = self._request(url, params)
        cost = data.get("meta", {}).get("cost_usd")
        self.last_cost = float(cost) if cost is not None else DEFAULT_COST_USD
        self.spent_usd += self.last_cost
        self.calls += 1
        if self.calls % 100 == 0:
            log.info("%d API calls, $%.4f spent, %d cache hits", self.calls, self.spent_usd, self.cache_hits)

        cpath.parent.mkdir(parents=True, exist_ok=True)
        tmp = cpath.with_suffix(".tmp")
        tmp.write_text(json.dumps(data))
        tmp.replace(cpath)
        return data

    def _request(self, url: str, params: dict[str, Any]) -> dict:
        delay = 1.0
        for attempt in range(self.max_retries + 1):
            try:
                resp = self.session.get(url, params=params, timeout=self.timeout)
            except requests.RequestException as exc:
                if attempt == self.max_retries:
                    raise OpenAlexError(f"Network error for {url}: {exc}") from exc
                self.sleep(delay)
                delay *= 2
                continue
            if resp.status_code == 200:
                return resp.json()
            if resp.status_code in (429, 500, 502, 503, 504) and attempt < self.max_retries:
                retry_after = resp.headers.get("Retry-After")
                wait = float(retry_after) if retry_after and retry_after.isdigit() else delay
                log.warning("HTTP %s from OpenAlex, retrying in %.0fs", resp.status_code, wait)
                self.sleep(wait)
                delay *= 2
                continue
            safe_params = {k: v for k, v in params.items() if k != "api_key"}
            raise OpenAlexError(f"HTTP {resp.status_code} for {url} {safe_params}: {resp.text[:300]}")
        raise OpenAlexError(f"Gave up on {url}")  # pragma: no cover

    # --------------------------------------------------------------- helpers

    def list_all(self, path: str, params: dict[str, Any] | None = None) -> list[dict]:
        """All results of a list endpoint (page-number paging works with or without a key)."""
        params = dict(params or {})
        params["per_page"] = PER_PAGE
        out: list[dict] = []
        page = 1
        while True:
            params["page"] = page
            data = self.get(path, params)
            results = data.get("results", [])
            out.extend(results)
            count = int(data.get("meta", {}).get("count") or 0)
            if not results or len(out) >= count or len(results) < PER_PAGE:
                return out
            page += 1

    def group_by(self, filter_: str, group_by: str, path: str = "/works") -> GroupResult:
        """Counts per group for works matching `filter_`, plus the total match count.

        A page holds at most 200 groups. With an API key we follow cursor pages to get
        every group; without one OpenAlex only serves the first page (largest groups),
        so the result is flagged `truncated` when that page is full.
        Keys are the raw OpenAlex group keys; the "unknown" group is dropped.
        """
        params: dict[str, Any] = {"filter": filter_, "group_by": group_by, "per_page": PER_PAGE}
        if self.api_key:
            params["cursor"] = "*"
        counts: dict[str, int] = {}
        while True:
            data = self.get(path, params)
            meta = data.get("meta", {})
            total = int(meta.get("count") or 0)
            groups = data.get("group_by", [])
            for g in groups:
                key = str(g.get("key"))
                if key and key.lower() != "unknown":
                    counts[key] = counts.get(key, 0) + int(g.get("count", 0))
            cursor = meta.get("next_cursor")
            if not self.api_key:
                truncated = len(groups) >= PER_PAGE
                if truncated:
                    self.truncated += 1
                return GroupResult(counts, total, truncated)
            if not cursor or not groups:
                return GroupResult(counts, total, False)
            params["cursor"] = cursor

    def rate_limit(self) -> dict | None:
        """Current usage for the configured key (not cached). None without a key."""
        if not self.api_key:
            return None
        resp = self.session.get(
            BASE_URL + "/rate-limit", params={"api_key": self.api_key}, timeout=self.timeout
        )
        if resp.status_code != 200:
            log.warning("Could not read /rate-limit: HTTP %s", resp.status_code)
            return None
        return resp.json()
