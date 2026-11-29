import json

import pytest
import responses

from blindspot.client import BASE_URL, BudgetExceeded, OpenAlex


def _page(groups, cursor=None, count=100, cost=0.0001):
    return {
        "meta": {"count": count, "next_cursor": cursor, "cost_usd": cost},
        "group_by": [{"key": k, "count": v} for k, v in groups],
    }


@responses.activate
def test_group_by_follows_cursor_with_key_and_drops_unknown(tmp_path):
    responses.get(BASE_URL + "/works", json=_page([("a", 1), ("unknown", 9)], cursor="c2"))
    responses.get(BASE_URL + "/works", json=_page([("b", 2)], cursor=None))
    c = OpenAlex(api_key="k", cache_dir=tmp_path, sleep=lambda s: None)
    counts, total, truncated = c.group_by("publication_year:2020", "topics.subfield.id")
    assert counts == {"a": 1, "b": 2}
    assert total == 100
    assert not truncated
    assert c.calls == 2
    assert "cursor=c2" in responses.calls[1].request.url


@responses.activate
def test_group_by_without_key_reads_one_page_and_flags_truncation(tmp_path):
    full = [(f"k{i}", 1) for i in range(200)]
    responses.get(BASE_URL + "/works", json=_page(full, cursor="ignored"))
    c = OpenAlex(cache_dir=tmp_path, sleep=lambda s: None)
    res = c.group_by("publication_year:2020", "topics.subfield.id")
    assert res.truncated and len(res.counts) == 200
    assert c.calls == 1 and c.truncated == 1
    assert "cursor" not in responses.calls[0].request.url


@responses.activate
def test_cache_reuses_responses_and_excludes_key(tmp_path):
    responses.get(BASE_URL + "/topics", json={"meta": {}, "results": []})
    c1 = OpenAlex(api_key="secret", cache_dir=tmp_path, sleep=lambda s: None)
    c1.get("/topics", {"per_page": 1})
    c2 = OpenAlex(api_key="other", cache_dir=tmp_path, sleep=lambda s: None)
    c2.get("/topics", {"per_page": 1})
    assert len(responses.calls) == 1
    assert c2.cache_hits == 1
    assert "secret" in responses.calls[0].request.url
    for f in tmp_path.rglob("*.json"):
        assert "secret" not in f.read_text()


@responses.activate
def test_budget_stop_is_raised_before_spending(tmp_path):
    responses.get(BASE_URL + "/works", json=_page([("a", 1)], cost=0.5))
    c = OpenAlex(cache_dir=tmp_path, budget_usd=0.6, sleep=lambda s: None)
    c.get("/works", {"filter": "x"})
    with pytest.raises(BudgetExceeded):
        c.get("/works", {"filter": "y"})
    assert len(responses.calls) == 1


@responses.activate
def test_retries_on_429(tmp_path):
    responses.get(BASE_URL + "/works", status=429)
    responses.get(BASE_URL + "/works", json=_page([("a", 1)]))
    waits = []
    c = OpenAlex(cache_dir=tmp_path, sleep=waits.append)
    data = c.get("/works", {"filter": "z"})
    assert data["group_by"][0]["key"] == "a"
    assert waits == [1.0]


@responses.activate
def test_list_all_uses_page_numbers(tmp_path):
    first = [{"id": i} for i in range(200)]
    responses.get(BASE_URL + "/topics", json={"meta": {"count": 201}, "results": first})
    responses.get(BASE_URL + "/topics", json={"meta": {"count": 201}, "results": [{"id": 200}]})
    c = OpenAlex(cache_dir=tmp_path, sleep=lambda s: None)
    out = c.list_all("/topics")
    assert len(out) == 201 and out[-1]["id"] == 200
    assert "page=2" in responses.calls[1].request.url
    assert json.loads(next(tmp_path.rglob("*.json")).read_text())
